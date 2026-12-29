import type {
  AgentChatRef,
  AgentSessionLiveEnvelope,
  AgentSessionLiveSnapshot,
  WorkspaceRef,
  WorkspaceSession,
} from "@openducktor/contracts";
import { agentSessionRefKey, childTree, subagentChat } from "@openducktor/core";
import { Effect } from "effect";
import { hasSameAgentSessionIdentity } from "../../domain/agent-session-identity";
import { handoffChatKey } from "../../domain/handoff-chat-key";
import type { SideChatStorePort } from "../../ports/side-chat-store-port";
import type { WorkspaceSessionStorePort } from "../../ports/workspace-session-store-port";
import type { TaskService } from "../tasks/task-service";
import {
  hasPendingInput,
  pendingInputSessions,
  rootOf,
  snoozeAttentionCheck,
  snoozeFamilyOf,
  snoozeNeedsAttention,
  type SnoozedConversations,
  type SnoozeFamily,
} from "./session-snooze-attention";

export type SnoozeConversationReads = {
  tasks: Pick<TaskService, "listTasks" | "agentSessionsListForTasks">;
  workspaceSessions: Pick<WorkspaceSessionStorePort, "listActive">;
  sideChats: Pick<SideChatStorePort, "list">;
};

/**
 * Reads the saved data of snoozed conversations: their tasks with the sessions without side chats,
 * their active chats, and the side chats of both. A conversation without data left the list.
 */
export const readSnoozedConversations = (
  reads: SnoozeConversationReads,
  workspaceId: string,
  chats: readonly AgentChatRef[],
) =>
  Effect.gen(function* () {
    const scope: WorkspaceRef = { workspaceId };
    const taskIds = [
      ...new Set(chats.flatMap((chat) => (chat.kind === "task_session" ? [chat.taskId] : []))),
    ];
    const hasChats = chats.some((chat) => chat.kind === "workspace_session");
    const data: SnoozedConversations = {
      workspaceId,
      tasks: new Map(),
      chats: new Map(),
      sideChats: new Map(),
    };
    const cards = taskIds.length > 0 ? yield* reads.tasks.listTasks({ ...scope, taskIds }) : [];
    const foundIds = cards.map(({ id }) => id);
    const sessions =
      cards.length > 0
        ? yield* reads.tasks.agentSessionsListForTasks({
            ...scope,
            taskIds: foundIds,
            rootsOnly: true,
          })
        : [];
    for (const { id, status } of cards)
      data.tasks.set(id, {
        status,
        records: sessions.find((entry) => entry.taskId === id)?.agentSessions ?? [],
      });
    if (hasChats)
      for (const chat of yield* reads.workspaceSessions.listActive(scope))
        data.chats.set(chat.id, chat);
    if (cards.length > 0 || hasChats) {
      const filter = { taskIds: foundIds, chats: hasChats };
      for (const chat of yield* reads.sideChats.list(scope, filter, true))
        data.sideChats.set(chat.id, chat.delegated ? { ...chat, used: true } : chat);
    }
    return data;
  });

/** What a live change asks of the snoozes: the conversations to wake, and a new check. */
export type SnoozeLiveResult = {
  /** The keys of the snoozed conversations that need the user now. */
  wake: string[];
  /** The saved data changed, so the families need a new check. */
  recheck: boolean;
};

const NOTHING: SnoozeLiveResult = { wake: [], recheck: false };

/**
 * The live state of one open workspace that has snoozes: the saved data of its snoozed
 * conversations, their families, and its live sessions. It decides which conversations need the
 * user. A live change during a runner read is newer than the read, so the read keeps it.
 */
export const createSnoozeWatch = () => {
  /** Null until the first read of the snoozed conversations. */
  let data: SnoozedConversations | null = null;
  const families = new Map<string, SnoozeFamily>();
  let sessions = new Map<string, AgentSessionLiveSnapshot>();
  /** The sessions that a live change set while a runner read ran. */
  let changed: Set<string> | null = null;

  const setSession = (key: string, session: AgentSessionLiveSnapshot | null) => {
    if (session) sessions.set(key, session);
    else sessions.delete(key);
    changed?.add(key);
  };
  /** The conversations with pending input in `pending`, or with a Blocked task that marks them. */
  const needingAttention = (pending: readonly AgentSessionLiveSnapshot[]) => {
    if (families.size === 0) return [];
    const check = snoozeAttentionCheck(sessions, pending);
    return [...families]
      .filter(([, family]) => snoozeNeedsAttention(family, check))
      .map(([key]) => key);
  };
  /** The conversations whose rows show a live session. */
  const showing = (sessionKey: string) =>
    [...families].filter(([, family]) => family.attention.has(sessionKey)).map(([key]) => key);

  return {
    showing,
    /** Sets the saved data that a check read. */
    setData(next: SnoozedConversations) {
      data = next;
    },
    /** Replaces the live sessions with the result of `attach`, but keeps the changes made during it. */
    readSessions: <E>(
      attach: Effect.Effect<{ sessions: readonly AgentSessionLiveSnapshot[] }, E>,
    ) =>
      Effect.gen(function* () {
        const marked = new Set<string>();
        changed = marked;
        const snapshot = yield* attach.pipe(Effect.ensuring(Effect.sync(() => (changed = null))));
        const current = sessions;
        sessions = new Map(
          snapshot.sessions.map((session) => [agentSessionRefKey(session.ref), session]),
        );
        for (const key of marked) {
          const session = current.get(key);
          if (session) sessions.set(key, session);
          else sessions.delete(key);
        }
      }),
    /**
     * Builds the families of the snoozed conversations from the saved data. Returns the
     * conversations that left the session list, and the ones that need the user now. Null: no
     * saved data yet.
     */
    rebuild(chats: readonly AgentChatRef[]) {
      if (!data) return null;
      families.clear();
      const left: AgentChatRef[] = [];
      const children = childTree(data.sideChats.values());
      for (const chat of chats) {
        const family = snoozeFamilyOf(data, chat, children);
        if (family) families.set(handoffChatKey(chat), family);
        else left.push(chat);
      }
      return { left, wake: needingAttention(pendingInputSessions(sessions)) };
    },
    /** Drops the family of a conversation whose snooze ended. */
    forget(chatKey: string) {
      families.delete(chatKey);
    },
    /** Takes a saved chat change. Returns false before the first read of the saved data. */
    updateChat(chat: WorkspaceSession) {
      if (!data) return false;
      data.chats.set(chat.id, chat);
      return true;
    },
    /** Applies a live change. It reads no saved data. */
    applyLive(envelope: AgentSessionLiveEnvelope): SnoozeLiveResult {
      switch (envelope.type) {
        case "snapshot":
          for (const [key, session] of sessions)
            if (session.ref.runnerId === envelope.runnerId) setSession(key, null);
          for (const session of envelope.sessions)
            setSession(agentSessionRefKey(session.ref), session);
          return { wake: needingAttention(pendingInputSessions(sessions)), recheck: false };
        case "session_upsert":
          setSession(agentSessionRefKey(envelope.session.ref), envelope.session);
          return {
            wake: needingAttention(hasPendingInput(envelope.session) ? [envelope.session] : []),
            recheck: false,
          };
        case "session_removed":
          setSession(agentSessionRefKey(envelope.ref), null);
          return { wake: needingAttention([]), recheck: false };
        case "fault": {
          if (!envelope.ref) return NOTHING;
          const key = agentSessionRefKey(envelope.ref);
          // A fault that is not a lost status shows on the row of the root of its tree.
          if (!envelope.statusUnavailable)
            return { wake: showing(rootOf(sessions, key)), recheck: false };
          const session = sessions.get(key);
          if (session) setSession(key, { ...session, statusUnavailableReason: envelope.message });
          return NOTHING;
        }
        case "transcript_event":
          // A live `session_error` shows on the row of its own session. A replay never wakes.
          return envelope.event.type === "session_error" && envelope.provenance !== "baseline"
            ? { wake: showing(agentSessionRefKey(envelope.event.sessionRef)), recheck: false }
            : NOTHING;
        case "task_session_records_updated": {
          const live = envelope.liveSession;
          if (live) setSession(agentSessionRefKey(live.ref), live);
          const task = data?.tasks.get(envelope.taskId);
          if (!data || !task)
            return live && hasPendingInput(live)
              ? { wake: needingAttention([live]), recheck: false }
              : NOTHING;
          // The records can also name side chat sessions. The families read those from the side chats.
          const sideMembers = [...data.sideChats.values()].flatMap((sideChat) =>
            sideChat.kind === "task_session" ? sideChat.records : [],
          );
          task.records = envelope.agentSessions.filter(
            (record) =>
              !sideMembers.some(
                (member) =>
                  member.runnerId === record.runnerId &&
                  hasSameAgentSessionIdentity(member, record),
              ),
          );
          return { wake: [], recheck: true };
        }
        case "subagent_link_changed":
        case "side_chat_record_changed": {
          if (!data) return NOTHING;
          const { id, record } =
            envelope.type === "subagent_link_changed"
              ? { id: envelope.subagentId, record: envelope.link && subagentChat(envelope.link) }
              : envelope;
          if (record === null) return { wake: [], recheck: data.sideChats.delete(id) };
          // A workspace child can have another child as its parent, outside the session list.
          const { parent } = record;
          if (parent.kind === "task_session" ? !data.tasks.has(parent.taskId) : !data.chats.size)
            return NOTHING;
          data.sideChats.set(id, record);
          return { wake: [], recheck: true };
        }
        default:
          return NOTHING;
      }
    },
  };
};
export type SnoozeWatch = ReturnType<typeof createSnoozeWatch>;
