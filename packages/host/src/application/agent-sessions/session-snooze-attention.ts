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
import { agentSessionRefKey, blockedTaskSession } from "@openducktor/core";
import { hasSameAgentSessionIdentity } from "../../domain/agent-session-identity";
import { handoffChatKey } from "../../domain/handoff-chat-key";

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
  /** The active sessions of the conversation and of its used, editable side chats. */
  attention: Set<string>;
  /** Every member session of the conversation and of its used, editable side chats. */
  members: Set<string>;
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

/** The member sessions of a task conversation, first member first and active member last. */
const taskMembers = (workspaceId: string, first: AgentSessionRecord): AgentSessionLiveRef[] => [
  { ...pickRef(first), workspaceId },
  ...(first.handoff?.links ?? []).map(({ runnerId, to }) => ({
    runnerId,
    workspaceId,
    runtimeKind: to.runtimeKind,
    workingDirectory: to.workingDirectory,
    externalSessionId: to.externalSessionId,
  })),
];

const pickRef = ({
  runnerId,
  runtimeKind,
  workingDirectory,
  externalSessionId,
}: AgentSessionRecord) => ({
  runnerId,
  runtimeKind,
  workingDirectory,
  externalSessionId,
});

const sideChatMembers = (workspaceId: string, sideChat: SideChat): AgentSessionLiveRef[] => {
  if (sideChat.kind === "workspace_session") {
    const ref = chatSessionRef(workspaceId, sideChat.record);
    return ref ? [ref] : [];
  }
  return sideChat.records.map((record) => ({ ...pickRef(record), workspaceId }));
};

/**
 * The live sessions of a snoozed conversation. Null: the conversation left the session list, so
 * its snooze ends.
 */
export const snoozeFamilyOf = (
  data: SnoozedConversations,
  chat: AgentChatRef,
): SnoozeFamily | null => {
  const { workspaceId } = data;
  let members: AgentSessionLiveRef[];
  let task: SnoozeFamily["task"] = null;
  if (chat.kind === "workspace_session") {
    const record = data.chats.get(chat.sessionId);
    if (!record || record.archivedAt !== null) return null;
    const ref = chatSessionRef(workspaceId, record);
    members = ref ? [ref] : [];
  } else {
    task = data.tasks.get(chat.taskId) ?? null;
    if (!task || task.status === TASK_CLOSED_STATE) return null;
    const first = task.records.find(
      (record) => record.role === chat.role && hasSameAgentSessionIdentity(record, chat.first),
    );
    if (!first) return null;
    members = taskMembers(workspaceId, first);
  }
  const active = members.at(-1) ?? null;
  const family: SnoozeFamily = {
    active,
    attention: new Set(active ? [agentSessionRefKey(active)] : []),
    members: new Set(members.map(agentSessionRefKey)),
    task,
  };
  const chatKey = handoffChatKey(chat);
  for (const sideChat of data.sideChats.values()) {
    if (!sideChat.used || sideChat.readOnly || handoffChatKey(sideChat.parent) !== chatKey)
      continue;
    const sideMembers = sideChatMembers(workspaceId, sideChat);
    const sideActive = sideMembers.at(-1);
    if (sideActive) family.attention.add(agentSessionRefKey(sideActive));
    for (const member of sideMembers) family.members.add(agentSessionRefKey(member));
  }
  return family;
};

export const hasPendingInput = (snapshot: AgentSessionLiveSnapshot) =>
  snapshot.pendingApprovals.length > 0 || snapshot.pendingQuestions.length > 0;

/** Pending input or work with a known status, as the clients mark an active session. */
const isActive = (snapshot: AgentSessionLiveSnapshot | undefined) =>
  snapshot !== undefined &&
  (hasPendingInput(snapshot) ||
    (!snapshot.statusUnavailableReason &&
      (snapshot.activity === "running" || snapshot.activity === "retrying")));

/** Reports whether a session or one of its parent sessions is in `targets`. */
const reachesTarget = (
  sessions: ReadonlyMap<string, AgentSessionLiveSnapshot>,
  snapshot: AgentSessionLiveSnapshot,
  targets: ReadonlySet<string>,
) => {
  const visited = new Set<string>();
  let current: AgentSessionLiveSnapshot | undefined = snapshot;
  let key = agentSessionRefKey(snapshot.ref);
  while (!visited.has(key)) {
    if (targets.has(key)) return true;
    visited.add(key);
    const parent: string | undefined = current?.parentExternalSessionId;
    if (!current || !parent) return false;
    key = agentSessionRefKey({ ...current.ref, externalSessionId: parent });
    current = sessions.get(key);
  }
  return false;
};

/**
 * Reports whether the conversation needs the user now: a pending question or approval in its
 * active sessions or their subagents, or a Blocked task that marks its active session.
 */
export const snoozeNeedsAttention = (
  family: SnoozeFamily,
  sessions: ReadonlyMap<string, AgentSessionLiveSnapshot>,
  pending: readonly AgentSessionLiveSnapshot[],
) => {
  if (pending.some((snapshot) => reachesTarget(sessions, snapshot, family.attention))) return true;
  const { task, active } = family;
  if (!task || !active || task.status !== TASK_BLOCKED_STATE) return false;
  const marked = blockedTaskSession(task.records, (record) =>
    isActive(sessions.get(agentSessionRefKey({ ...record, workspaceId: active.workspaceId }))),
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
 * Reports whether a live change is a new error of the conversation: a live `session_error` of an
 * active session, or a fault that is not a lost status of a member session or of a live subagent
 * of an active session. Clients show such a subagent fault on the row. A replay never wakes.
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
  if (envelope.type !== "fault" || envelope.ref === undefined || envelope.statusUnavailable)
    return false;
  const key = agentSessionRefKey(envelope.ref);
  const session = sessions.get(key);
  return (
    family.members.has(key) ||
    (session !== undefined && reachesTarget(sessions, session, family.attention))
  );
};
