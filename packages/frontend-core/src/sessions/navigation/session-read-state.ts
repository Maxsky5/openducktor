import {
  createContext,
  createElement,
  type PropsWithChildren,
  type ReactElement,
  useCallback,
  useEffect,
  useLayoutEffect,
  useState,
  useSyncExternalStore,
} from "react";
import type { AgentChatRef, AgentSessionRecord, WorkspaceSession } from "@openducktor/contracts";
import { type QueryClient, useQueryClient } from "@tanstack/react-query";
import { useRequiredContext } from "../../app-state/app-state-contexts";
import {
  handoffLinkIdentities,
  matchesAgentSessionIdentity,
  toAgentSessionIdentity,
} from "../../lib/agent-session-identity";
import { agentSessionQueryKeys } from "../../queries/agent-sessions";
import { observeTimedSnoozeWakes } from "../../queries/session-snoozes";
import { workspaceSessionQueryKeys } from "../../queries/workspace-sessions";
import type { AppVisibility } from "../../platform/app-visibility";
import { WorkspaceActivityContext } from "../../workspace-activity/workspace-activity-context";
import type {
  SessionNavigationEntry,
  SessionNavigationModel,
} from "./session-navigation-read-model";
import { sessionEntryReadKey, targetReadKey, workspaceSessionReadKey } from "./session-read-keys";
import {
  createSessionReadStateStore,
  sessionReadStateKey,
  type SessionReadStateStore,
} from "./session-read-state-store";
import { useVisibleSessionReadKey } from "./visible-session-target";

const SessionReadStateContext = createContext<SessionReadStateStore | null>(null);

/**
 * The read key of the row of a snoozed conversation: the key of its active session, from the cached
 * session lists. Null when this client has not read the conversation, so it has no row to mark.
 */
function snoozedChatReadKey(client: QueryClient, chat: AgentChatRef): string | null {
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

/**
 * One memory store for the app shell, independent of sidebar scope, layout, and navigation.
 * A session that is on screen while the app is hidden can still become unread.
 */
export function SessionReadStateProvider({
  visibility,
  children,
}: PropsWithChildren<{ visibility: AppVisibility }>): ReactElement {
  const observer = useRequiredContext(WorkspaceActivityContext, "SessionReadStateProvider");
  const [store] = useState(createSessionReadStateStore);
  const visibleKey = useVisibleSessionReadKey();
  const queryClient = useQueryClient();

  useLayoutEffect(() => {
    const updateVisibility = () => store.setVisibleKey(visibility.isHidden() ? null : visibleKey);
    updateVisibility();
    return visibility.subscribe(updateVisibility);
  }, [store, visibility, visibleKey]);
  useEffect(() => {
    const update = () => store.observeLiveSnapshot(observer.getSessionLiveSnapshot());
    // Subscribe synchronously to each activity change, including changes React batches together.
    const unsubscribe = observer.subscribe(update);
    update();
    return unsubscribe;
  }, [observer, store]);
  // A timed wake brings a snoozed session back, so it shows as unread.
  useEffect(
    () =>
      observeTimedSnoozeWakes(queryClient, (chat) => {
        const key = snoozedChatReadKey(queryClient, chat);
        if (key !== null) store.markUnread(key);
      }),
    [queryClient, store],
  );

  return createElement(SessionReadStateContext, { value: store }, children);
}

export const useSessionUnread = (entry: SessionNavigationEntry): boolean =>
  useSessionUnreadKey(sessionEntryReadKey(entry));

export const useSetSessionUnread = (): ((
  entry: SessionNavigationEntry,
  unread: boolean,
) => void) => {
  const setUnread = useSetSessionUnreadKey();
  return useCallback((entry, unread) => setUnread(sessionEntryReadKey(entry), unread), [setUnread]);
};

/** Whether the session with this read key shows as unread. A null key is never unread. */
export const useSessionUnreadKey = (key: string | null): boolean => {
  const store = useRequiredContext(SessionReadStateContext, "useSessionUnreadKey");
  const isUnread = (): boolean => key !== null && store.isUnread(key);
  return useSyncExternalStore(store.subscribe, isUnread, isUnread);
};

export const useSetSessionUnreadKey = (): ((key: string, unread: boolean) => void) => {
  const store = useRequiredContext(SessionReadStateContext, "useSetSessionUnreadKey");
  return useCallback((key, unread) => store.setUnread(key, unread), [store]);
};

/** Watch task metadata even when the sidebar has no row for the task. */
export const useWatchSessionBlockers = ({ taskBlocks }: SessionNavigationModel): void => {
  const store = useRequiredContext(SessionReadStateContext, "useWatchSessionBlockers");
  useEffect(() => {
    for (const snapshot of taskBlocks) {
      store.observeTaskBlocks(
        snapshot.workspaceId,
        snapshot.tasks.map(({ taskId, blocked, target }) => ({
          taskId,
          blocked,
          readKey: target ? targetReadKey(target) : null,
        })),
      );
    }
  }, [store, taskBlocks]);
};
