import type {
  AgentChatRef,
  AgentSessionLiveEnvelope,
  AgentSessionRecord,
  SessionSnooze,
  WorkspaceRef,
  WorkspaceSession,
} from "@openducktor/contracts";
import { type QueryClient, queryOptions } from "@tanstack/react-query";
import { connectionHost } from "../connection/client-connection";
import {
  handoffLinkIdentities,
  matchesAgentSessionIdentity,
  toAgentSessionIdentity,
} from "../lib/agent-session-identity";
import { workspaceSessionReadKey } from "../sessions/navigation/session-read-keys";
import { sessionReadStateKey } from "../sessions/navigation/session-read-state-store";
import { sideChatParentKey as chatKey } from "../sessions/side-chat-model";
import { agentSessionQueryKeys } from "./agent-sessions";
import { createSessionListQueries } from "./session-list-queries";
import { workspaceSessionQueryKeys } from "./workspace-sessions";

type SnoozeChange = Pick<
  Extract<AgentSessionLiveEnvelope, { type: "session_snooze_changed" }>,
  "workspaceId" | "chat" | "snooze" | "timedWake"
>;
const { sessionQueryOptions, retainUpdate } = createSessionListQueries<SnoozeChange>();
const snoozesKey = ({ workspaceId }: WorkspaceRef) => ["session-snoozes", workspaceId] as const;

function applyChange(snoozes: SessionSnooze[], { chat, snooze }: SnoozeChange) {
  const key = chatKey(chat);
  const next = snoozes.filter((entry) => chatKey(entry.chat) !== key);
  if (snooze) next.push(snooze);
  return next;
}

/** The snoozes of one workspace. The host keeps them and streams each change. */
export const sessionSnoozesOptions = (workspace: WorkspaceRef) =>
  queryOptions<SessionSnooze[]>({
    ...sessionQueryOptions(
      snoozesKey(workspace),
      (client) => connectionHost(client).sessionSnoozesList({ workspaceId: workspace.workspaceId }),
      applyChange,
    ),
    staleTime: Number.POSITIVE_INFINITY,
    retryOnMount: false,
  });

type TimedWakeListener = (chat: AgentChatRef) => void;
const timedWakeListeners = new WeakMap<QueryClient, Set<TimedWakeListener>>();

/** Applies one ordered snooze change. A timed wake also tells the listeners of this client. */
export function updateSessionSnooze(client: QueryClient, change: SnoozeChange) {
  const key = snoozesKey(change);
  retainUpdate(client, key, chatKey(change.chat), change);
  client.setQueryData<SessionSnooze[]>(key, (current) => current && applyChange(current, change));
  if (change.timedWake)
    for (const listener of timedWakeListeners.get(client) ?? []) listener(change.chat);
}

export function refreshSessionSnoozes(
  client: QueryClient,
  workspaceId: string,
  refetchType: "none" | "active" = "active",
) {
  return client.invalidateQueries({ queryKey: snoozesKey({ workspaceId }), refetchType });
}

export function observeTimedSnoozeWakes(client: QueryClient, listener: TimedWakeListener) {
  let listeners = timedWakeListeners.get(client);
  if (!listeners) {
    listeners = new Set();
    timedWakeListeners.set(client, listeners);
  }
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

/**
 * The read key of the active session of a conversation, from the cached session lists. Null when
 * this client has not read the conversation, so it has no row to mark.
 */
export function snoozedChatReadKey(client: QueryClient, chat: AgentChatRef): string | null {
  if (chat.kind === "workspace_session") {
    const record = client
      .getQueryData<WorkspaceSession[]>(workspaceSessionQueryKeys.list(chat.workspaceId, false))
      ?.find((session) => session.id === chat.sessionId);
    return record ? workspaceSessionReadKey(chat.workspaceId, record) : null;
  }
  const records = client.getQueryData<AgentSessionRecord[]>(
    agentSessionQueryKeys.list({ workspaceId: chat.workspaceId }, chat.taskId),
  );
  const first = records?.find(
    (record) =>
      record.role === chat.role &&
      matchesAgentSessionIdentity(record, { ...chat.first, runnerId: record.runnerId }),
  );
  if (!first) return null;
  const last = first.handoff?.links.at(-1);
  const active = last ? handoffLinkIdentities(last).to : toAgentSessionIdentity(first);
  return sessionReadStateKey(chat.workspaceId, toAgentSessionIdentity(active));
}
