import type {
  AgentChatRef,
  AgentSessionLiveEnvelope,
  AgentSessionLiveSnapshot,
  WorkspaceRef,
} from "@openducktor/contracts";
import { agentSessionRefKey } from "@openducktor/core";
import { Effect } from "effect";
import { hasSameAgentSessionIdentity } from "../../domain/agent-session-identity";
import type { SideChatStorePort } from "../../ports/side-chat-store-port";
import type { WorkspaceSessionStorePort } from "../../ports/workspace-session-store-port";
import type { TaskService } from "../tasks/task-service";
import {
  hasPendingInput,
  pendingInputSessions,
  type SnoozedConversations,
  type SnoozeFamily,
} from "./session-snooze-attention";

/** The live state of one open workspace that has snoozes. */
export type SnoozeWatch = {
  /** Null until the first read of the snoozed conversations. */
  data: SnoozedConversations | null;
  families: Map<string, SnoozeFamily>;
  sessions: Map<string, AgentSessionLiveSnapshot>;
  /** The sessions that a live change set while a runner read ran. The read does not replace them. */
  changed: Set<string> | null;
};

export const emptySnoozeWatch = (): SnoozeWatch => ({
  data: null,
  families: new Map(),
  sessions: new Map(),
  changed: null,
});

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
    const found = cards
      .filter((card) => taskIds.includes(card.id))
      .map(({ id, status }) => ({ id, status }));
    const foundIds = found.map(({ id }) => id);
    const sessions =
      found.length > 0
        ? yield* reads.tasks.agentSessionsListForTasks({
            ...scope,
            taskIds: foundIds,
            rootsOnly: true,
          })
        : [];
    for (const { id, status } of found)
      data.tasks.set(id, {
        status,
        records: sessions.find((entry) => entry.taskId === id)?.agentSessions ?? [],
      });
    if (hasChats)
      for (const chat of yield* reads.workspaceSessions.listActive(scope))
        data.chats.set(chat.id, chat);
    if (found.length > 0 || hasChats)
      for (const sideChat of yield* reads.sideChats.list(scope, {
        taskIds: foundIds,
        chats: hasChats,
      }))
        data.sideChats.set(sideChat.id, sideChat);
    return data;
  });

export const liveWorkspaceOf = (envelope: AgentSessionLiveEnvelope): string | null => {
  switch (envelope.type) {
    case "session_upsert":
      return envelope.session.ref.workspaceId;
    case "session_removed":
      return envelope.ref.workspaceId;
    case "transcript_event":
      return envelope.event.sessionRef.workspaceId;
    case "snapshot":
    case "fault":
    case "task_session_records_updated":
    case "side_chat_record_changed":
      return envelope.workspaceId;
    default:
      return null;
  }
};

/**
 * What a live change asks of the snoozes: a check of the pending input of `pending` and of the
 * Blocked tasks, a check for a new error, or new families after a change of the saved data.
 */
export type SnoozeLiveCheck =
  | { type: "attention"; pending: readonly AgentSessionLiveSnapshot[] }
  | { type: "error" }
  | { type: "families" }
  | null;

const setSession = (watch: SnoozeWatch, session: AgentSessionLiveSnapshot) => {
  const key = agentSessionRefKey(session.ref);
  watch.sessions.set(key, session);
  watch.changed?.add(key);
};

/** Applies a live change to the watch. It reads no saved data. */
export const applySnoozeLiveChange = (
  watch: SnoozeWatch,
  envelope: AgentSessionLiveEnvelope,
): SnoozeLiveCheck => {
  switch (envelope.type) {
    case "snapshot":
      watch.sessions = new Map(
        envelope.sessions.map((session) => [agentSessionRefKey(session.ref), session]),
      );
      return { type: "attention", pending: pendingInputSessions(watch.sessions) };
    case "session_upsert":
      setSession(watch, envelope.session);
      return {
        type: "attention",
        pending: hasPendingInput(envelope.session) ? [envelope.session] : [],
      };
    case "session_removed": {
      const key = agentSessionRefKey(envelope.ref);
      watch.sessions.delete(key);
      watch.changed?.add(key);
      return { type: "attention", pending: [] };
    }
    case "fault": {
      if (!envelope.statusUnavailable || !envelope.ref) return { type: "error" };
      const key = agentSessionRefKey(envelope.ref);
      const session = watch.sessions.get(key);
      if (session)
        watch.sessions.set(key, { ...session, statusUnavailableReason: envelope.message });
      return null;
    }
    case "transcript_event":
      return envelope.event.type === "session_error" ? { type: "error" } : null;
    case "task_session_records_updated": {
      if (envelope.liveSession) setSession(watch, envelope.liveSession);
      const task = watch.data?.tasks.get(envelope.taskId);
      if (!watch.data || !task) {
        const live = envelope.liveSession;
        return live && hasPendingInput(live) ? { type: "attention", pending: [live] } : null;
      }
      // The records can also name side chat sessions. The families read those from the side chats.
      const sideMembers = [...watch.data.sideChats.values()].flatMap((sideChat) =>
        sideChat.kind === "task_session" ? sideChat.records : [],
      );
      task.records = envelope.agentSessions.filter(
        (record) =>
          !sideMembers.some(
            (member) =>
              member.runnerId === record.runnerId && hasSameAgentSessionIdentity(member, record),
          ),
      );
      return { type: "families" };
    }
    case "side_chat_record_changed": {
      const data = watch.data;
      if (!data) return null;
      const record = envelope.record;
      if (record === null) return data.sideChats.delete(envelope.id) ? { type: "families" } : null;
      const parent = record.parent;
      const relevant =
        parent.kind === "task_session"
          ? data.tasks.has(parent.taskId)
          : data.chats.has(parent.sessionId);
      if (!relevant) return null;
      data.sideChats.set(envelope.id, record);
      return { type: "families" };
    }
    default:
      return null;
  }
};
