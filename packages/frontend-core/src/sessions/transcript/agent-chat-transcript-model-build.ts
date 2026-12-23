import { startTransition } from "react";
import { scheduleTask } from "../../lib/scheduling";
import {
  findFirstChangedSessionMessageIndex,
  getSessionMessageAt,
  getSessionMessageCount,
  getSessionMessagesMinSingleChangeIndex,
} from "../agent-orchestrator/support/messages";
import type { SessionMessagesState } from "../../types/agent-orchestrator";
import { isSessionSystemPromptMessage } from "../agent-orchestrator/support/session-prompt";
import type { AgentChatTranscriptSession } from "./agent-chat-transcript.types";
import { isAssistantMessageStreaming } from "./agent-chat-streaming";
import {
  type AgentChatTranscriptModel,
  type AgentChatTranscriptModelPrefixMode,
  type AgentChatTranscriptRow,
  createAgentChatTranscriptModelBuilder,
  isVisibleTranscriptMessage,
  prependAgentChatTranscriptModel,
  reuseUnchangedTranscriptRows,
  updateAgentChatTranscriptModelFromPrefix,
} from "./agent-chat-transcript-model";
import type { TranscriptModelCacheEntry } from "./agent-chat-transcript-model-cache";

const streamingTailParentRows = new WeakMap<
  readonly AgentChatTranscriptRow[],
  WeakRef<readonly AgentChatTranscriptRow[]>
>();

const verifiedNoDuplicateMessageIdBefore = new WeakMap<
  SessionMessagesState,
  { id: string; index: number }
>();

/** Returns the previous rows array when `rows` replaced only a streaming assistant tail row. */
export const getStreamingTailParentRows = (
  rows: readonly AgentChatTranscriptRow[],
): readonly AgentChatTranscriptRow[] | undefined => streamingTailParentRows.get(rows)?.deref();

const CHUNK_BUDGET_MS = 6;
const MAX_CHUNK_MESSAGES = 250;
export const MAX_SYNC_MESSAGES = 100;
/** Max earlier-page messages prepended synchronously so paging never starves behind chunked rebuilds. */
export const MAX_SYNC_PREPEND_MESSAGES = 1000;

type UpdatePlan = {
  mode: AgentChatTranscriptModelPrefixMode;
  startIndex: number;
};

type PrependPlan = {
  startMessageIndex: number;
  prependedCount: number;
};

/**
 * Updates the model when a short tail of messages changed or an earlier history page prepended
 * ahead of an unchanged tail. Returns null when the change needs a full build.
 */
export const updateTranscriptModelAtOnce = ({
  session,
  showThinkingMessages,
  previous,
}: {
  session: AgentChatTranscriptSession;
  showThinkingMessages: boolean;
  previous: TranscriptModelCacheEntry | null;
}): AgentChatTranscriptModel | null => {
  if (!previous) {
    return null;
  }
  const plan = planUpdate(previous, session, showThinkingMessages);
  if (plan) {
    return (
      replaceStreamingAnswer(previous, session, plan) ??
      updateAgentChatTranscriptModelFromPrefix({
        session,
        showThinkingMessages,
        previousTranscriptModel: previous,
        startMessageIndex: plan.startIndex,
        mode: plan.mode,
      })
    );
  }
  const prepend = planPrepend(previous, session);
  if (!prepend) {
    return null;
  }
  return prependAgentChatTranscriptModel({
    session,
    showThinkingMessages,
    previousTranscriptModel: previous,
    startMessageIndex: prepend.startMessageIndex,
    prependedCount: prepend.prependedCount,
  });
};

/** One continuing answer keeps its place and leaves the transcript's anchors intact. */
const replaceStreamingAnswer = (
  previous: TranscriptModelCacheEntry,
  session: AgentChatTranscriptSession,
  plan: UpdatePlan,
): AgentChatTranscriptModel | null => {
  if (plan.mode !== "replace-tail" || plan.startIndex !== getSessionMessageCount(session) - 1) {
    return null;
  }
  const row = previous.rows.at(-1);
  const message = getSessionMessageAt(session, plan.startIndex);
  if (
    row?.kind !== "message" ||
    row.message !== previous.session.messages.items[plan.startIndex] ||
    !isAssistantMessageStreaming(row.message) ||
    !message?.content ||
    !isAssistantMessageStreaming(message)
  ) {
    return null;
  }
  const rows = previous.rows.slice();
  rows[rows.length - 1] = { ...row, message };
  streamingTailParentRows.set(rows, new WeakRef(previous.rows));
  return {
    rows,
    turnAnchors: previous.turnAnchors,
    userMessageAnchors: previous.userMessageAnchors,
    hasAttachmentMessages: previous.hasAttachmentMessages,
    lastUserMessageKey: previous.lastUserMessageKey,
    activeStreamingAssistantMessageId: previous.activeStreamingAssistantMessageId,
  };
};

/** Builds the full model in short slices, so input runs between them. Returns the stop. */
export const buildTranscriptModelInChunks = ({
  session,
  showThinkingMessages,
  previous,
  onComplete,
}: {
  session: AgentChatTranscriptSession;
  showThinkingMessages: boolean;
  previous: TranscriptModelCacheEntry | null;
  onComplete: (model: AgentChatTranscriptModel) => void;
}): (() => void) => {
  const builder = createAgentChatTranscriptModelBuilder(session, { showThinkingMessages });
  let stopped = false;
  let cancelChunk: (() => void) | null = null;
  const scheduleChunk = (): void => {
    cancelChunk = scheduleTask(() => {
      cancelChunk = null;
      if (stopped) {
        return;
      }

      const startedAt = now();
      let processed = 0;
      while (
        !builder.isDone() &&
        processed < MAX_CHUNK_MESSAGES &&
        now() - startedAt < CHUNK_BUDGET_MS
      ) {
        processed += builder.step(1);
      }

      if (!builder.isDone()) {
        scheduleChunk();
        return;
      }

      const model = reuseUnchangedTranscriptRows(previous, builder.complete());
      startTransition(() => onComplete(model));
    }, 0);
  };
  scheduleChunk();

  return () => {
    stopped = true;
    cancelChunk?.();
  };
};

/**
 * An append adds rows after the previous ones. A replace cuts the previous rows at the row of the
 * first changed message and builds the rows of the messages from there, as when a tool call, a
 * user message, or the streamed text near the end changes. The first changed message must keep its
 * id and its row, so the cut falls at its place.
 */
const planUpdate = (
  previous: TranscriptModelCacheEntry | null,
  session: AgentChatTranscriptSession,
  showThinkingMessages: boolean,
): UpdatePlan | null => {
  if (!previous) {
    return null;
  }

  const startIndex = findFirstChangedSessionMessageIndex(previous.session.messages, session);
  if (startIndex < 0) {
    return null;
  }

  const previousCount = previous.session.messages.items.length;
  const count = getSessionMessageCount(session);
  if (count < previousCount || count - startIndex > MAX_SYNC_MESSAGES) {
    return null;
  }
  if (startIndex >= previousCount) {
    return { mode: "append", startIndex };
  }

  const previousMessage = previous.session.messages.items[startIndex];
  const message = getSessionMessageAt(session, startIndex);
  const minSingleChangeIndex = getSessionMessagesMinSingleChangeIndex(
    previous.session.messages,
    session.messages,
  );
  const samePrefix =
    (minSingleChangeIndex !== null && minSingleChangeIndex >= startIndex) ||
    hasSamePrefix(previous, session, startIndex);
  if (!previousMessage || !message || previousMessage.id !== message.id || !samePrefix) {
    return null;
  }
  if (
    !isVisibleTranscriptMessage(previousMessage, showThinkingMessages) &&
    !isVisibleTranscriptMessage(message, showThinkingMessages)
  ) {
    // Hidden thinking messages streaming at the tail leave previous.rows intact when no later
    // visible message existed in the previous tail.
    for (let index = startIndex + 1; index < previousCount; index += 1) {
      const laterPreviousMessage = previous.session.messages.items[index];
      if (
        laterPreviousMessage &&
        isVisibleTranscriptMessage(laterPreviousMessage, showThinkingMessages)
      ) {
        return null;
      }
    }
    return { mode: "append", startIndex };
  }
  const previousVerified = verifiedNoDuplicateMessageIdBefore.get(previous.session.messages);
  const alreadyVerifiedUnique =
    previousVerified !== undefined &&
    previousVerified.id === message.id &&
    previousVerified.index === startIndex;
  if (
    !isVisibleTranscriptMessage(message, showThinkingMessages) ||
    (!alreadyVerifiedUnique &&
      hasMessageInPrefix(previous.session.messages, message.id, startIndex))
  ) {
    return null;
  }
  verifiedNoDuplicateMessageIdBefore.set(session.messages, { id: message.id, index: startIndex });
  return { mode: "replace-tail", startIndex };
};

/**
 * Detects a pure earlier-page prepend ahead of an unchanged cached tail (preserving any leading
 * system prompt at index 0) where no prepended message ID collides with the tail so every tail
 * row key and occurrence stays unchanged.
 */
const planPrepend = (
  previous: TranscriptModelCacheEntry,
  session: AgentChatTranscriptSession,
): PrependPlan | null => {
  const previousItems = previous.session.messages.items;
  const previousCount = previousItems.length;
  const nextCount = getSessionMessageCount(session);
  const prependedCount = nextCount - previousCount;
  if (previousCount === 0 || prependedCount <= 0 || prependedCount > MAX_SYNC_PREPEND_MESSAGES) {
    return null;
  }

  let leadingSystemCount = 0;
  while (leadingSystemCount < previousCount) {
    const item = previousItems[leadingSystemCount];
    if (!item || !isSessionSystemPromptMessage(item)) break;
    leadingSystemCount += 1;
  }

  for (let index = 0; index < leadingSystemCount; index += 1) {
    if (previousItems[index] !== getSessionMessageAt(session, index)) {
      return null;
    }
  }
  for (let index = leadingSystemCount; index < previousCount; index += 1) {
    if (previousItems[index] !== getSessionMessageAt(session, index + prependedCount)) {
      return null;
    }
  }

  const prependedIds = new Set<string>();
  for (let index = leadingSystemCount; index < leadingSystemCount + prependedCount; index += 1) {
    const message = getSessionMessageAt(session, index);
    if (!message) return null;
    if (leadingSystemCount > 0 && isSessionSystemPromptMessage(message)) {
      return null;
    }
    prependedIds.add(message.id);
  }
  for (let index = 0; index < previousCount; index += 1) {
    const item = previousItems[index];
    if (item && prependedIds.has(item.id)) {
      return null;
    }
  }

  return { startMessageIndex: leadingSystemCount, prependedCount };
};

const hasSamePrefix = (
  previous: TranscriptModelCacheEntry,
  session: AgentChatTranscriptSession,
  endIndex: number,
): boolean => {
  for (let index = 0; index < endIndex; index += 1) {
    if (previous.session.messages.items[index] !== getSessionMessageAt(session, index)) {
      return false;
    }
  }
  return true;
};

const hasMessageInPrefix = (
  messages: AgentChatTranscriptSession["messages"],
  messageId: string,
  endIndex: number,
): boolean => {
  for (let index = 0; index < endIndex; index += 1) {
    if (messages.items[index]?.id === messageId) {
      return true;
    }
  }
  return false;
};

// Millisecond resolution is enough for the chunk budget, and every runtime supplies it.
const now = (): number => Date.now();
