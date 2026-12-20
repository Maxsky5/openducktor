import { upsertImageGenerationMessage } from "../support/image-generation-messages";
import type { AgentChatMessage, AgentSessionState } from "../../../types/agent-orchestrator";
import { toAssistantMessageMeta } from "../support/assistant-meta";
import { toReasoningMessageId, toTextMessageId } from "../support/chat-message-ids";
import { sanitizeStreamingText } from "../support/core";
import {
  findSessionMessageById,
  replaceSessionMessageById,
  upsertSessionMessage,
} from "../support/messages";
import { type SubagentMeta, upsertSubagentMessage } from "../support/subagent-messages";
import type {
  SessionEvent,
  SessionPart,
  SessionPartEvent,
  SessionPartEventContext,
} from "./session-event-types";
import { createPrePartTodoSettlement, eventTimestampMs } from "./session-helpers";
import { handleToolPart } from "./session-tool-parts";

type PrepareCurrent = (current: AgentSessionState) => AgentSessionState;

const isInactiveSessionStatus = (status: AgentSessionState["status"]): boolean => {
  return status === "idle" || status === "stopped" || status === "error";
};

const shouldRecordPartAsTurnActivity = (
  context: SessionPartEventContext,
  part: SessionPart,
): boolean => {
  if (part.kind !== "subagent") {
    return true;
  }

  const current = context.store.readSession(context.session.identity);
  // If the live session is unavailable, keep the existing activity path because inactivity cannot be proven.
  return current ? !isInactiveSessionStatus(current.status) : true;
};

const sanitizedStreamingMessages = new WeakSet<AgentChatMessage>();

const appendSanitizedStreamingDelta = (baseContent: string, delta: string): string => {
  const cleanDelta = delta.includes("\n\n\n") ? delta.replace(/\n{3,}/g, "\n\n") : delta;
  if (cleanDelta.length === 0) {
    return baseContent;
  }
  let trailingNewlines = 0;
  for (
    let index = baseContent.length - 1;
    index >= 0 && baseContent.charCodeAt(index) === 10 && trailingNewlines < 2;
    index -= 1
  ) {
    trailingNewlines += 1;
  }
  if (trailingNewlines === 0 || cleanDelta.charCodeAt(0) !== 10) {
    return `${baseContent}${cleanDelta}`;
  }
  let leadingNewlines = 0;
  while (
    leadingNewlines < cleanDelta.length &&
    cleanDelta.charCodeAt(leadingNewlines) === 10 &&
    leadingNewlines < 2
  ) {
    leadingNewlines += 1;
  }
  const excess = trailingNewlines + leadingNewlines - 2;
  return excess > 0 ? `${baseContent}${cleanDelta.slice(excess)}` : `${baseContent}${cleanDelta}`;
};

const resolvePartModelSelection = (
  context: SessionPartEventContext,
  current: AgentSessionState,
  existingMessage: AgentChatMessage | undefined,
): AgentSessionState["selectedModel"] | null => {
  if (existingMessage?.meta?.kind === "assistant") {
    if (!existingMessage.meta.providerId || !existingMessage.meta.modelId) {
      return null;
    }
    const selection: NonNullable<AgentSessionState["selectedModel"]> = {
      providerId: existingMessage.meta.providerId,
      modelId: existingMessage.meta.modelId,
    };
    if (existingMessage.meta.variant) {
      selection.variant = existingMessage.meta.variant;
    }
    if (existingMessage.meta.profileId) {
      selection.profileId = existingMessage.meta.profileId;
    }
    if (current.selectedModel?.runtimeKind) {
      selection.runtimeKind = current.selectedModel.runtimeKind;
    }
    return selection;
  }

  const turnModel = context.turn.turnMetadata.readModel(context.session.key);
  return turnModel ?? current.selectedModel ?? null;
};

type UpsertLiveAssistantMessageInput = {
  current: AgentSessionState;
  existingMessage?: AgentChatMessage | undefined;
  markSanitized?: boolean;
  model: AgentSessionState["selectedModel"] | null;
  messageId: string;
  partId?: string;
  replacedMessageId?: string;
  sourceMessageId?: string;
  text: string;
  timestamp: string;
};

const upsertLiveAssistantMessage = ({
  current,
  existingMessage: providedExistingMessage,
  markSanitized = false,
  model,
  messageId,
  partId,
  replacedMessageId,
  sourceMessageId,
  text,
  timestamp,
}: UpsertLiveAssistantMessageInput): AgentSessionState => {
  if (text.trim().length === 0) {
    return current;
  }

  const existingMessage =
    providedExistingMessage !== undefined
      ? providedExistingMessage
      : findSessionMessageById(current, replacedMessageId ?? messageId);
  const assistantMeta =
    existingMessage?.meta?.kind === "assistant"
      ? existingMessage.meta
      : {
          ...toAssistantMessageMeta(current, undefined, undefined, model),
          isFinal: false,
        };
  let nextMeta = assistantMeta;
  if (partId || sourceMessageId) {
    nextMeta = { ...assistantMeta };
    if (partId) nextMeta.partId = partId;
    if (sourceMessageId) nextMeta.sourceMessageId = sourceMessageId;
  }
  const nextMessage: AgentChatMessage = {
    id: messageId,
    role: "assistant",
    content: text,
    timestamp: existingMessage?.timestamp ?? timestamp,
    meta: nextMeta,
  };
  const nextMessages = replacedMessageId
    ? replaceSessionMessageById(current, replacedMessageId, nextMessage)
    : upsertSessionMessage(current, nextMessage);
  if (markSanitized) {
    const stored = nextMessages.items[nextMessages.items.length - 1];
    if (stored?.id === messageId && stored.content === text) {
      sanitizedStreamingMessages.add(stored);
    } else {
      sanitizedStreamingMessages.add(nextMessage);
    }
  }
  return {
    ...current,
    messages: nextMessages,
  };
};

export const handleAssistantDelta = (
  context: SessionPartEventContext,
  event: Extract<SessionEvent, { type: "assistant_delta" }>,
): void => {
  context.turn.recordTurnActivityTimestamp(context.session.key, event.timestamp);
  if (event.channel === "text") {
    if (!event.messageId || event.delta.length === 0) {
      return;
    }
    const messageId = event.messageId;
    context.store.updateSession(context.session.identity, (current) => {
      const existingMessage = findSessionMessageById(current, messageId);
      const baseContent = existingMessage?.role === "assistant" ? existingMessage.content : "";
      const text =
        baseContent.length > 0 && existingMessage && sanitizedStreamingMessages.has(existingMessage)
          ? appendSanitizedStreamingDelta(baseContent, event.delta)
          : sanitizeStreamingText(`${baseContent}${event.delta}`);
      return upsertLiveAssistantMessage({
        current,
        existingMessage,
        markSanitized: true,
        model: resolvePartModelSelection(context, current, existingMessage),
        messageId,
        text,
        timestamp: event.timestamp,
      });
    });
    return;
  }
};

const handleTextPart = (
  context: SessionPartEventContext,
  event: SessionPartEvent,
  part: Extract<SessionPart, { kind: "text" }>,
  prepareCurrent: PrepareCurrent,
): void => {
  if (part.synthetic) {
    return;
  }
  context.store.updateSession(context.session.identity, (current) => {
    const prepared = prepareCurrent(current);
    if (part.text.trim().length === 0) {
      return prepared;
    }

    const sourceMessage = findSessionMessageById(prepared, part.messageId);
    const usesPartIdentity =
      prepared.runtimeKind === "claude" || prepared.runtimeKind === "opencode";
    const input: UpsertLiveAssistantMessageInput = {
      current: prepared,
      model: resolvePartModelSelection(context, prepared, sourceMessage),
      messageId: usesPartIdentity ? toTextMessageId(part.messageId, part.partId) : part.messageId,
      text: part.text,
      timestamp: event.timestamp,
    };
    if (usesPartIdentity) {
      input.partId = part.partId;
      input.sourceMessageId = part.messageId;
    }
    if (usesPartIdentity && sourceMessage) {
      input.replacedMessageId = part.messageId;
    }
    return upsertLiveAssistantMessage(input);
  });
};

const handleReasoningPart = (
  context: SessionPartEventContext,
  event: SessionPartEvent,
  part: Extract<SessionPart, { kind: "reasoning" }>,
  prepareCurrent: PrepareCurrent,
): void => {
  context.store.updateSession(context.session.identity, (current) => {
    const prepared = prepareCurrent(current);
    const messageId = toReasoningMessageId(part.messageId, part.partId);
    const existingMessage = findSessionMessageById(prepared, messageId);
    const nextContent = part.text.trim().length > 0 ? part.text : (existingMessage?.content ?? "");
    if (nextContent.trim().length === 0) {
      return prepared;
    }

    return {
      ...prepared,
      messages: upsertSessionMessage(prepared, {
        id: messageId,
        role: "thinking",
        content: nextContent,
        timestamp: existingMessage?.timestamp ?? event.timestamp,
        meta: {
          kind: "reasoning",
          partId: part.partId,
          completed: part.completed,
        },
      }),
    };
  });
};

const handleSubagentPart = (
  context: SessionPartEventContext,
  event: SessionPartEvent,
  part: Extract<SessionPart, { kind: "subagent" }>,
  prepareCurrent: PrepareCurrent,
): void => {
  const eventTimestamp = eventTimestampMs(event.timestamp);

  context.store.updateSession(context.session.identity, (current) => {
    const prepared = prepareCurrent(current);
    const incomingMeta: SubagentMeta = {
      kind: "subagent",
      partId: part.partId,
      correlationKey: part.correlationKey,
      sourceMessageId: part.messageId,
      status: part.status,
    };
    if (part.agent !== undefined) {
      incomingMeta.agent = part.agent;
    }
    if (part.prompt !== undefined) {
      incomingMeta.prompt = part.prompt;
    }
    if (part.description !== undefined) {
      incomingMeta.description = part.description;
    }
    if (part.responsePreview) incomingMeta.responsePreview = part.responsePreview;
    if (part.error !== undefined) {
      incomingMeta.error = part.error;
    }
    if (part.externalSessionId !== undefined) {
      incomingMeta.externalSessionId = part.externalSessionId;
    }
    if (part.executionMode) {
      incomingMeta.executionMode = part.executionMode;
    }
    if (part.metadata) {
      incomingMeta.metadata = part.metadata;
    }
    if (part.startedAtMs !== undefined) {
      incomingMeta.startedAtMs = part.startedAtMs;
    }
    if (part.endedAtMs !== undefined) {
      incomingMeta.endedAtMs = part.endedAtMs;
    }
    return {
      ...prepared,
      messages: upsertSubagentMessage({
        owner: prepared,
        incomingMeta,
        timestamp: event.timestamp,
        startedAtMsFallback: eventTimestamp,
      }),
    };
  });
};

export const handleAssistantPart = (
  context: SessionPartEventContext,
  event: SessionPartEvent,
  firstTimestamp = event.timestamp,
): void => {
  const part = event.part;
  if (part.kind === "image_generation") {
    context.store.updateSession(context.session.identity, (current) => ({
      ...current,
      messages: upsertImageGenerationMessage(current, part, event.timestamp),
    }));
    return;
  }
  const recordsTurnActivity = part.kind !== "step" && shouldRecordPartAsTurnActivity(context, part);
  if (recordsTurnActivity) {
    const activityTimestamp =
      (part.kind === "tool" || part.kind === "subagent") && part.startedAtMs !== undefined
        ? part.startedAtMs
        : event.timestamp;
    context.turn.recordTurnActivityTimestamp(context.session.key, activityTimestamp);
  }
  const preparePart = createPrePartTodoSettlement(part, event.timestamp);
  const prepareCurrent = preparePart;

  switch (part.kind) {
    case "text":
      handleTextPart(context, event, part, prepareCurrent);
      return;
    case "reasoning":
      handleReasoningPart(context, event, part, prepareCurrent);
      return;
    case "tool":
      handleToolPart(context, event, part, prepareCurrent, firstTimestamp);
      return;
    case "subagent":
      handleSubagentPart(context, event, part, prepareCurrent);
      return;
    case "step":
      return;
  }
};
