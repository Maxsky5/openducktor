import type { AgentSessionHistoryMessage } from "@openducktor/core";
import type { CodexThreadHistoryReadResponse } from "./types";

const CODEX_FORK_BOUNDARY_TITLE = "Session forked here";

export type CodexForkBoundary = {
  childThreadId: string;
  parentThreadId: string;
  beforeTurnIndex: number;
  timestamp: string;
};

export const codexForkHistoryIsChildOwned = ({ thread }: CodexThreadHistoryReadResponse): boolean =>
  thread.turns.every((turn) => turn.startedAt !== null && turn.startedAt > thread.createdAt);

export const resolveCodexForkBoundary = (
  { thread }: CodexThreadHistoryReadResponse,
  parentTurnIds: ReadonlySet<string>,
): CodexForkBoundary | null => {
  const childThreadId = thread.id;
  const parentThreadId = thread.forkedFromId;
  if (!parentThreadId) {
    return null;
  }
  const declaredParentThreadId = thread.parentThreadId;
  if (declaredParentThreadId && declaredParentThreadId !== parentThreadId) {
    throw new Error(
      `Codex child thread '${childThreadId}' was forked from '${parentThreadId}' but declares parent '${declaredParentThreadId}'.`,
    );
  }
  const turns = thread.turns;
  const turnIds = turns.map((turn) => turn.id);
  const firstChildOwnedTurnIndex = turnIds.findIndex((turnId) => !parentTurnIds.has(turnId));
  const beforeTurnIndex = firstChildOwnedTurnIndex >= 0 ? firstChildOwnedTurnIndex : turnIds.length;
  for (let index = beforeTurnIndex; index < turnIds.length; index += 1) {
    const turnId = turnIds[index];
    if (turnId && parentTurnIds.has(turnId)) {
      throw new Error(
        `Codex child thread '${childThreadId}' has non-contiguous inherited turns around '${turnId}'.`,
      );
    }
  }
  const firstChildOwnedTurn = turns[beforeTurnIndex];
  return {
    childThreadId,
    parentThreadId,
    beforeTurnIndex,
    timestamp: new Date((firstChildOwnedTurn?.startedAt ?? thread.createdAt) * 1000).toISOString(),
  };
};

export const codexForkBoundaryHistoryMessage = (
  boundary: CodexForkBoundary,
): AgentSessionHistoryMessage => ({
  messageId: `codex-fork-boundary:${boundary.childThreadId}`,
  role: "system",
  timestamp: boundary.timestamp,
  text: CODEX_FORK_BOUNDARY_TITLE,
  notice: {
    tone: "info",
    reason: "session_forked",
    title: CODEX_FORK_BOUNDARY_TITLE,
    parentExternalSessionId: boundary.parentThreadId,
  },
  parts: [],
});
