import type { AgentChatRef, LiveSubagentRun, SubagentLink } from "@openducktor/contracts";
import { agentSessionScopesEqual } from "@openducktor/core";
import { agentSessionIdentityKey } from "../../lib/agent-session-identity";
import type { SubagentMeta } from "../messages/agent-chat-message-card-model.types";
import type { AgentSessionTranscriptTarget } from "../transcript/agent-session-transcript-target";
import { toSubagentTranscriptTarget } from "../transcript/subagent-session-key";
import type { AgentChatMessage } from "../../types/agent-orchestrator";
import { sameItems } from "../../lib/same-items";
import { listSessionSubagents, type SessionSubagent } from "./subagent-activity";
import {
  compareNewestStart,
  isActiveSubagentRowState,
  SUBAGENT_ROW_STATES,
  subagentPendingCount,
  subagentRowState,
  type SubagentRowState,
} from "./subagent-list";

/** A subagent of the tree. */
export type SubagentTreeItem = {
  kind: "subagent";
  key: string;
  depth: number;
  meta: SubagentMeta;
  /** The session that lists this subagent. */
  parent: AgentSessionTranscriptTarget;
  state: SubagentRowState;
  pendingCount: number;
  /** The session of the subagent, or null when it has none yet. */
  target: AgentSessionTranscriptTarget | null;
};

export type SubagentTreeRow =
  | SubagentTreeItem
  | { kind: "children_failed"; key: string; depth: number; reason: string; retry: () => void };

export type SubagentTreeCounts = Record<SubagentRowState, number> & { total: number };

/** The subagent read of one session. */
export type SubagentSessionRead = {
  messages: readonly AgentChatMessage[] | undefined;
  error: Error | null;
};

/** The OpenDucktor subagent runs and links that the host knows for one chat. */
export type ManagedSubagentSource = {
  runs: readonly LiveSubagentRun["run"][];
  links: readonly SubagentLink[];
};

/**
 * The data of a tree. Each source returns the same object while its data stays the same, so the
 * build reuses each level and row whose data did not change.
 */
export type SubagentTreeSources = {
  root: AgentSessionTranscriptTarget;
  rootChat: AgentChatRef | null;
  /** The earlier handoff sessions of the root, oldest first. */
  rootSegments: readonly AgentSessionTranscriptTarget[];
  /** False when the host cannot read the subagents of a session. The tree shows live rows only. */
  readsEnabled: boolean;
  read: (session: AgentSessionTranscriptTarget) => SubagentSessionRead;
  /** The subagent messages of the session in the live store, or null. */
  live: (session: AgentSessionTranscriptTarget) => readonly AgentChatMessage[] | null;
  pendingCount: (target: AgentSessionTranscriptTarget) => number;
  /** The OpenDucktor subagents of a chat, or null when the host knows none. */
  managed: (chat: AgentChatRef) => ManagedSubagentSource | null;
  /** Adds the OpenDucktor subagents of a chat to its messages. */
  projectManaged: (
    messages: readonly AgentChatMessage[],
    managed: ManagedSubagentSource,
    parent: AgentSessionTranscriptTarget,
  ) => readonly AgentChatMessage[];
  /** The earlier handoff sessions of an OpenDucktor subagent, oldest first. */
  handoffSessions: (meta: SubagentMeta) => readonly AgentSessionTranscriptTarget[];
  retry: (session: AgentSessionTranscriptTarget) => () => void;
};

type ReadNode = { session: AgentSessionTranscriptTarget; depth: number };

/** The rows of one session and of all its descendants. */
export type SubagentTreeLevel = {
  rows: readonly SubagentTreeRow[];
  active: boolean;
  counts: SubagentTreeCounts;
  /** The sessions that this level and its descendants read. */
  reads: readonly ReadNode[];
};

type Branch = SubagentTreeLevel & { start: number | undefined };

/** The read of one session of a level. */
type LevelRead = SubagentSessionRead & { session: AgentSessionTranscriptTarget };

type LevelMemo = {
  depth: number;
  reads: readonly LevelRead[];
  live: readonly AgentChatMessage[] | null;
  managed: ManagedSubagentSource | null;
  listed: readonly SessionSubagent[];
  branches: readonly Branch[];
  result: SubagentTreeLevel;
};

type BranchMemo = {
  meta: SubagentMeta;
  parent: AgentSessionTranscriptTarget;
  depth: number;
  target: AgentSessionTranscriptTarget | null;
  pendingCount: number;
  child: SubagentTreeLevel | null;
  result: Branch;
};

/** Keeps the levels and rows of the last build, so the next build reuses what did not change. */
type SubagentTreeMemo = {
  levels: Map<string, LevelMemo>;
  branches: Map<string, BranchMemo>;
};

export const createSubagentTreeMemo = (): SubagentTreeMemo => ({
  levels: new Map(),
  branches: new Map(),
});

export const emptySubagentCounts = (): SubagentTreeCounts => ({
  running: 0,
  waiting_for_input: 0,
  done: 0,
  failed: 0,
  cancelled: 0,
  unknown: 0,
  total: 0,
});

const COUNT_KEYS = [...SUBAGENT_ROW_STATES, "total"] as const;

const addCounts = (total: SubagentTreeCounts, counts: SubagentTreeCounts) => {
  for (const key of COUNT_KEYS) total[key] += counts[key];
};

const segmentMessages = new WeakMap<readonly AgentChatMessage[], readonly AgentChatMessage[]>();

/**
 * The messages of an earlier handoff segment, each with its session, so its target resolves. The
 * read of a segment keeps its converted messages, so its rows stay the same.
 */
const fromSegment = (
  messages: readonly AgentChatMessage[],
  segment: AgentSessionTranscriptTarget,
): readonly AgentChatMessage[] => {
  let converted = segmentMessages.get(messages);
  if (!converted) {
    const sourceSession = { ...segment, sessionScope: segment.sessionScope ?? null };
    converted = messages.map((message): AgentChatMessage =>
      message.meta?.kind === "subagent" && !message.meta.sourceSession
        ? { ...message, meta: { ...message.meta, sourceSession } }
        : message,
    );
    segmentMessages.set(messages, converted);
  }
  return converted;
};

/** True when both levels read the same sessions with the same failures, so they add the same rows. */
const sameReadRows = (left: readonly LevelRead[], right: readonly LevelRead[]): boolean =>
  left.length === right.length &&
  left.every(
    (read, index) => read.session === right[index]!.session && read.error === right[index]!.error,
  );

const sameReadMessages = (left: readonly LevelRead[], right: readonly LevelRead[]): boolean =>
  left.every((read, index) => read.messages === right[index]!.messages);

const sessionKeys = new WeakMap<AgentSessionTranscriptTarget, string>();

/** The identity key of a session. Each session object keeps its key, as the build reads it often. */
const sessionKey = (session: AgentSessionTranscriptTarget): string => {
  let key = sessionKeys.get(session);
  if (key === undefined) {
    key = agentSessionIdentityKey(session);
    sessionKeys.set(session, key);
  }
  return key;
};

/**
 * Keeps the last object of the same session. A status change of a subagent then leaves the levels
 * below it as they are.
 */
const stableTarget = (
  previous: AgentSessionTranscriptTarget | null | undefined,
  next: AgentSessionTranscriptTarget | null,
): AgentSessionTranscriptTarget | null => {
  if (!previous || !next) return next;
  const sameScope =
    previous.sessionScope && next.sessionScope
      ? agentSessionScopesEqual(previous.sessionScope, next.sessionScope)
      : !previous.sessionScope && !next.sessionScope;
  return sameScope &&
    previous.runtimeProfileId === next.runtimeProfileId &&
    previous.subagentId === next.subagentId &&
    sessionKey(previous) === sessionKey(next)
    ? previous
    : next;
};

const rowKeyOf = (parent: AgentSessionTranscriptTarget, meta: SubagentMeta): string => {
  const subagentKey = meta.managed
    ? `managed:${meta.managed.subagentId}`
    : meta.correlationKey || meta.partId;
  return `${sessionKey(parent)}:${subagentKey}`;
};

/**
 * The subagent messages of a level. Live messages come last, so they replace the read state of the
 * same subagent.
 */
const levelMessages = (
  session: AgentSessionTranscriptTarget,
  reads: readonly LevelRead[],
  live: readonly AgentChatMessage[] | null,
): AgentChatMessage[] => {
  const messages: AgentChatMessage[] = [];
  for (const read of reads) {
    if (!read.messages) continue;
    const isEarlier = read.session !== session;
    messages.push(...(isEarlier ? fromSegment(read.messages, read.session) : read.messages));
  }
  if (live) messages.push(...live);
  return messages;
};

/** A branch with a running or waiting subagent comes first, then the newest start. */
const compareBranches = (left: Branch, right: Branch): number =>
  Number(right.active) - Number(left.active) || compareNewestStart(left.start, right.start);

/** Joins the branches of a level in display order, below the rows of its failed reads. */
const joinLevel = (
  branches: readonly Branch[],
  reads: readonly LevelRead[],
  depth: number,
  retry: SubagentTreeSources["retry"],
): SubagentTreeLevel => {
  const rows: SubagentTreeRow[] = [];
  const readNodes: ReadNode[] = [];
  for (const { session, error } of reads) {
    readNodes.push({ session, depth });
    if (!error) continue;
    rows.push({
      kind: "children_failed",
      key: `${sessionKey(session)}:failed`,
      depth,
      reason: error.message,
      retry: retry(session),
    });
  }
  const counts = emptySubagentCounts();
  for (const branch of branches.toSorted(compareBranches)) {
    rows.push(...branch.rows);
    readNodes.push(...branch.reads);
    addCounts(counts, branch.counts);
  }
  return { rows, active: branches.some((branch) => branch.active), counts, reads: readNodes };
};

/**
 * Builds the levels of a subagent tree. A level or row whose data did not change keeps its object
 * from the last build.
 */
export function buildSubagentTree(
  sources: SubagentTreeSources,
  memo: SubagentTreeMemo = createSubagentTreeMemo(),
): SubagentTreeLevel {
  const visited = new Set<string>();
  const usedBranches = new Set<string>();

  const branch = (meta: SubagentMeta, parent: AgentSessionTranscriptTarget, depth: number) => {
    const key = rowKeyOf(parent, meta);
    usedBranches.add(key);
    const previous = memo.branches.get(key);
    const target =
      previous && previous.meta === meta && previous.parent === parent
        ? previous.target
        : stableTarget(
            previous?.target,
            toSubagentTranscriptTarget({ ...meta, parentSession: parent }),
          );
    const pendingCount = subagentPendingCount(meta, target ? sources.pendingCount(target) : 0);
    const child = target
      ? level(
          target,
          meta.managed?.child ?? null,
          meta.managed ? sources.handoffSessions(meta) : [],
          depth + 1,
        )
      : null;
    if (
      previous &&
      previous.meta === meta &&
      previous.parent === parent &&
      previous.depth === depth &&
      previous.pendingCount === pendingCount &&
      previous.child === child
    ) {
      return previous.result;
    }
    const state = subagentRowState(meta, pendingCount);
    const counts = emptySubagentCounts();
    counts[state] = 1;
    counts.total = 1;
    if (child) addCounts(counts, child.counts);
    const row: SubagentTreeRow = {
      kind: "subagent",
      key,
      depth,
      meta,
      parent,
      state,
      pendingCount,
      target,
    };
    const result: Branch = {
      rows: child ? [row, ...child.rows] : [row],
      active: isActiveSubagentRowState(state) || (child?.active ?? false),
      counts,
      reads: child?.reads ?? [],
      start: meta.startedAtMs,
    };
    memo.branches.set(key, { meta, parent, depth, target, pendingCount, child, result });
    return result;
  };

  /** The subagents of a session, from its reads, its live state, and its OpenDucktor runs. */
  const level = (
    session: AgentSessionTranscriptTarget,
    chat: AgentChatRef | null,
    segments: readonly AgentSessionTranscriptTarget[],
    depth: number,
  ): SubagentTreeLevel | null => {
    const key = sessionKey(session);
    if (visited.has(key)) return null;
    visited.add(key);
    const sessions = sources.readsEnabled ? [...segments, session] : [];
    const reads = sessions.map((source): LevelRead => {
      const { messages, error } = sources.read(source);
      return { session: source, messages, error };
    });
    const live = sources.live(session);
    const managed = chat ? sources.managed(chat) : null;
    const previous = memo.levels.get(key);
    const samePlace =
      previous !== undefined && previous.depth === depth && sameReadRows(previous.reads, reads);
    const sameInputs =
      samePlace &&
      previous.live === live &&
      previous.managed === managed &&
      sameReadMessages(previous.reads, reads);
    let listed: readonly SessionSubagent[];
    if (sameInputs) {
      listed = previous.listed;
    } else {
      const messages = levelMessages(session, reads, live);
      listed = listSessionSubagents(
        managed ? sources.projectManaged(messages, managed, session) : messages,
      );
    }
    const branches = listed.map((item) => branch(item.meta, session, depth));
    // New data with the same rows, such as a first read without subagents, keeps the level.
    const sameRows = samePlace && sameItems(previous.branches, branches);
    const result = sameRows ? previous.result : joinLevel(branches, reads, depth, sources.retry);
    if (!sameInputs || !sameRows) {
      memo.levels.set(key, { depth, reads, live, managed, listed, branches, result });
    }
    return result;
  };

  const root = level(sources.root, sources.rootChat, sources.rootSegments, 0)!;
  for (const key of memo.levels.keys()) if (!visited.has(key)) memo.levels.delete(key);
  for (const key of memo.branches.keys()) if (!usedBranches.has(key)) memo.branches.delete(key);
  return root;
}

/** The sessions to read, in breadth-first order, so upper levels show first. */
export const subagentTreeReadOrder = (level: SubagentTreeLevel): AgentSessionTranscriptTarget[] =>
  level.reads.toSorted((left, right) => left.depth - right.depth).map(({ session }) => session);
