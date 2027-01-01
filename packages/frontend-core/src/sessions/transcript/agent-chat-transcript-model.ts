import { agentSessionIdentityKey } from "../../lib/agent-session-identity";
import {
  forEachSessionMessageFrom,
  getSessionMessageAt,
  getSessionMessageCount,
  isFinalAssistantChatMessage,
} from "../agent-orchestrator/support/messages";
import type { AgentChatMessage } from "../../types/agent-orchestrator";
import { isSessionSystemPromptMessage } from "../agent-orchestrator/support/session-prompt";
import type { AgentChatTranscriptSession } from "./agent-chat-transcript.types";

import { awaitsRuntime } from "../messages/user-message-state";
import { isAssistantMessageStreaming } from "./agent-chat-streaming";

export type AgentChatTranscriptRow =
  | {
      kind: "turn_duration";
      key: string;
      durationMs: number;
    }
  | {
      kind: "fork_boundary";
      key: string;
      label: string;
      parentExternalSessionId: string;
    }
  | {
      kind: "compaction";
      key: string;
      status: "running" | "completed";
      label: string;
      context: string | null;
    }
  | {
      kind: "message";
      key: string;
      message: AgentChatMessage;
    };

export type AgentChatTurnAnchor = {
  key: string;
  startRow: number;
  endRowExclusive: number;
};

/** A user message row. Its message section runs up to the next user message row. */
export type AgentChatUserMessageAnchor = {
  rowKey: string;
  rowIndex: number;
  message: AgentChatMessage;
};

type AgentChatTranscriptMetadata = {
  activeStreamingAssistantMessageId: string | null;
};

export type AgentChatTranscriptModel = AgentChatTranscriptMetadata & {
  rows: AgentChatTranscriptRow[];
  turnAnchors: AgentChatTurnAnchor[];
  userMessageAnchors: AgentChatUserMessageAnchor[];
};

type BuildAgentChatTranscriptModelOptions = {
  showThinkingMessages: boolean;
};

export type AgentChatTranscriptModelBuilder = {
  step: (maxMessages?: number) => number;
  isDone: () => boolean;
  complete: () => AgentChatTranscriptModel;
};

export type AgentChatTranscriptModelPrefixMode = "append" | "replace-tail";

/**
 * Prepends newly loaded earlier history messages ahead of an unchanged cached transcript tail,
 * preserving every existing tail row object reference so memoized rows do not re-render.
 * Caller must guarantee that `prependedCount` messages starting at `startMessageIndex` introduce
 * no duplicate message IDs colliding with the retained tail.
 */
export function prependAgentChatTranscriptModel({
  session,
  showThinkingMessages,
  previousTranscriptModel,
  startMessageIndex,
  prependedCount,
}: {
  session: AgentChatTranscriptSession;
  showThinkingMessages: boolean;
  previousTranscriptModel: AgentChatTranscriptModel;
  startMessageIndex: number;
  prependedCount: number;
}): AgentChatTranscriptModel {
  const sessionKey = agentSessionIdentityKey(session);
  const prefixRows: AgentChatTranscriptRow[] = [];
  const prefixMetadata: AgentChatTranscriptMetadata = {
    activeStreamingAssistantMessageId: null,
  };
  const occurrences = new Map<string, number>();
  const endMessageIndex = startMessageIndex + prependedCount;
  for (let index = startMessageIndex; index < endMessageIndex; index += 1) {
    const message = getSessionMessageAt(session, index);
    if (!message) continue;
    updateAggregateMetadataForMessage({ message, metadata: prefixMetadata });
    const occurrence = occurrences.get(transcriptRowId(message)) ?? 0;
    occurrences.set(transcriptRowId(message), occurrence + 1);
    appendMessageRows(prefixRows, sessionKey, message, occurrence, showThinkingMessages);
  }

  const metadata: AgentChatTranscriptMetadata = {
    activeStreamingAssistantMessageId:
      previousTranscriptModel.activeStreamingAssistantMessageId ??
      prefixMetadata.activeStreamingAssistantMessageId,
  };

  if (prefixRows.length === 0) {
    if (
      metadata.activeStreamingAssistantMessageId ===
      previousTranscriptModel.activeStreamingAssistantMessageId
    ) {
      return previousTranscriptModel;
    }
    return {
      ...previousTranscriptModel,
      ...metadata,
    };
  }

  const visibleRows = placeInitialSystemPrompt([...prefixRows, ...previousTranscriptModel.rows]);
  return {
    rows: visibleRows,
    turnAnchors: buildAgentChatTurnAnchors(visibleRows),
    userMessageAnchors: buildAgentChatUserMessageAnchors(
      visibleRows,
      previousTranscriptModel.userMessageAnchors,
    ),
    ...metadata,
  };
}

export const isVisibleTranscriptMessage = (
  message: AgentChatMessage,
  showThinkingMessages: boolean,
): boolean => message.role !== "thinking" || showThinkingMessages;

/**
 * What names the row of a message. The row of a send keeps its name when the host gives the message
 * its own ID, and the row of a streamed answer keeps its name when its finished part replaces it.
 * So the row stays mounted with its entry motion, and only the rows from there build again.
 */
export const transcriptRowId = ({ id, rowId, meta }: AgentChatMessage): string =>
  meta?.kind === "user" && meta.submissionId !== undefined
    ? `submission:${meta.submissionId}`
    : (rowId ?? id);

/**
 * The agent finished the text before a tool call or a user message that it read. Such a text never
 * turns final, so without this an answer of an earlier turn would stream again in the next turn. A
 * message that waits for the agent comes while the text still grows.
 */
const endsEarlierText = ({ role, meta }: AgentChatMessage): boolean =>
  role === "tool" || (role === "user" && !(meta?.kind === "user" && awaitsRuntime(meta.state)));

const updateAggregateMetadataForMessage = ({
  message,
  metadata,
}: {
  message: AgentChatMessage;
  metadata: AgentChatTranscriptMetadata;
}): void => {
  if (isAssistantMessageStreaming(message)) {
    metadata.activeStreamingAssistantMessageId = message.id;
  } else if (endsEarlierText(message)) {
    metadata.activeStreamingAssistantMessageId = null;
  }
};

const appendMessageRows = (
  rows: AgentChatTranscriptRow[],
  sessionKey: string,
  message: AgentChatMessage,
  occurrence: number,
  showThinkingMessages: boolean,
): void => {
  if (!isVisibleTranscriptMessage(message, showThinkingMessages)) {
    return;
  }

  const assistantMeta = message.meta?.kind === "assistant" ? message.meta : null;
  const turnDurationMs = assistantMeta?.durationMs;
  const shouldShowTurnDuration =
    isFinalAssistantChatMessage(message) && turnDurationMs !== undefined && turnDurationMs > 0;
  const rowKey = `${sessionKey}:${encodeURIComponent(transcriptRowId(message))}:${occurrence}`;
  const notice = message.meta?.kind === "session_notice" ? message.meta : null;

  if (notice?.reason === "session_compacted") {
    const status = notice.compactionStatus === "running" ? "running" : "completed";
    const context = status === "completed" ? notice.summary?.trim() || null : null;
    rows.push({
      kind: "compaction",
      key: `${rowKey}:compaction`,
      status,
      label: context ? "Compacted" : message.content.trim() || "Compacted",
      context,
    });
    return;
  }

  if (notice?.reason === "session_forked") {
    rows.push({
      kind: "fork_boundary",
      key: `${rowKey}:fork-boundary`,
      label: notice.title,
      parentExternalSessionId: notice.parentExternalSessionId,
    });
    return;
  }

  if (shouldShowTurnDuration) {
    rows.push({
      kind: "turn_duration",
      key: `${rowKey}:duration`,
      durationMs: turnDurationMs,
    });
  }

  if (
    message.role === "assistant" &&
    message.meta?.kind === "assistant" &&
    message.content.length === 0
  ) {
    return;
  }

  rows.push({
    kind: "message",
    key: rowKey,
    message,
  });
};

const placeInitialSystemPrompt = (rows: AgentChatTranscriptRow[]): AgentChatTranscriptRow[] => {
  const initialPrompt = rows.find(
    (row) => row.kind === "message" && isSessionSystemPromptMessage(row.message),
  );
  if (!initialPrompt) return rows;
  const visible = rows.filter(
    (row) => row.kind !== "message" || !isSessionSystemPromptMessage(row.message),
  );
  const firstUser = visible.findIndex(
    (row) => row.kind === "message" && row.message.role === "user",
  );
  visible.splice(firstUser < 0 ? 0 : firstUser, 0, initialPrompt);
  return visible;
};

export function createAgentChatTranscriptModelBuilder(
  session: AgentChatTranscriptSession,
  { showThinkingMessages }: BuildAgentChatTranscriptModelOptions,
): AgentChatTranscriptModelBuilder {
  const rows: AgentChatTranscriptRow[] = [];
  const sessionKey = agentSessionIdentityKey(session);
  const messageCount = getSessionMessageCount(session);
  const metadata: AgentChatTranscriptMetadata = {
    activeStreamingAssistantMessageId: null,
  };
  let nextMessageIndex = 0;
  const occurrences = new Map<string, number>();

  const processMessage = (message: AgentChatMessage): void => {
    updateAggregateMetadataForMessage({ message, metadata });
    const occurrence = occurrences.get(transcriptRowId(message)) ?? 0;
    occurrences.set(transcriptRowId(message), occurrence + 1);

    appendMessageRows(rows, sessionKey, message, occurrence, showThinkingMessages);
  };

  return {
    step(maxMessages = Number.POSITIVE_INFINITY): number {
      let processedCount = 0;
      while (processedCount < maxMessages && nextMessageIndex < messageCount) {
        const message = getSessionMessageAt(session, nextMessageIndex);
        if (message) {
          processMessage(message);
        }
        nextMessageIndex += 1;
        processedCount += 1;
      }
      return processedCount;
    },
    isDone(): boolean {
      return nextMessageIndex >= messageCount;
    },
    complete(): AgentChatTranscriptModel {
      if (nextMessageIndex < messageCount) {
        this.step();
      }

      const visibleRows = placeInitialSystemPrompt(rows);
      return {
        rows: visibleRows,
        turnAnchors: buildAgentChatTurnAnchors(visibleRows),
        userMessageAnchors: buildAgentChatUserMessageAnchors(visibleRows),
        ...metadata,
      };
    },
  };
}

export function buildAgentChatTranscriptModel(
  session: AgentChatTranscriptSession,
  { showThinkingMessages }: BuildAgentChatTranscriptModelOptions,
): AgentChatTranscriptModel {
  return createAgentChatTranscriptModelBuilder(session, { showThinkingMessages }).complete();
}

const findRowIndexForMessage = (
  rows: AgentChatTranscriptRow[],
  message: AgentChatMessage,
): number => {
  const rowId = transcriptRowId(message);
  let matchingRowIndex = -1;
  for (let rowIndex = rows.length - 1; rowIndex >= 0; rowIndex -= 1) {
    const row = rows[rowIndex];
    if (row?.kind === "message" && transcriptRowId(row.message) === rowId) {
      if (matchingRowIndex >= 0) {
        return -1;
      }
      matchingRowIndex = rowIndex;
    }
  }

  return matchingRowIndex;
};

const buildMetadataFromRows = (rows: AgentChatTranscriptRow[]): AgentChatTranscriptMetadata => {
  const metadata: AgentChatTranscriptMetadata = {
    activeStreamingAssistantMessageId: null,
  };

  for (const row of rows) {
    if (row.kind === "message") {
      updateAggregateMetadataForMessage({ message: row.message, metadata });
    }
  }

  return metadata;
};

// This helper intentionally trusts the caller's incremental safety plan. Use append mode only
// for true tail appends; replace-tail is the only mode allowed to cut by row id.
export function updateAgentChatTranscriptModelFromPrefix({
  session,
  showThinkingMessages,
  previousTranscriptModel,
  startMessageIndex,
  mode,
}: {
  session: AgentChatTranscriptSession;
  showThinkingMessages: boolean;
  previousTranscriptModel: AgentChatTranscriptModel;
  startMessageIndex: number;
  mode: AgentChatTranscriptModelPrefixMode;
}): AgentChatTranscriptModel | null {
  const sessionKey = agentSessionIdentityKey(session);
  const messageCount = getSessionMessageCount(session);
  let firstTailRowIndex = previousTranscriptModel.rows.length;

  if (mode === "replace-tail") {
    for (let messageIndex = startMessageIndex; messageIndex < messageCount; messageIndex += 1) {
      const message = getSessionMessageAt(session, messageIndex);
      if (!message || !isVisibleTranscriptMessage(message, showThinkingMessages)) {
        continue;
      }

      const messageRowIndex = findRowIndexForMessage(previousTranscriptModel.rows, message);
      if (messageRowIndex < 0) {
        return null;
      }
      const maybeDurationRowIndex = messageRowIndex - 1;
      const maybeDurationRow = previousTranscriptModel.rows[maybeDurationRowIndex];
      firstTailRowIndex =
        maybeDurationRow?.kind === "turn_duration" &&
        maybeDurationRow.key === `${previousTranscriptModel.rows[messageRowIndex]?.key}:duration`
          ? maybeDurationRowIndex
          : messageRowIndex;
      break;
    }
    // The system prompt row moves before the first user row, out of message order. A cut before
    // it would lose it, so that change needs a full build.
    for (
      let rowIndex = firstTailRowIndex;
      rowIndex < previousTranscriptModel.rows.length;
      rowIndex += 1
    ) {
      const row = previousTranscriptModel.rows[rowIndex];
      if (row?.kind === "message" && isSessionSystemPromptMessage(row.message)) {
        return null;
      }
    }
  }

  const isAppendMode = mode === "append";
  const prefixRows = isAppendMode
    ? previousTranscriptModel.rows
    : previousTranscriptModel.rows.slice(0, firstTailRowIndex);
  const metadata = isAppendMode
    ? {
        activeStreamingAssistantMessageId:
          previousTranscriptModel.activeStreamingAssistantMessageId,
      }
    : buildMetadataFromRows(prefixRows);
  const tailRows: AgentChatTranscriptRow[] = [];

  const occurrences = new Map<string, number>();
  forEachSessionMessageFrom(session, startMessageIndex, (message) => {
    occurrences.set(transcriptRowId(message), 0);
  });
  for (let index = 0; index < startMessageIndex; index += 1) {
    const message = getSessionMessageAt(session, index);
    if (!message) continue;
    const occurrence = occurrences.get(transcriptRowId(message));
    if (occurrence !== undefined) occurrences.set(transcriptRowId(message), occurrence + 1);
  }
  forEachSessionMessageFrom(session, startMessageIndex, (message) => {
    const occurrence = occurrences.get(transcriptRowId(message)) ?? 0;
    occurrences.set(transcriptRowId(message), occurrence + 1);
    updateAggregateMetadataForMessage({ message, metadata });
    appendMessageRows(tailRows, sessionKey, message, occurrence, showThinkingMessages);
  });

  if (isAppendMode && tailRows.length === 0) {
    if (
      metadata.activeStreamingAssistantMessageId ===
      previousTranscriptModel.activeStreamingAssistantMessageId
    ) {
      return previousTranscriptModel;
    }
    return {
      ...previousTranscriptModel,
      ...metadata,
    };
  }

  const visibleRows = placeInitialSystemPrompt([...prefixRows, ...tailRows]);
  return {
    rows: visibleRows,
    turnAnchors: buildAgentChatTurnAnchors(visibleRows),
    userMessageAnchors: buildAgentChatUserMessageAnchors(
      visibleRows,
      previousTranscriptModel.userMessageAnchors,
    ),
    ...metadata,
  };
}

export function buildAgentChatTurnAnchors(rows: AgentChatTranscriptRow[]): AgentChatTurnAnchor[] {
  if (rows.length === 0) {
    return [];
  }

  const turnStartIndices: number[] = [0];

  for (let rowIndex = 1; rowIndex < rows.length; rowIndex += 1) {
    const row = rows[rowIndex];
    const startsTurn =
      row?.kind === "fork_boundary" || (row?.kind === "message" && row.message.role === "user");
    if (!startsTurn) {
      continue;
    }

    turnStartIndices.push(rowIndex);
  }

  return turnStartIndices.map((start, index) => ({
    key: rows[start]?.key ?? `turn-${index}`,
    startRow: start,
    endRowExclusive: turnStartIndices[index + 1] ?? rows.length,
  }));
}

const isSameTranscriptRow = (
  previous: AgentChatTranscriptRow,
  next: AgentChatTranscriptRow,
): boolean => {
  switch (next.kind) {
    case "message":
      return previous.kind === "message" && previous.message === next.message;
    case "turn_duration":
      return previous.kind === "turn_duration" && previous.durationMs === next.durationMs;
    case "fork_boundary":
      return (
        previous.kind === "fork_boundary" &&
        previous.label === next.label &&
        previous.parentExternalSessionId === next.parentExternalSessionId
      );
    case "compaction":
      return (
        previous.kind === "compaction" &&
        previous.status === next.status &&
        previous.label === next.label &&
        previous.context === next.context
      );
  }
};

/**
 * Gives each row of a full build the object of the previous row with the same key and content.
 * A full build makes new row objects, so without this every memoized row would render again
 * after a change of one message. Returns the previous row list when no row changed.
 */
export function reuseUnchangedTranscriptRows(
  previous: AgentChatTranscriptModel | null,
  next: AgentChatTranscriptModel,
): AgentChatTranscriptModel {
  if (!previous || previous.rows.length === 0) return next;
  const previousByKey = new Map(previous.rows.map((row) => [row.key, row]));
  let changed = previous.rows.length !== next.rows.length;
  const rows = next.rows.map((row, index) => {
    const previousRow = previousByKey.get(row.key);
    const kept = previousRow && isSameTranscriptRow(previousRow, row) ? previousRow : row;
    if (kept !== previous.rows[index]) changed = true;
    return kept;
  });
  if (!changed) {
    return {
      ...next,
      rows: previous.rows,
      turnAnchors: previous.turnAnchors,
      userMessageAnchors: previous.userMessageAnchors,
    };
  }
  return {
    ...next,
    rows,
    turnAnchors: buildAgentChatTurnAnchors(rows),
    userMessageAnchors: buildAgentChatUserMessageAnchors(rows, previous.userMessageAnchors),
  };
}

/**
 * Lists the user message rows. A streaming update usually keeps every user message, so this
 * returns the previous list when nothing changed, and the readers of the list do not render again.
 */
function buildAgentChatUserMessageAnchors(
  rows: AgentChatTranscriptRow[],
  previous: AgentChatUserMessageAnchor[] = [],
): AgentChatUserMessageAnchor[] {
  const anchors: AgentChatUserMessageAnchor[] = [];
  for (let rowIndex = 0; rowIndex < rows.length; rowIndex += 1) {
    const row = rows[rowIndex];
    if (row?.kind === "message" && row.message.role === "user") {
      anchors.push({ rowKey: row.key, rowIndex, message: row.message });
    }
  }

  const isUnchanged =
    anchors.length === previous.length &&
    anchors.every((anchor, index) => {
      const previousAnchor = previous[index];
      return (
        previousAnchor?.rowKey === anchor.rowKey &&
        previousAnchor.rowIndex === anchor.rowIndex &&
        previousAnchor.message === anchor.message
      );
    });
  return isUnchanged ? previous : anchors;
}
