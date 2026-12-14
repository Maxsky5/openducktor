import type { AgentChatThreadModel } from "./agent-chat.types";
import { isAssistantMessageStreaming } from "@openducktor/frontend-core/sessions/transcript/agent-chat-streaming";
import type { AgentChatTranscriptRow } from "@openducktor/frontend-core/sessions/transcript/agent-chat-transcript-model";
import type { AgentChatTurnItem } from "./agent-chat-tool-run-layout";
import { arraysEqual } from "@/lib/arrays-equal";
import type { AgentSessionTranscriptTarget } from "@openducktor/frontend-core/sessions/transcript/agent-session-transcript-target";
import { getSubagentMessageSessionKey } from "@openducktor/frontend-core/sessions/transcript/subagent-session-key";
import type { AgentChatRenderedTurn } from "./use-agent-chat-rendered-transcript";

export type AgentChatTurnRowProps = {
  row: AgentChatTranscriptRow;
  modelCatalog?: AgentChatThreadModel["modelCatalog"];
  isStreamingAssistantMessage: boolean;
  sessionIdentity: AgentSessionTranscriptTarget | null;
  runtimePresentation: AgentChatThreadModel["runtimePresentation"];
  subagentPendingApprovalCount: number;
  subagentPendingQuestionCount: number;
};

export type AgentChatTurnGroupProps = {
  turn: AgentChatRenderedTurn;
  modelCatalog?: AgentChatThreadModel["modelCatalog"];
  transcriptTarget: AgentSessionTranscriptTarget | null;
  runtimePresentation: AgentChatThreadModel["runtimePresentation"];
  subagentPendingApprovalCountBySessionKey: AgentChatThreadModel["subagentPendingApprovalCountBySessionKey"];
  subagentPendingQuestionCountBySessionKey: AgentChatThreadModel["subagentPendingQuestionCountBySessionKey"];
};

const areAgentSessionTranscriptTargetsEqual = (
  left: AgentSessionTranscriptTarget | null,
  right: AgentSessionTranscriptTarget | null,
): boolean => {
  if (left === right) {
    return true;
  }
  if (!left || !right) {
    return false;
  }

  const leftScope = left.sessionScope ?? null;
  const rightScope = right.sessionScope ?? null;
  let scopesEqual = leftScope === rightScope;
  if (leftScope !== null && rightScope !== null && leftScope.kind === rightScope.kind) {
    scopesEqual =
      leftScope.kind === "repository" ||
      (rightScope.kind === "workflow" &&
        leftScope.taskId === rightScope.taskId &&
        leftScope.role === rightScope.role);
  }

  return (
    left.externalSessionId === right.externalSessionId &&
    left.runnerId === right.runnerId &&
    left.runtimeKind === right.runtimeKind &&
    left.workingDirectory === right.workingDirectory &&
    scopesEqual
  );
};

export const isAgentChatTurnRowStreamingAssistant = (
  row: AgentChatTranscriptRow,
  activeStreamingAssistantMessageId: string | null,
): boolean =>
  row.kind === "message" &&
  row.message.id === activeStreamingAssistantMessageId &&
  isAssistantMessageStreaming(row.message);

const areChatRowsEquivalent = (
  left: AgentChatTranscriptRow,
  right: AgentChatTranscriptRow,
): boolean => {
  if (left === right) {
    return true;
  }
  if (left.kind !== right.kind || left.key !== right.key) {
    return false;
  }
  if (left.kind === "turn_duration" && right.kind === "turn_duration") {
    return left.durationMs === right.durationMs;
  }
  if (left.kind === "fork_boundary" && right.kind === "fork_boundary") {
    return (
      left.label === right.label && left.parentExternalSessionId === right.parentExternalSessionId
    );
  }
  if (left.kind === "compaction" && right.kind === "compaction") {
    return (
      left.status === right.status && left.label === right.label && left.context === right.context
    );
  }
  return left.kind === "message" && right.kind === "message" && left.message === right.message;
};

export const readSubagentPendingApprovalCount = (
  row: AgentChatTranscriptRow,
  countsBySessionKey: AgentChatThreadModel["subagentPendingApprovalCountBySessionKey"],
  sessionIdentity: AgentSessionTranscriptTarget | null,
): number => {
  if (row.kind !== "message") {
    return 0;
  }

  const sessionKey = getSubagentMessageSessionKey({
    message: row.message,
    parentSession: sessionIdentity,
  });
  return sessionKey ? (countsBySessionKey?.[sessionKey] ?? 0) : 0;
};

export const readSubagentPendingQuestionCount = (
  row: AgentChatTranscriptRow,
  countsBySessionKey: AgentChatThreadModel["subagentPendingQuestionCountBySessionKey"],
  sessionIdentity: AgentSessionTranscriptTarget | null,
): number => {
  if (row.kind !== "message") {
    return 0;
  }

  const sessionKey = getSubagentMessageSessionKey({
    message: row.message,
    parentSession: sessionIdentity,
  });
  return sessionKey ? (countsBySessionKey?.[sessionKey] ?? 0) : 0;
};

const areTurnRowsEquivalent = (
  previousRows: readonly AgentChatTranscriptRow[],
  nextRows: readonly AgentChatTranscriptRow[],
): boolean => {
  if (previousRows.length !== nextRows.length) {
    return false;
  }

  for (let index = 0; index < previousRows.length; index += 1) {
    const row = previousRows[index];
    const nextRow = nextRows[index];
    if (!row || !nextRow || !areChatRowsEquivalent(row, nextRow)) {
      return false;
    }
  }

  return true;
};

const areTurnSubagentPendingCountsEquivalent = ({
  rows,
  previousApprovalCounts,
  nextApprovalCounts,
  previousQuestionCounts,
  nextQuestionCounts,
  sessionIdentity,
}: {
  rows: AgentChatTranscriptRow[];
  previousApprovalCounts: AgentChatThreadModel["subagentPendingApprovalCountBySessionKey"];
  nextApprovalCounts: AgentChatThreadModel["subagentPendingApprovalCountBySessionKey"];
  previousQuestionCounts: AgentChatThreadModel["subagentPendingQuestionCountBySessionKey"];
  nextQuestionCounts: AgentChatThreadModel["subagentPendingQuestionCountBySessionKey"];
  sessionIdentity: AgentSessionTranscriptTarget | null;
}): boolean => {
  if (
    previousApprovalCounts === nextApprovalCounts &&
    previousQuestionCounts === nextQuestionCounts
  ) {
    return true;
  }

  for (const row of rows) {
    if (
      readSubagentPendingApprovalCount(row, previousApprovalCounts, sessionIdentity) ===
        readSubagentPendingApprovalCount(row, nextApprovalCounts, sessionIdentity) &&
      readSubagentPendingQuestionCount(row, previousQuestionCounts, sessionIdentity) ===
        readSubagentPendingQuestionCount(row, nextQuestionCounts, sessionIdentity)
    ) {
      continue;
    }

    return false;
  }

  return true;
};

// The rows of the items compare with the rows of the turn. A tool run keeps its item while its
// calls and its folds do not change, so a run compares at once.
const areTurnItemsEquivalent = (
  previousItems: readonly AgentChatTurnItem[],
  nextItems: readonly AgentChatTurnItem[],
): boolean =>
  arraysEqual(previousItems, nextItems, (item, nextItem) =>
    item.kind === "row" || nextItem.kind === "row"
      ? item.kind === nextItem.kind
      : item === nextItem,
  );

export const areAgentChatTurnRowPropsEqual = (
  previousProps: AgentChatTurnRowProps,
  nextProps: AgentChatTurnRowProps,
): boolean => {
  return (
    areAgentSessionTranscriptTargetsEqual(
      previousProps.sessionIdentity,
      nextProps.sessionIdentity,
    ) &&
    previousProps.subagentPendingApprovalCount === nextProps.subagentPendingApprovalCount &&
    previousProps.subagentPendingQuestionCount === nextProps.subagentPendingQuestionCount &&
    previousProps.runtimePresentation === nextProps.runtimePresentation &&
    previousProps.isStreamingAssistantMessage === nextProps.isStreamingAssistantMessage &&
    previousProps.modelCatalog === nextProps.modelCatalog &&
    areChatRowsEquivalent(previousProps.row, nextProps.row)
  );
};

export const areAgentChatTurnGroupPropsEqual = (
  previousProps: AgentChatTurnGroupProps,
  nextProps: AgentChatTurnGroupProps,
): boolean => {
  const sharedContextEqual =
    previousProps.modelCatalog === nextProps.modelCatalog &&
    areAgentSessionTranscriptTargetsEqual(
      previousProps.transcriptTarget,
      nextProps.transcriptTarget,
    ) &&
    previousProps.runtimePresentation === nextProps.runtimePresentation;
  if (!sharedContextEqual) {
    return false;
  }

  const sameTurn =
    previousProps.turn === nextProps.turn ||
    (previousProps.turn.key === nextProps.turn.key &&
      previousProps.turn.activeStreamingAssistantMessageId ===
        nextProps.turn.activeStreamingAssistantMessageId &&
      areTurnRowsEquivalent(previousProps.turn.rows, nextProps.turn.rows) &&
      areTurnItemsEquivalent(previousProps.turn.items, nextProps.turn.items));
  if (!sameTurn) {
    return false;
  }

  // Pending input maps can be rebuilt as active sessions stream. Compare the counts that affect
  // this turn instead of invalidating every visible subagent row on map identity alone.
  return areTurnSubagentPendingCountsEquivalent({
    rows: nextProps.turn.rows,
    previousApprovalCounts: previousProps.subagentPendingApprovalCountBySessionKey,
    nextApprovalCounts: nextProps.subagentPendingApprovalCountBySessionKey,
    previousQuestionCounts: previousProps.subagentPendingQuestionCountBySessionKey,
    nextQuestionCounts: nextProps.subagentPendingQuestionCountBySessionKey,
    sessionIdentity: nextProps.transcriptTarget,
  });
};
