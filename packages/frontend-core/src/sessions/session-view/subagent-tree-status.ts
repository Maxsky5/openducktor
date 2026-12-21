import type { AgentChatRef, HandoffLink } from "@openducktor/contracts";
import type { AgentSessionTranscriptTarget } from "../transcript/agent-session-transcript-target";
import type { SubagentReadState } from "./subagent-reads";
import type { SubagentTreeCounts, SubagentTreeLevel, SubagentTreeRow } from "./subagent-tree";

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
  /** The history load of the session in the store. */
  status: SubagentRootStatus;
};

export type SubagentTree = {
  status: SubagentRootStatus;
  /** Set when the host cannot read the subagents of subagents. */
  notice: string | null;
  /** Flat, in display order. */
  rows: readonly SubagentTreeRow[];
  counts: SubagentTreeCounts;
};

const NO_ROWS: readonly SubagentTreeRow[] = [];

export const LOADING_SUBAGENT_TREE: SubagentTree = {
  status: { kind: "loading" },
  notice: null,
  rows: NO_ROWS,
  counts: {
    running: 0,
    waiting_for_input: 0,
    done: 0,
    failed: 0,
    cancelled: 0,
    unknown: 0,
    total: 0,
  },
};

/** The read of the root session, or of one of its earlier handoff sessions. */
export type SubagentRootRead = {
  session: AgentSessionTranscriptTarget;
  state: SubagentReadState | undefined;
};

const emptyTreeStatus = (
  root: SubagentTreeRoot,
  rootReads: readonly SubagentRootRead[],
  readAgain: (sessions: readonly AgentSessionTranscriptTarget[]) => void,
): SubagentRootStatus => {
  if (root.status.kind === "failed") return root.status;
  const failed = rootReads.filter((read) => read.state?.status === "error");
  if (failed.length > 0) {
    return {
      kind: "failed",
      reason: failed[0]!.state?.error?.message ?? "Could not load the subagents.",
      retry: () => readAgain(failed.map((read) => read.session)),
    };
  }
  const waits = rootReads.some((read) => read.state?.data === undefined);
  return { kind: root.status.kind === "loading" || waits ? "loading" : "ready" };
};

/**
 * The tree as the views show it. Without known rows, the tree fails when the root history or a read
 * of the root or of its earlier handoff sessions failed. It loads while one of them has no answer
 * yet.
 */
export const toSubagentTree = (
  level: SubagentTreeLevel,
  root: SubagentTreeRoot,
  rootReads: readonly SubagentRootRead[],
  notice: string | null,
  readAgain: (sessions: readonly AgentSessionTranscriptTarget[]) => void,
): SubagentTree => {
  const { counts } = level;
  return counts.total > 0
    ? { status: { kind: "ready" }, notice, rows: level.rows, counts }
    : { status: emptyTreeStatus(root, rootReads, readAgain), notice, rows: NO_ROWS, counts };
};
