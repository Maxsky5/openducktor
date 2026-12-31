import type {
  AgentChatRef,
  AgentSessionLiveEnvelope,
  SessionSnooze,
  WorkspaceRef,
} from "@openducktor/contracts";
import { type QueryClient, queryOptions } from "@tanstack/react-query";
import { connectionHost } from "../connection/client-connection";
import { agentChatKey } from "../lib/agent-session-identity";
import { createSessionListQueries } from "./session-list-queries";

type SnoozeChange = Pick<
  Extract<AgentSessionLiveEnvelope, { type: "session_snooze_changed" }>,
  "workspaceId" | "chat" | "snooze" | "timedWake"
>;
const { sessionQueryOptions, retainUpdate } = createSessionListQueries<SnoozeChange>();
export const sessionSnoozeQueryKeys = { all: ["session-snoozes"] as const };
const snoozesKey = ({ workspaceId }: WorkspaceRef) =>
  [...sessionSnoozeQueryKeys.all, workspaceId] as const;

function applyChange(snoozes: SessionSnooze[], { chat, snooze }: SnoozeChange) {
  const key = agentChatKey(chat);
  const next = snoozes.filter((entry) => agentChatKey(entry.chat) !== key);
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
      ({ chat }) => agentChatKey(chat),
    ),
    staleTime: Number.POSITIVE_INFINITY,
    retryOnMount: false,
  });

type TimedWakeListener = (chat: AgentChatRef) => void;
const timedWakeListeners = new WeakMap<QueryClient, Set<TimedWakeListener>>();

/** Applies one ordered snooze change. A timed wake also tells the listeners of this client. */
export function updateSessionSnooze(client: QueryClient, change: SnoozeChange) {
  const key = snoozesKey(change);
  retainUpdate(client, key, agentChatKey(change.chat), change);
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
