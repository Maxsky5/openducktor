import type { AgentUserMessageDisplayPart } from "@openducktor/core";
import type { AgentChatMessage, SessionMessagesState } from "../../../types/agent-orchestrator";
import { applyMessageTimestamp, haveSameMessageTimestamp } from "./message-timestamp";
import {
  messageTimestampMs,
  sessionMessageTimestampInsertionIndex,
} from "./message-timestamp-ordering";
import { awaitsRuntime, laterUserMessageState } from "../../messages/user-message-state";

type MessageRole = AgentChatMessage["role"];

export type SessionMessageOwner = {
  externalSessionId: string;
  messages: SessionMessagesState;
};

export type SessionMessagesRevision = {
  externalSessionId: string;
  count: number;
  version: number;
};

const areMessagesShallowEqual = (left: AgentChatMessage, right: AgentChatMessage): boolean => {
  return (
    left.id === right.id &&
    left.role === right.role &&
    left.content === right.content &&
    haveSameMessageTimestamp(left, right) &&
    left.meta === right.meta
  );
};

const getSessionState = (owner: SessionMessageOwner): SessionMessagesState => {
  if (owner.messages.externalSessionId === owner.externalSessionId) {
    return owner.messages;
  }

  throw new Error(
    `Session messages for '${owner.externalSessionId}' belong to '${owner.messages.externalSessionId}'.`,
  );
};

const getMessageData = (owner: SessionMessageOwner): readonly AgentChatMessage[] => {
  return getSessionState(owner).items;
};

type AncestorChange = {
  ref: WeakRef<SessionMessagesState>;
  minChangedIndex: number;
};

type SessionMessagesMetadata = {
  /** The first entry is the direct parent. */
  ancestors: readonly AncestorChange[];
  hasHostOperation: boolean | null;
  hasUnresolvedSessionError: boolean | null;
};

const MAX_TRACKED_ANCESTORS = 4;

const buildTrackedAncestors = (
  previous: SessionMessagesState,
  previousMeta: SessionMessagesMetadata | undefined,
  changedIndex: number,
): readonly AncestorChange[] => {
  if (changedIndex < 0) {
    return [];
  }
  const ancestors: AncestorChange[] = [
    { ref: new WeakRef(previous), minChangedIndex: changedIndex },
  ];
  if (previousMeta) {
    for (const entry of previousMeta.ancestors) {
      if (ancestors.length >= MAX_TRACKED_ANCESTORS) break;
      if (entry.ref.deref() === undefined) continue;
      ancestors.push({
        ref: entry.ref,
        minChangedIndex: Math.min(entry.minChangedIndex, changedIndex),
      });
    }
  }
  return ancestors;
};

const sessionMessagesMetadata = new WeakMap<SessionMessagesState, SessionMessagesMetadata>();

const isHostOperationMessage = (message: AgentChatMessage): boolean =>
  message.id.startsWith("host-operation:");

const isUnresolvedSessionErrorMessage = (message: AgentChatMessage): boolean =>
  message.meta?.kind === "session_notice" &&
  message.meta.reason === "session_error" &&
  Boolean(message.meta.unresolvedSubmissionId);

export type SessionMessagesNoticeFlags = {
  hasHostOperation: boolean;
  hasUnresolvedSessionError: boolean;
};

export const getSessionMessagesNoticeFlags = (
  state: SessionMessagesState,
): SessionMessagesNoticeFlags => {
  const existing = sessionMessagesMetadata.get(state);
  if (
    existing &&
    existing.hasHostOperation !== null &&
    existing.hasUnresolvedSessionError !== null
  ) {
    return {
      hasHostOperation: existing.hasHostOperation,
      hasUnresolvedSessionError: existing.hasUnresolvedSessionError,
    };
  }
  const hasHostOperation = state.items.some(isHostOperationMessage);
  const hasUnresolvedSessionError = state.items.some(isUnresolvedSessionErrorMessage);
  if (existing) {
    existing.hasHostOperation = hasHostOperation;
    existing.hasUnresolvedSessionError = hasUnresolvedSessionError;
  } else {
    sessionMessagesMetadata.set(state, {
      ancestors: [],
      hasHostOperation,
      hasUnresolvedSessionError,
    });
  }
  return { hasHostOperation, hasUnresolvedSessionError };
};

export const getSessionMessagesSingleChange = (
  state: SessionMessagesState,
): { parent: SessionMessagesState; index: number } | null => {
  const direct = sessionMessagesMetadata.get(state)?.ancestors[0];
  const parent = direct?.ref.deref();
  return direct && parent ? { parent, index: direct.minChangedIndex } : null;
};

export const recordDerivedSessionMessagesSingleChange = (
  previous: SessionMessagesState,
  next: SessionMessagesState,
  changedIndex: number,
): void => {
  sessionMessagesMetadata.set(next, {
    ancestors: buildTrackedAncestors(previous, sessionMessagesMetadata.get(previous), changedIndex),
    hasHostOperation: null,
    hasUnresolvedSessionError: null,
  });
};

/**
 * Returns the earliest index changed when `next` derives from `previous` through at most four
 * append or in-place single-message updates, proving every earlier index is identical by reference.
 */
export const getSessionMessagesMinSingleChangeIndex = (
  previous: SessionMessagesState,
  next: SessionMessagesState,
): number | null => {
  const meta = sessionMessagesMetadata.get(next);
  if (!meta) return null;
  for (const entry of meta.ancestors) {
    if (entry.ref.deref() === previous) {
      return entry.minChangedIndex;
    }
  }
  return null;
};

const createDerivedState = (
  previous: SessionMessagesState,
  messages: AgentChatMessage[],
  change?: {
    changedIndex: number;
    addedOrUpdated?: AgentChatMessage;
    isInPlaceReplace?: boolean;
  },
): SessionMessagesState => {
  const next: SessionMessagesState = {
    externalSessionId: previous.externalSessionId,
    items: messages,
    version: previous.version + 1,
  };
  const previousMeta = sessionMessagesMetadata.get(previous);
  const carryNoticeFlag = (
    isNotice: (message: AgentChatMessage) => boolean,
    previousFlag: boolean | null | undefined,
  ): boolean | null => {
    if (!change?.addedOrUpdated) return null;
    if (isNotice(change.addedOrUpdated)) return true;
    // The replaced message can be the only notice.
    if (previousFlag && change.isInPlaceReplace) return null;
    return previousFlag ?? null;
  };
  sessionMessagesMetadata.set(next, {
    ancestors: buildTrackedAncestors(previous, previousMeta, change?.changedIndex ?? -1),
    hasHostOperation: carryNoticeFlag(isHostOperationMessage, previousMeta?.hasHostOperation),
    hasUnresolvedSessionError: carryNoticeFlag(
      isUnresolvedSessionErrorMessage,
      previousMeta?.hasUnresolvedSessionError,
    ),
  });
  return next;
};

const findMessageIndexById = (owner: SessionMessageOwner, messageId: string): number =>
  getMessageData(owner).findLastIndex((message) => message.id === messageId);

const findLastMessageIndexByRole = (
  owner: SessionMessageOwner,
  role: MessageRole,
  predicate?: (message: AgentChatMessage, index: number) => boolean,
): number =>
  getMessageData(owner).findLastIndex(
    (message, index) => message.role === role && (!predicate || predicate(message, index)),
  );

const CODEX_SYNTHETIC_USER_MESSAGE_CONFIRMATION_WINDOW_MS = 10_000;

const userMessageAttachments = (
  message: AgentChatMessage,
): readonly Extract<AgentUserMessageDisplayPart, { kind: "attachment" }>["attachment"][] => {
  if (message.meta?.kind !== "user") {
    return [];
  }

  return (message.meta.parts ?? []).flatMap((part) =>
    part.kind === "attachment" ? [part.attachment] : [],
  );
};

export const haveSameUserMessageAttachmentIdentity = (
  left: AgentChatMessage,
  right: AgentChatMessage,
): boolean => {
  const leftAttachments = userMessageAttachments(left);
  const rightAttachments = userMessageAttachments(right);
  return (
    leftAttachments.length === rightAttachments.length &&
    leftAttachments.every((attachment, index) => {
      const otherAttachment = rightAttachments[index];
      return attachment.kind === otherAttachment?.kind && attachment.path === otherAttachment.path;
    })
  );
};

const isCodexSyntheticUserMessageId = (messageId: string): boolean =>
  messageId.startsWith("codex-user-");

const confirmsCodexSyntheticUserMessage = (
  existing: AgentChatMessage,
  incoming: AgentChatMessage & { role: "user" },
): boolean => {
  if (
    existing.role !== "user" ||
    existing.content !== incoming.content ||
    !haveSameUserMessageAttachmentIdentity(existing, incoming) ||
    !isCodexSyntheticUserMessageId(existing.id) ||
    isCodexSyntheticUserMessageId(incoming.id)
  ) {
    return false;
  }

  const existingTimestampMs = messageTimestampMs(existing);
  const incomingTimestampMs = messageTimestampMs(incoming);
  if (existingTimestampMs === null || incomingTimestampMs === null) {
    return false;
  }

  return (
    Math.abs(existingTimestampMs - incomingTimestampMs) <=
    CODEX_SYNTHETIC_USER_MESSAGE_CONFIRMATION_WINDOW_MS
  );
};

export const createSessionMessagesState = (
  externalSessionId: string,
  messages: readonly AgentChatMessage[] = [],
  version = 0,
): SessionMessagesState => {
  return {
    externalSessionId,
    items: [...messages],
    version,
  };
};

export const toSessionMessagesState = (owner: SessionMessageOwner): SessionMessagesState => {
  return getSessionState(owner);
};

export const getSessionMessagesRevision = (owner: SessionMessageOwner): SessionMessagesRevision => {
  const state = getSessionState(owner);
  return {
    externalSessionId: state.externalSessionId,
    count: state.items.length,
    version: state.version,
  };
};

export const areSessionMessagesSameRevision = (
  leftOwner: SessionMessageOwner,
  rightOwner: SessionMessageOwner,
): boolean => {
  if (leftOwner.messages === rightOwner.messages) {
    return true;
  }

  const left = getSessionMessagesRevision(leftOwner);
  const right = getSessionMessagesRevision(rightOwner);
  return (
    left.externalSessionId === right.externalSessionId &&
    left.count === right.count &&
    left.version === right.version
  );
};

export const getSessionMessageCount = (owner: SessionMessageOwner): number => {
  return getSessionState(owner).items.length;
};

export const getSessionMessageAt = (
  owner: SessionMessageOwner,
  index: number,
): AgentChatMessage | undefined => {
  return getMessageData(owner)[index];
};

export const getSessionMessages = (owner: SessionMessageOwner): readonly AgentChatMessage[] => {
  return getMessageData(owner);
};

export const forEachSessionMessage = (
  owner: SessionMessageOwner,
  visitor: (message: AgentChatMessage, index: number) => void,
): void => {
  forEachSessionMessageFrom(owner, 0, visitor);
};

export const forEachSessionMessageFrom = (
  owner: SessionMessageOwner,
  startIndex: number,
  visitor: (message: AgentChatMessage, index: number) => void,
): void => {
  const messages = getMessageData(owner);
  for (let index = startIndex; index < messages.length; index += 1) {
    const message = messages[index];
    if (message) {
      visitor(message, index);
    }
  }
};

export const someSessionMessage = (
  owner: SessionMessageOwner,
  predicate: (message: AgentChatMessage, index: number) => boolean,
): boolean => getMessageData(owner).some(predicate);

export const findSessionMessageById = (
  owner: SessionMessageOwner,
  messageId: string,
): AgentChatMessage | undefined => {
  const index = findMessageIndexById(owner, messageId);
  return index >= 0 ? getMessageData(owner)[index] : undefined;
};

export const findLastSessionMessageByRole = (
  owner: SessionMessageOwner,
  role: MessageRole,
  predicate?: (message: AgentChatMessage, index: number) => boolean,
): AgentChatMessage | undefined => {
  const index = findLastMessageIndexByRole(owner, role, predicate);
  return index >= 0 ? getMessageData(owner)[index] : undefined;
};

export const findLastToolSessionMessage = (
  owner: SessionMessageOwner,
  predicate?: (message: AgentChatMessage, index: number) => boolean,
): AgentChatMessage | undefined => {
  return findLastSessionMessageByRole(owner, "tool", predicate);
};

export const isFinalAssistantChatMessage = (
  message: AgentChatMessage | undefined | null,
): message is AgentChatMessage & {
  role: "assistant";
  meta: Extract<NonNullable<AgentChatMessage["meta"]>, { kind: "assistant" }> & {
    isFinal: true;
  };
} => {
  return (
    message?.role === "assistant" &&
    message.meta?.kind === "assistant" &&
    message.meta.isFinal === true
  );
};

export const appendSessionMessage = (
  owner: SessionMessageOwner,
  message: AgentChatMessage,
): SessionMessagesState => {
  const previous = getSessionState(owner);
  return createDerivedState(previous, [...previous.items, message], {
    changedIndex: previous.items.length,
    addedOrUpdated: message,
  });
};

export const removeSessionMessageById = (
  owner: SessionMessageOwner,
  messageId: string,
): SessionMessagesState => {
  const previous = getSessionState(owner);
  const index = findMessageIndexById(owner, messageId);
  if (index < 0) {
    return previous;
  }

  const nextMessages = previous.items.slice();
  nextMessages.splice(index, 1);
  return createDerivedState(previous, nextMessages);
};

export const updateSessionMessagesByRole = (
  owner: SessionMessageOwner,
  role: MessageRole,
  updater: (message: AgentChatMessage, index: number) => AgentChatMessage,
): SessionMessagesState => {
  const previous = getSessionState(owner);
  let nextMessages: AgentChatMessage[] | null = null;

  for (let index = 0; index < previous.items.length; index += 1) {
    const existing = previous.items[index];
    if (!existing || existing.role !== role) {
      continue;
    }

    const updated = updater(existing, index);
    if (updated === existing || areMessagesShallowEqual(existing, updated)) {
      continue;
    }

    if (!nextMessages) {
      nextMessages = previous.items.slice();
    }
    nextMessages[index] = updated;
  }

  return nextMessages ? createDerivedState(previous, nextMessages) : previous;
};

export const upsertSessionMessage = (
  owner: SessionMessageOwner,
  message: AgentChatMessage,
): SessionMessagesState => {
  const previous = getSessionState(owner);
  const index = findMessageIndexById(owner, message.id);
  return index < 0 ? appendSessionMessage(owner, message) : mergeAtIndex(previous, index, message);
};

export const replaceSessionMessageById = (
  owner: SessionMessageOwner,
  replacedMessageId: string,
  message: AgentChatMessage,
): SessionMessagesState => {
  const previous = getSessionState(owner);
  const index = findMessageIndexById(owner, replacedMessageId);
  return index >= 0 ? mergeAtIndex(previous, index, message) : previous;
};

export const upsertUserSessionMessage = (
  owner: SessionMessageOwner,
  message: AgentChatMessage & { role: "user" },
): SessionMessagesState => {
  const previous = getSessionState(owner);
  const idIndex = findMessageIndexById(owner, message.id);
  if (idIndex >= 0) {
    return mergeAtIndex(previous, idIndex, message);
  }

  const equivalentIndex = findLastMessageIndexByRole(
    owner,
    "user",
    (existing) =>
      (existing.content === message.content &&
        existing.timestamp === message.timestamp &&
        haveSameUserMessageAttachmentIdentity(existing, message)) ||
      confirmsCodexSyntheticUserMessage(existing, message),
  );
  if (equivalentIndex >= 0) {
    return mergeAtIndex(previous, equivalentIndex, message);
  }

  return appendSessionMessage(owner, message);
};

const insertSessionMessageByTimestamp = (
  owner: SessionMessageOwner,
  message: AgentChatMessage,
): SessionMessagesState => {
  const previous = getSessionState(owner);
  const insertionIndex = sessionMessageTimestampInsertionIndex(previous.items, message);
  if (insertionIndex === previous.items.length) {
    return appendSessionMessage(owner, message);
  }

  const nextMessages = previous.items.slice();
  nextMessages.splice(insertionIndex, 0, message);
  return createDerivedState(previous, nextMessages);
};

export const upsertSessionMessageByTimestamp = (
  owner: SessionMessageOwner,
  message: AgentChatMessage,
): SessionMessagesState => {
  const previous = getSessionState(owner);
  const index = findMessageIndexById(owner, message.id);
  if (index >= 0) {
    return mergeAtIndex(previous, index, message);
  }

  return insertSessionMessageByTimestamp(owner, message);
};

export const sessionMessageSourceId = (message: AgentChatMessage): string => {
  const meta = message.meta;
  if ((meta?.kind === "assistant" || meta?.kind === "subagent") && meta.sourceMessageId) {
    return meta.sourceMessageId;
  }
  const prefix = meta?.kind === "tool" ? "tool:" : meta?.kind === "reasoning" ? "thinking:" : null;
  const partId =
    meta?.kind === "tool"
      ? meta.callId.trim() || meta.partId
      : meta?.kind === "reasoning"
        ? meta.partId
        : null;
  if (prefix && partId && message.id.startsWith(prefix) && message.id.endsWith(`:${partId}`)) {
    return message.id.slice(prefix.length, -(partId.length + 1));
  }
  return message.id;
};

export const sessionMessageBelongsToSourceMessage = (
  message: AgentChatMessage,
  sourceMessageId: string,
): boolean =>
  message.id === sourceMessageId ||
  message.id.startsWith(`thinking:${sourceMessageId}:`) ||
  message.id.startsWith(`tool:${sourceMessageId}:`) ||
  sessionMessageSourceId(message) === sourceMessageId;

export const findFirstChangedSessionMessageIndex = (
  previousMessages: SessionMessagesState | null,
  nextOwner: SessionMessageOwner,
): number => {
  if (previousMessages === null) {
    return 0;
  }

  const next = getSessionState(nextOwner);
  if (previousMessages.externalSessionId !== next.externalSessionId) {
    return 0;
  }
  if (previousMessages === next) {
    return -1;
  }

  const previousData = previousMessages.items;
  const nextData = next.items;
  if (nextData.length < previousData.length) {
    return 0;
  }

  let index = previousData.length - 1;
  while (index >= 0 && previousData[index] === nextData[index]) {
    index -= 1;
  }
  if (index < 0) {
    return nextData.length > previousData.length ? previousData.length : -1;
  }

  while (index > 0 && previousData[index - 1] !== nextData[index - 1]) {
    index -= 1;
  }
  return index;
};

function mergeAtIndex(
  previous: SessionMessagesState,
  index: number,
  incoming: AgentChatMessage,
): SessionMessagesState {
  const existing = previous.items[index];
  if (!existing) {
    return previous;
  }

  let merged = applyMessageTimestamp({ ...existing, ...incoming }, incoming);
  // A queued send response can arrive after the live delivery event.
  if (existing.meta?.kind === "user" && merged.meta?.kind === "user") {
    const state = laterUserMessageState(existing.meta.state, merged.meta.state);
    if (state !== merged.meta.state) {
      merged = applyMessageTimestamp({ ...merged, meta: { ...merged.meta, state } }, existing);
    }
  }
  if (areMessagesShallowEqual(existing, merged)) {
    return previous;
  }

  const nextMessages = previous.items.slice();
  // Native inbox consumption can assign the user a later timestamp.
  if (
    existing.meta?.kind === "user" &&
    awaitsRuntime(existing.meta.state) &&
    merged.meta?.kind === "user" &&
    !awaitsRuntime(merged.meta.state) &&
    existing.timestamp !== merged.timestamp
  ) {
    nextMessages.splice(index, 1);
    nextMessages.splice(sessionMessageTimestampInsertionIndex(nextMessages, merged), 0, merged);
    return createDerivedState(previous, nextMessages);
  }
  nextMessages[index] = merged;
  return createDerivedState(previous, nextMessages, {
    changedIndex: index,
    addedOrUpdated: merged,
    isInPlaceReplace: true,
  });
}
