import {
  TASK_BLOCKED_STATE,
  TASK_CLOSED_STATE,
  type AgentChatRef,
  type AgentSessionLiveEnvelope,
  type AgentSessionLiveRef,
  type AgentSessionLiveSnapshot,
  type AgentSessionRecord,
  type SideChat,
  type WorkspaceSession,
} from "@openducktor/contracts";
import { agentSessionRefKey, blockedTaskSession, liveSessionRootKey } from "@openducktor/core";
import { hasSameAgentSessionIdentity } from "../../domain/agent-session-identity";
import { handoffChatKey } from "../../domain/handoff-chat-key";
import { sessionLiveRef } from "./agent-session-continuation-errors";

/** The saved data of the snoozed conversations of one workspace. */
export type SnoozedConversations = {
  workspaceId: string;
  /** The status and the saved sessions without side chats of each task with a snooze. */
  tasks: Map<string, { status: string; records: AgentSessionRecord[] }>;
  /** The active chats with a snooze. A chat that is not here left the session list. */
  chats: Map<string, WorkspaceSession>;
  /** The side chats of the snoozed conversations, by side chat ID. */
  sideChats: Map<string, SideChat>;
};

/** The live sessions of one conversation that can wake its snooze. */
export type SnoozeFamily = {
  /** The active native session of the conversation. Null: the chat has no native session yet. */
  active: AgentSessionLiveRef | null;
  /**
   * The active sessions of the conversation and of its used, editable side chats: the rows that
   * clients mark. The questions and faults of their subagents show on the same rows.
   */
  attention: Set<string>;
  /** The task of a task conversation. */
  task: { status: string; records: AgentSessionRecord[] } | null;
};

const chatSessionRef = (workspaceId: string, chat: WorkspaceSession): AgentSessionLiveRef | null =>
  chat.externalSessionId
    ? {
        runnerId: chat.runnerId,
        workspaceId,
        runtimeKind: chat.runtimeKind,
        workingDirectory: chat.executionTarget.workingDirectory,
        externalSessionId: chat.externalSessionId,
      }
    : null;

/** The active member of a task conversation: the last session of its handoffs, or its first. */
const activeTaskMember = (workspaceId: string, first: AgentSessionRecord): AgentSessionLiveRef => {
  const last = first.handoff?.links.at(-1);
  return sessionLiveRef(
    last ? { ...last.to, runnerId: last.runnerId, workspaceId } : { ...first, workspaceId },
  );
};

/** The active session of a side chat, as the side chat row shows it. */
const sideChatActive = (workspaceId: string, sideChat: SideChat): AgentSessionLiveRef | null => {
  if (sideChat.kind === "workspace_session") return chatSessionRef(workspaceId, sideChat.record);
  const first =
    sideChat.records.find((record) => record.handoff?.links.length) ?? sideChat.records[0];
  return first ? activeTaskMember(workspaceId, first) : null;
};

/** The used, editable side chats of the snoozed conversations, by the key of their parent. */
export const sideChatsByParent = (data: SnoozedConversations) => {
  const byParent = new Map<string, SideChat[]>();
  for (const sideChat of data.sideChats.values()) {
    if (!sideChat.used || sideChat.readOnly) continue;
    const key = handoffChatKey(sideChat.parent);
    const group = byParent.get(key);
    if (group) group.push(sideChat);
    else byParent.set(key, [sideChat]);
  }
  return byParent;
};

/**
 * The live sessions of a snoozed conversation. Null: the conversation left the session list, so
 * its snooze ends. `sideChats`: the result of `sideChatsByParent` for `data`.
 */
export const snoozeFamilyOf = (
  data: SnoozedConversations,
  chat: AgentChatRef,
  sideChats: ReadonlyMap<string, readonly SideChat[]> = sideChatsByParent(data),
): SnoozeFamily | null => {
  const { workspaceId } = data;
  let active: AgentSessionLiveRef | null;
  let task: SnoozeFamily["task"] = null;
  if (chat.kind === "workspace_session") {
    const record = data.chats.get(chat.sessionId);
    if (!record) return null;
    active = chatSessionRef(workspaceId, record);
  } else {
    task = data.tasks.get(chat.taskId) ?? null;
    if (!task || task.status === TASK_CLOSED_STATE) return null;
    const first = task.records.find(
      (record) => record.role === chat.role && hasSameAgentSessionIdentity(record, chat.first),
    );
    if (!first) return null;
    active = activeTaskMember(workspaceId, first);
  }
  const family: SnoozeFamily = {
    active,
    attention: new Set(active ? [agentSessionRefKey(active)] : []),
    task,
  };
  for (const sideChat of sideChats.get(handoffChatKey(chat)) ?? []) {
    const sideActive = sideChatActive(workspaceId, sideChat);
    if (sideActive) family.attention.add(agentSessionRefKey(sideActive));
  }
  return family;
};

export const hasPendingInput = (snapshot: AgentSessionLiveSnapshot) =>
  snapshot.pendingApprovals.length > 0 || snapshot.pendingQuestions.length > 0;

/** The root of a live session by the rule that the clients share. */
const rootOf = (sessions: ReadonlyMap<string, AgentSessionLiveSnapshot>, key: string) =>
  liveSessionRootKey(key, (current) => {
    const session = sessions.get(current);
    if (!session?.parentExternalSessionId) return null;
    const parent = agentSessionRefKey({
      ...session.ref,
      externalSessionId: session.parentExternalSessionId,
    });
    return sessions.has(parent) ? parent : null;
  });

/**
 * The active root sessions, as clients mark a row: the tree has pending input or its root works,
 * and no session of the tree lost its status. A session with a reported parent is no root.
 */
const activeRoots = (sessions: ReadonlyMap<string, AgentSessionLiveSnapshot>) => {
  const trees = new Map<string, { pending: boolean; lost: boolean }>();
  for (const [key, session] of sessions) {
    const root = rootOf(sessions, key);
    const tree = trees.get(root) ?? { pending: false, lost: false };
    tree.pending ||= hasPendingInput(session);
    tree.lost ||= Boolean(session.statusUnavailableReason);
    trees.set(root, tree);
  }
  const active = new Set<string>();
  for (const [root, { pending, lost }] of trees) {
    const activity = sessions.get(root)?.activity;
    if (!lost && (pending || activity === "running" || activity === "retrying")) active.add(root);
  }
  return active;
};

/** The live state that one attention check of all the snoozes of a workspace reads. */
export type SnoozeAttentionCheck = {
  /** The roots of the sessions with new pending input. */
  pendingRoots: ReadonlySet<string>;
  /** The active roots, built at the first Blocked task. */
  activeRoots: () => ReadonlySet<string>;
};

/** Prepares one check of the snoozes of a workspace. `pending`: the sessions to check for input. */
export const snoozeAttentionCheck = (
  sessions: ReadonlyMap<string, AgentSessionLiveSnapshot>,
  pending: readonly AgentSessionLiveSnapshot[],
): SnoozeAttentionCheck => {
  let roots: ReadonlySet<string> | null = null;
  return {
    pendingRoots: new Set(
      pending.map((snapshot) => rootOf(sessions, agentSessionRefKey(snapshot.ref))),
    ),
    activeRoots: () => (roots ??= activeRoots(sessions)),
  };
};

/**
 * Reports whether the conversation needs the user now: a pending question or approval in a tree
 * that a row of the conversation shows, or a Blocked task that marks its active session.
 */
export const snoozeNeedsAttention = (family: SnoozeFamily, check: SnoozeAttentionCheck) => {
  for (const root of check.pendingRoots) if (family.attention.has(root)) return true;
  const { task, active } = family;
  if (!task || !active || task.status !== TASK_BLOCKED_STATE) return false;
  const roots = check.activeRoots();
  const marked = blockedTaskSession(task.records, (record) =>
    roots.has(agentSessionRefKey({ ...record, workspaceId: active.workspaceId })),
  );
  return (
    marked !== null &&
    marked.runnerId === active.runnerId &&
    hasSameAgentSessionIdentity(marked, active)
  );
};

/** The sessions with a pending question or approval. */
export const pendingInputSessions = (sessions: ReadonlyMap<string, AgentSessionLiveSnapshot>) =>
  [...sessions.values()].filter(hasPendingInput);

/**
 * Reports whether a live change is a new error that a row of the conversation shows: a live
 * `session_error` of an active session, or a fault that is not a lost status in the tree of an
 * active session. A replay never wakes.
 */
export const isSnoozeError = (
  family: SnoozeFamily,
  envelope: AgentSessionLiveEnvelope,
  sessions: ReadonlyMap<string, AgentSessionLiveSnapshot>,
) => {
  if (envelope.type === "transcript_event")
    return (
      envelope.provenance !== "baseline" &&
      envelope.event.type === "session_error" &&
      family.attention.has(agentSessionRefKey(envelope.event.sessionRef))
    );
  return (
    envelope.type === "fault" &&
    envelope.ref !== undefined &&
    !envelope.statusUnavailable &&
    family.attention.has(rootOf(sessions, agentSessionRefKey(envelope.ref)))
  );
};
