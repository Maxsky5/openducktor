import type { AgentChatRef, HandoffLink } from "@openducktor/contracts";
import type { AgentSessionState } from "../../types/agent-orchestrator";
import type { AgentSessionTranscriptTarget } from "../transcript/agent-session-transcript-target";
import {
  emptySubagentCounts,
  type SubagentTreeCounts,
  type SubagentTreeLevel,
  type SubagentTreeRow,
} from "./subagent-tree";

export type SubagentRootStatus =
  | { kind: "loading" }
  | { kind: "failed"; reason: string; retry: () => void }
  | { kind: "ready" };

export type SubagentTreeRoot = {
  workspaceId: string;
  parent: AgentSessionTranscriptTarget;
  /** The chat of the session. The tree adds the OpenDucktor subagents of this chat. */
  chat: AgentChatRef | null;
  /** The runtime handoffs of the chat. The tree reads the earlier sessions too. */
  links: readonly HandoffLink[] | undefined;
};

export type SubagentTree = {
  status: SubagentRootStatus;
  /** True while the root session loads. A saved subagent can then show before its result is known. */
  isRootLoading: boolean;
  /** Set when the host cannot read the subagents of subagents. */
  notice: string | null;
  /** Flat, in display order. */
  rows: readonly SubagentTreeRow[];
  counts: SubagentTreeCounts;
};

const NO_ROWS: readonly SubagentTreeRow[] = [];

export const LOADING_SUBAGENT_TREE: SubagentTree = {
  status: { kind: "loading" },
  isRootLoading: true,
  notice: null,
  rows: NO_ROWS,
  counts: emptySubagentCounts(),
};

/** What the status of a tree without rows needs to know about its root. */
export type SubagentRootLoad = {
  /** The history load of the root session in the store. */
  history: AgentSessionState["historyLoadState"] | undefined;
  historyFailure: string | undefined;
  /** True while a read of the root, or of its earlier handoff sessions, has no answer yet. */
  waits: boolean;
};

export type SubagentTreeFailure = Extract<SubagentTreeRow, { kind: "children_failed" }>;

/** How the load of the root ended, or that it still runs. Only a tree without subagents shows it. */
const rootStatus = (
  rows: readonly SubagentTreeRow[],
  { history, historyFailure, waits }: SubagentRootLoad,
  loadHistory: () => void,
): SubagentRootStatus => {
  if (history === "failed") {
    return {
      kind: "failed",
      reason: historyFailure ?? "Could not load the session history.",
      retry: loadHistory,
    };
  }
  // Without subagents, these are the failed reads of the root and of the saved subagents.
  const failed = rows.filter((row) => row.kind === "children_failed");
  if (failed[0]) {
    return {
      kind: "failed",
      reason: failed[0].reason,
      retry: () => {
        for (const row of failed) row.retry();
      },
    };
  }
  return { kind: history === "loading" || waits ? "loading" : "ready" };
};

/**
 * The tree as the views show it. A failed read of the saved subagents of the workspace shows above
 * the rows. Without known rows, the tree fails when that read, the root history, or a read of the
 * root or of its earlier handoff sessions failed. It loads while one of them has no answer yet.
 */
export const toSubagentTree = (
  level: SubagentTreeLevel,
  load: SubagentRootLoad,
  notice: string | null,
  inventoryFailure: SubagentTreeFailure | null,
  loadHistory: () => void,
): SubagentTree => {
  const { counts } = level;
  const rows = inventoryFailure ? [inventoryFailure, ...level.rows] : level.rows;
  const status = rootStatus(rows, load, loadHistory);
  const base = { notice, counts, isRootLoading: status.kind === "loading" };
  return counts.total > 0
    ? { ...base, status: { kind: "ready" }, rows }
    : { ...base, status, rows: NO_ROWS };
};
