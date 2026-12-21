import type { AgentChatRef } from "@openducktor/contracts";
import { agentSessionIdentityKey } from "../../lib/agent-session-identity";
import type { SubagentMeta } from "../messages/agent-chat-message-card-model.types";
import type { AgentSessionTranscriptTarget } from "../transcript/agent-session-transcript-target";
import { toSubagentTranscriptTarget } from "../transcript/subagent-session-key";
import type { AgentChatMessage } from "../../types/agent-orchestrator";
import { listSessionSubagents } from "./subagent-activity";
import {
  compareNewestStart,
  isActiveSubagentRowState,
  subagentRowState,
  type SubagentRowState,
} from "./subagent-list";

export type SubagentTreeRow =
  | {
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
    }
  | { kind: "children_failed"; key: string; depth: number; reason: string; retry: () => void };

export type SubagentTreeCounts = Record<SubagentRowState, number> & { total: number };

/** The subagent read of one session. */
export type SubagentSessionRead = {
  messages: readonly AgentChatMessage[] | undefined;
  error: Error | null;
};

/** A session whose subagents the tree reads, in breadth-first order. */
export type SubagentTreeReadNode = { key: string; session: AgentSessionTranscriptTarget };

export type SubagentTreeSources = {
  rootParent: AgentSessionTranscriptTarget;
  /** The transcript of the root session, with its earlier handoff segments. */
  rootMessages: readonly AgentChatMessage[] | undefined;
  /** False when the host cannot read the subagents of a session. The tree shows the root rows. */
  readsEnabled: boolean;
  read: (session: AgentSessionTranscriptTarget) => SubagentSessionRead;
  /** The subagent messages of the session in the live store, or null. */
  live: (session: AgentSessionTranscriptTarget) => readonly AgentChatMessage[] | null;
  pendingCount: (target: AgentSessionTranscriptTarget) => number;
  /** Adds the OpenDucktor subagents that the host knows for a chat. */
  projectManaged: (
    messages: readonly AgentChatMessage[],
    chat: AgentChatRef,
    parent: AgentSessionTranscriptTarget,
  ) => readonly AgentChatMessage[];
  /** The earlier handoff sessions of an OpenDucktor subagent, oldest first. */
  handoffSessions: (meta: SubagentMeta) => readonly AgentSessionTranscriptTarget[];
  retry: (session: AgentSessionTranscriptTarget) => () => void;
};

export type BuiltSubagentTree = {
  rows: SubagentTreeRow[];
  counts: SubagentTreeCounts;
  /** The sessions to read, root first, in breadth-first order. */
  reads: SubagentTreeReadNode[];
};

const emptyCounts = (): SubagentTreeCounts => ({
  running: 0,
  waiting_for_input: 0,
  done: 0,
  failed: 0,
  cancelled: 0,
  unknown: 0,
  total: 0,
});

/** Sets the session of each subagent of an earlier handoff segment, so its target resolves. */
const fromSegment = (
  messages: readonly AgentChatMessage[],
  segment: AgentSessionTranscriptTarget,
): AgentChatMessage[] =>
  messages.map((message) =>
    message.meta?.kind === "subagent" && !message.meta.sourceSession
      ? {
          ...message,
          meta: {
            ...message.meta,
            sourceSession: {
              runnerId: segment.runnerId,
              externalSessionId: segment.externalSessionId,
              runtimeKind: segment.runtimeKind,
              workingDirectory: segment.workingDirectory,
              runtimeProfileId: segment.runtimeProfileId,
              sessionScope: segment.sessionScope ?? null,
            },
          },
        }
      : message,
  );

type Branch = { rows: SubagentTreeRow[]; active: boolean; start: number | undefined };

/**
 * Builds the rows of a subagent tree. At each level, a branch with a running or waiting subagent
 * comes first, then the newest start. A failed read adds a row with its reason and a retry.
 */
export function buildSubagentTree(sources: SubagentTreeSources): BuiltSubagentTree {
  const counts = emptyCounts();
  const reads: (SubagentTreeReadNode & { depth: number })[] = [];
  const visited = new Set<string>();

  const readOf = (session: AgentSessionTranscriptTarget, depth: number) => {
    reads.push({ key: agentSessionIdentityKey(session), session, depth });
    return sources.read(session);
  };

  const branch = (meta: SubagentMeta, parent: AgentSessionTranscriptTarget, depth: number) => {
    const target = toSubagentTranscriptTarget({ ...meta, parentSession: parent });
    const pendingCount =
      meta.managed?.run?.pendingInput.length ?? (target ? sources.pendingCount(target) : 0);
    const state = subagentRowState(meta, pendingCount);
    counts[state] += 1;
    counts.total += 1;
    const key = `${agentSessionIdentityKey(parent)}:${meta.managed ? `managed:${meta.managed.subagentId}` : meta.correlationKey || meta.partId}`;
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
    const children = target ? level(target, meta, depth + 1) : null;
    return {
      rows: children ? [row, ...children.rows] : [row],
      active: isActiveSubagentRowState(state) || (children?.active ?? false),
      start: meta.startedAtMs,
    } satisfies Branch;
  };

  const sortAndJoin = (branches: Branch[]): Branch => {
    branches.sort(
      (left, right) =>
        Number(right.active) - Number(left.active) || compareNewestStart(left.start, right.start),
    );
    return {
      rows: branches.flatMap((item) => item.rows),
      active: branches.some((item) => item.active),
      start: undefined,
    };
  };

  /** The subagents of the session of a subagent, from its reads and its live state. */
  const level = (
    session: AgentSessionTranscriptTarget,
    meta: SubagentMeta,
    depth: number,
  ): Branch | null => {
    const key = agentSessionIdentityKey(session);
    if (visited.has(key)) return null;
    visited.add(key);
    const messages: AgentChatMessage[] = [];
    const failures: SubagentTreeRow[] = [];
    if (sources.readsEnabled) {
      for (const segment of [...sources.handoffSessions(meta), session]) {
        const read = readOf(segment, depth);
        if (read.messages) {
          messages.push(
            ...(segment === session ? read.messages : fromSegment(read.messages, segment)),
          );
        }
        if (read.error) {
          failures.push({
            kind: "children_failed",
            key: `${agentSessionIdentityKey(segment)}:failed`,
            depth,
            reason: read.error.message,
            retry: sources.retry(segment),
          });
        }
      }
    }
    const live = sources.live(session);
    if (live) messages.push(...live);
    const chat = meta.managed?.child;
    const listed = chat ? sources.projectManaged(messages, chat, session) : messages;
    const children = sortAndJoin(
      listSessionSubagents(listed).map((item) => branch(item.meta, session, depth)),
    );
    return { ...children, rows: [...failures, ...children.rows] };
  };

  const root = sources.rootParent;
  visited.add(agentSessionIdentityKey(root));
  const rootMessages: AgentChatMessage[] = [];
  const rows: SubagentTreeRow[] = [];
  if (sources.readsEnabled) {
    const read = readOf(root, 0);
    if (read.messages) rootMessages.push(...read.messages);
    if (read.error) {
      rows.push({
        kind: "children_failed",
        key: `${agentSessionIdentityKey(root)}:failed`,
        depth: 0,
        reason: read.error.message,
        retry: sources.retry(root),
      });
    }
  }
  if (sources.rootMessages) rootMessages.push(...sources.rootMessages);
  const top = sortAndJoin(
    listSessionSubagents(rootMessages).map((item) => branch(item.meta, root, 0)),
  );
  rows.push(...top.rows);
  return {
    rows,
    counts,
    reads: reads
      .sort((left, right) => left.depth - right.depth)
      .map(({ key, session }) => ({ key, session })),
  };
}
