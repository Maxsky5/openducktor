import { managedRunMessage } from "../../transcript/managed-subagents";
import { buildSessionErrorNoticeMessage } from "./session-notice-messages";
import { settleImageGenerationMessages } from "./image-generation-settlement";
import { createImageGenerationMessage } from "./image-generation-messages";
import { stripWorkflowEditorContext } from "@openducktor/contracts";
import type { AgentSessionHistoryMessage, AgentUserMessageDisplayPart } from "@openducktor/core";
import { stripWorkflowEditorContextFromParts } from "../../messages/workflow-editor-context-parts";
import { pendingInputIdentity } from "../../../lib/pending-input-identity";
import { replaceEqualDeep } from "@tanstack/react-query";
import type { AgentChatMessage, AgentSessionState } from "../../../types/agent-orchestrator";
import { formatToolContent } from "../agent-tool-messages";
import { createAssistantMessageMeta } from "./assistant-meta";
import {
  mergeTurnActivityTimestamp,
  readAssistantActivityStartedAtMsFromMessages,
  readAssistantActivityStartedAtMsFromParts,
  resolveAssistantTurnDurationMs,
} from "./assistant-turn-duration";
import { toReasoningMessageId, toTextMessageId, toToolMessageId } from "./chat-message-ids";
import { isFinalAssistantHistoryMessage } from "./history-finality";
import { mergeHistoryMessages } from "./history-message-merge";
import { createSessionMessagesState } from "./messages";
import { mergeModelSelection } from "./models";
import {
  appendHistorySubagentMessage,
  createSubagentMessage,
  isSubagentMessage,
} from "./subagent-messages";
import { toToolMessageMeta } from "./tool-messages";
import { projectBackgroundQuestions } from "./background-questions";

type HistoryPart = AgentSessionHistoryMessage["parts"][number];
type LegacySubtaskHistoryPart = {
  kind: "subtask";
  partId: string;
  agent: string;
  prompt: string;
  description: string;
};
type SessionHistoryPart = HistoryPart | LegacySubtaskHistoryPart;
type UserMessageMeta = Extract<NonNullable<AgentChatMessage["meta"]>, { kind: "user" }>;
type AssistantMessageMeta = Extract<NonNullable<AgentChatMessage["meta"]>, { kind: "assistant" }>;
type AssistantTurnDurationInput = Parameters<typeof resolveAssistantTurnDurationMs>[0];

const userMessageMeta = (
  message: Extract<AgentSessionHistoryMessage, { role: "user" }>,
  parts: AgentUserMessageDisplayPart[],
) => {
  const { state, origin } = message;
  const effectiveModel = mergeModelSelection(null, message.model);
  const meta: UserMessageMeta = { kind: "user", state };
  if (message.delegatedRun) meta.delegatedRun = message.delegatedRun;
  if (effectiveModel?.providerId) {
    meta.providerId = effectiveModel.providerId;
  }
  if (effectiveModel?.modelId) {
    meta.modelId = effectiveModel.modelId;
  }
  if (effectiveModel?.variant) {
    meta.variant = effectiveModel.variant;
  }
  if (effectiveModel?.profileId) {
    meta.profileId = effectiveModel.profileId;
  }
  if (parts.length > 0) {
    meta.parts = parts;
  }
  if (origin) {
    meta.origin = origin;
  }
  return meta;
};

const inheritTimestampAccuracy = (
  chatMessage: AgentChatMessage,
  historyMessage: AgentSessionHistoryMessage,
): AgentChatMessage =>
  historyMessage.timestampIsApproximate
    ? { ...chatMessage, timestampIsApproximate: true }
    : chatMessage;

const historyPartToChatMessage = (
  message: AgentSessionHistoryMessage,
  part: SessionHistoryPart,
): AgentChatMessage | null => {
  switch (part.kind) {
    case "image_generation":
      return inheritTimestampAccuracy(
        createImageGenerationMessage(part, message.timestamp),
        message,
      );
    case "reasoning": {
      if (part.text.trim().length === 0) {
        return null;
      }
      return inheritTimestampAccuracy(
        {
          id: toReasoningMessageId(message.messageId, part.partId),
          role: "thinking",
          content: part.text,
          timestamp: message.timestamp,
          meta: {
            kind: "reasoning",
            partId: part.partId,
            completed: part.completed,
          },
        },
        message,
      );
    }
    case "tool": {
      const meta = toToolMessageMeta(part);
      return inheritTimestampAccuracy(
        {
          id: toToolMessageId({
            messageId: message.messageId,
            partId: part.partId,
            callId: part.callId,
          }),
          role: "tool",
          content: formatToolContent(part),
          timestamp: message.timestamp,
          meta,
        },
        message,
      );
    }
    case "subagent": {
      const meta: Parameters<typeof createSubagentMessage>[0]["meta"] = {
        kind: "subagent",
        partId: part.partId,
        correlationKey: part.correlationKey,
        sourceMessageId: message.messageId,
        status: part.status,
      };
      if (part.agent) {
        meta.agent = part.agent;
      }
      if (part.prompt) {
        meta.prompt = part.prompt;
      }
      if (part.description) {
        meta.description = part.description;
      }
      if (part.responsePreview) meta.responsePreview = part.responsePreview;
      if (part.error) {
        meta.error = part.error;
      }
      if (part.externalSessionId) {
        meta.externalSessionId = part.externalSessionId;
      }
      if (part.executionMode) {
        meta.executionMode = part.executionMode;
      }
      if (part.metadata) {
        meta.metadata = part.metadata;
      }
      if (part.startedAtMs !== undefined) {
        meta.startedAtMs = part.startedAtMs;
      }
      if (part.endedAtMs !== undefined) {
        meta.endedAtMs = part.endedAtMs;
      }
      return inheritTimestampAccuracy(
        createSubagentMessage({
          timestamp: message.timestamp,
          meta,
        }),
        message,
      );
    }
    case "subtask": {
      const correlationKey = `legacy:${message.messageId}:${part.partId}`;
      return inheritTimestampAccuracy(
        createSubagentMessage({
          timestamp: message.timestamp,
          meta: {
            kind: "subagent",
            partId: part.partId,
            correlationKey,
            status: "completed",
            agent: part.agent,
            prompt: part.prompt,
            description: part.description,
          },
        }),
        message,
      );
    }
    case "step":
    case "text":
      return null;
  }
};

// The history query reads the chat messages of a history to load the sessions that they name, and
// the session store reads them again. Both get one conversion.
const chatMessagesByHistory = new WeakMap<
  readonly AgentSessionHistoryMessage[],
  Map<string | null, readonly AgentChatMessage[]>
>();

/** The chat messages of a loaded history, converted one time for each history and role. */
export const historyToChatMessages = (
  history: readonly AgentSessionHistoryMessage[],
  sessionContext: { role: string | null },
): readonly AgentChatMessage[] => {
  let byRole = chatMessagesByHistory.get(history);
  if (!byRole) {
    byRole = new Map();
    chatMessagesByHistory.set(history, byRole);
  }
  const cached = byRole.get(sessionContext.role);
  if (cached) return cached;
  const messages = convertHistoryToChatMessages(history, sessionContext);
  byRole.set(sessionContext.role, messages);
  return messages;
};

const convertHistoryToChatMessages = (
  history: readonly AgentSessionHistoryMessage[],
  sessionContext: {
    role: string | null;
  },
): AgentChatMessage[] => {
  const next: AgentChatMessage[] = [];
  let userAnchorAtMs: number | undefined;
  let previousAssistantCompletedAtMs: number | undefined;
  let latestHistoryTimestampMs = -Infinity;
  let firstPossibleActivityIndex = 0;

  for (const message of history) {
    // The workflow editor chat adds the open workflow after the text of a user message. The
    // transcript leaves it out.
    const userDisplayParts =
      message.role === "user"
        ? stripWorkflowEditorContextFromParts(message.displayParts ?? [])
        : [];
    const assistantTextMessageIndexes: number[] = [];
    const content =
      message.role === "user" ? stripWorkflowEditorContext(message.text) : message.text;
    const isStructuredAsyncQuestion =
      message.role === "assistant" && message.questionRequest !== undefined;
    const isFinalAssistantMessage =
      message.role === "assistant" && isFinalAssistantHistoryMessage(message);
    const timestampMs = Date.parse(message.timestamp);
    const activityStartedAtMs =
      isFinalAssistantMessage &&
      message.durationMs === undefined &&
      !message.timestampIsApproximate &&
      !Number.isNaN(timestampMs)
        ? mergeTurnActivityTimestamp(
            readAssistantActivityStartedAtMsFromMessages({
              messages: next,
              startIndex: firstPossibleActivityIndex,
              previousAssistantCompletedAtMs,
              completedAtMs: timestampMs,
            }),
            readAssistantActivityStartedAtMsFromParts(message.parts),
          )
        : undefined;

    for (const part of message.parts) {
      if (
        message.role === "assistant" &&
        part.kind === "text" &&
        !part.synthetic &&
        part.text.trim().length > 0
      ) {
        assistantTextMessageIndexes.push(next.length);
        next.push(
          inheritTimestampAccuracy(
            {
              id: toTextMessageId(message.messageId, part.partId),
              role: "assistant",
              content: part.text,
              timestamp: message.timestamp,
              meta: {
                ...createAssistantMessageMeta({
                  role: sessionContext.role,
                  model: message.model,
                  isFinal: false,
                }),
                partId: part.partId,
                sourceMessageId: message.messageId,
              },
            },
            message,
          ),
        );
        continue;
      }
      const partMessage = historyPartToChatMessage(message, part);
      if (partMessage) {
        if (isSubagentMessage(partMessage)) {
          const changedIndex = appendHistorySubagentMessage(next, partMessage);
          if (changedIndex !== undefined) {
            firstPossibleActivityIndex = Math.min(firstPossibleActivityIndex, changedIndex);
          }
          continue;
        }
        next.push(partMessage);
      }
    }

    let assistantDurationMs: number | undefined;
    // An approximate time is the time of the history read, so it gives no turn duration.
    if (
      isFinalAssistantMessage &&
      !Number.isNaN(timestampMs) &&
      (message.durationMs !== undefined || !message.timestampIsApproximate)
    ) {
      if (message.durationMs !== undefined) {
        assistantDurationMs = message.durationMs;
      } else {
        const durationInput: AssistantTurnDurationInput = { completedAtMs: timestampMs };
        if (activityStartedAtMs !== undefined) {
          durationInput.activityStartedAtMs = activityStartedAtMs;
        }
        if (userAnchorAtMs !== undefined) {
          durationInput.userAnchorAtMs = userAnchorAtMs;
        }
        if (previousAssistantCompletedAtMs !== undefined) {
          durationInput.previousAssistantCompletedAtMs = previousAssistantCompletedAtMs;
        }
        assistantDurationMs = resolveAssistantTurnDurationMs(durationInput);
      }
    }
    const assistantMeta =
      message.role === "assistant"
        ? createAssistantMessageMeta({
            role: sessionContext.role,
            model: message.model,
            isFinal: isFinalAssistantMessage,
            forkPoint: message.forkPoint,
            generationTokensPerSecond: message.generationTokensPerSecond,
            durationMs: isFinalAssistantMessage ? assistantDurationMs : undefined,
            totalTokens: isFinalAssistantMessage ? message.totalTokens : undefined,
            contextWindow: isFinalAssistantMessage ? message.contextWindow : undefined,
          })
        : undefined;
    const lastAssistantTextMessageIndex = assistantTextMessageIndexes.at(-1);
    if (lastAssistantTextMessageIndex !== undefined && assistantMeta) {
      const lastAssistantTextMessage = next[lastAssistantTextMessageIndex];
      if (lastAssistantTextMessage?.meta?.kind === "assistant") {
        const nextMeta: AssistantMessageMeta = {
          ...assistantMeta,
          sourceMessageId: message.messageId,
        };
        if (lastAssistantTextMessage.meta.partId) {
          nextMeta.partId = lastAssistantTextMessage.meta.partId;
        }
        next[lastAssistantTextMessageIndex] = {
          ...lastAssistantTextMessage,
          meta: nextMeta,
        };
      }
    }

    const shouldRenderPrimaryMessage =
      !isStructuredAsyncQuestion &&
      (message.role !== "assistant" || assistantTextMessageIndexes.length === 0) &&
      (content.length > 0 || userDisplayParts.length > 0 || isFinalAssistantMessage);
    if (shouldRenderPrimaryMessage) {
      let meta: AgentChatMessage["meta"] | undefined;
      if (message.role === "assistant") {
        meta = assistantMeta;
      } else if (message.role === "user") {
        meta = userMessageMeta(message, userDisplayParts);
      } else if (message.role === "system" && message.notice) {
        if (message.notice.reason === "session_error") {
          const { usageLimit, ...notice } = message.notice;
          meta = { kind: "session_notice", ...notice };
          if (usageLimit) meta.usageLimit = usageLimit;
        } else if (message.notice.reason === "session_compacted") {
          const { compactionStatus, summary, ...notice } = message.notice;
          const compactionNotice: Extract<
            NonNullable<AgentChatMessage["meta"]>,
            { reason: "session_compacted" }
          > = { kind: "session_notice", ...notice };
          if (compactionStatus) {
            compactionNotice.compactionStatus = compactionStatus;
          }
          if (summary) {
            compactionNotice.summary = summary;
          }
          meta = compactionNotice;
        } else {
          meta = { kind: "session_notice", ...message.notice };
        }
      } else if (message.role === "system" && message.title) {
        meta = { kind: "system", title: message.title };
      }

      const primaryMessage: AgentChatMessage = {
        id: message.messageId,
        role: message.role,
        content,
        timestamp: message.timestamp,
      };
      if (message.timestampIsApproximate) {
        primaryMessage.timestampIsApproximate = true;
      }
      if (meta) {
        primaryMessage.meta = meta;
      }
      next.push(primaryMessage);
    }

    for (const run of message.subagentRuns ?? []) next.push(managedRunMessage(run));
    if (message.role === "assistant" && message.error)
      next.push(
        buildSessionErrorNoticeMessage(message.timestamp, message.error, message.messageId),
      );

    if (!Number.isNaN(timestampMs)) {
      latestHistoryTimestampMs = Math.max(latestHistoryTimestampMs, timestampMs);
      if (message.role === "user" && (content.length > 0 || userDisplayParts.length > 0)) {
        userAnchorAtMs = timestampMs;
      }
      if (isFinalAssistantMessage) {
        previousAssistantCompletedAtMs = timestampMs;
        // Skip the prefix only if all its timestamps are outside the next turn's window.
        firstPossibleActivityIndex = timestampMs === latestHistoryTimestampMs ? next.length : 0;
      }
    }
  }

  return next;
};

export const mergeLoadedSessionPendingQuestions = (
  session: AgentSessionState,
  rawHistoryQuestions: readonly AgentSessionState["pendingQuestions"][number][],
  questionsAtReadStart?: AgentSessionState["pendingQuestions"],
): AgentSessionState["pendingQuestions"] => {
  const oldQuestionIds = new Set(questionsAtReadStart?.map(pendingInputIdentity));
  const currentQuestionIds = new Set(session.pendingQuestions.map(pendingInputIdentity));
  const historyQuestions = rawHistoryQuestions.filter((request) => {
    const id = pendingInputIdentity(request);
    return !oldQuestionIds.has(id) || currentQuestionIds.has(id);
  });
  const historyQuestionIds = new Set(historyQuestions.map(pendingInputIdentity));
  const pendingQuestions =
    session.livePresence === "present"
      ? session.pendingQuestions
      : [
          ...historyQuestions,
          ...session.pendingQuestions.filter((request) => {
            const requestId = pendingInputIdentity(request);
            if (historyQuestionIds.has(requestId)) return false;
            return (
              request.source !== undefined ||
              (questionsAtReadStart !== undefined && !oldQuestionIds.has(requestId))
            );
          }),
        ];
  return replaceEqualDeep(session.pendingQuestions, pendingQuestions);
};

export const applyLoadedSessionHistory = (
  session: AgentSessionState,
  history: AgentSessionHistoryMessage[],
  messagesAtReadStart?: AgentSessionState["messages"],
  questionsAtReadStart?: AgentSessionState["pendingQuestions"],
): AgentSessionState => {
  const historyMessages = historyToChatMessages(history, {
    role: session.sessionAssociation.kind === "workflow" ? session.sessionAssociation.role : null,
  });
  const loadedMessages = createSessionMessagesState(session.externalSessionId, historyMessages);

  return {
    ...session,
    historyLoadState: "loaded",
    historyLoadFailure: null,
    pendingQuestions: mergeLoadedSessionPendingQuestions(
      session,
      projectBackgroundQuestions(history),
      questionsAtReadStart,
    ),
    messages: settleImageGenerationMessages({
      ...session,
      messages: mergeHistoryMessages(
        session.externalSessionId,
        loadedMessages,
        session.messages,
        messagesAtReadStart,
      ),
    }),
  };
};
