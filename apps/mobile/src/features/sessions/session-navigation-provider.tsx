import { useWatchSessionBlockers } from "@openducktor/frontend-core/sessions/navigation/session-read-state";
import {
  type SessionGrouping,
  useSessionGrouping,
} from "@openducktor/frontend-core/sessions/navigation/use-session-grouping";
import {
  type SessionNavigationModelResult,
  useSessionNavigationModel,
} from "@openducktor/frontend-core/sessions/navigation/use-session-navigation-model";
import {
  createContext,
  type PropsWithChildren,
  type ReactElement,
  use,
  useDeferredValue,
  useMemo,
  useState,
} from "react";
import { settingsSnapshotQueryOptions } from "@openducktor/frontend-core/queries/workspace";
import { useQuery } from "@tanstack/react-query";
import { useMobileWorkspaces } from "@/composition/workspace-selection";
import { usePublishNeedsYouCount } from "./needs-you-count";
import { isSessionNavigationComplete, sessionsNeedsYouCount } from "./session-list-model";

export type SessionNavigation = SessionNavigationModelResult & {
  /**
   * True after the first model in which the workspace list and every source of every workspace
   * answered (`isSessionNavigationComplete`). It stays true for the connection.
   */
  loaded: boolean;
  /** The number of workspaces that built the model. */
  workspaceCount: number;
};

const SessionNavigationContext = createContext<SessionNavigation | null>(null);
const SessionGroupingContext = createContext<SessionGrouping | null>(null);

/**
 * The session model of every open workspace, built once for the Sessions list and the Needs you
 * badge. The list of the selected workspace filters it, so a scope switch builds nothing again.
 * It wraps the Sessions stack only, so React looks for its readers there and not in the other
 * tabs; the badge reads its count from `NeedsYouCountProvider`. The Sessions tab stays mounted
 * for the whole connection, so the provider also keeps the blocked-task read marks current, as
 * the always-visible desktop sidebar does.
 */
export function SessionNavigationProvider({ children }: PropsWithChildren): ReactElement {
  const { workspaces, isLoading: workspacesLoading } = useMobileWorkspaces();
  const grouping = useSessionGrouping();
  // The grouping switch shows a change at once. The model that it groups builds again with the
  // list, at background priority.
  const listGrouping = useDeferredValue(grouping.grouping);
  const { model, retrySource, refresh } = useSessionNavigationModel(workspaces, listGrouping, {
    deferTaskSessionResults: true,
  });
  useWatchSessionBlockers(model);
  // The list and the badge show the first model in which every source answered, so no row comes,
  // moves, or changes its group after the first list shows. The host setting of the grouping
  // decides the rows too: a failed read leaves the default grouping. Later changes show as they
  // come.
  const settingsPending = useQuery(settingsSnapshotQueryOptions()).isPending;
  const [loaded, setLoaded] = useState(false);
  if (
    !loaded &&
    !workspacesLoading &&
    !settingsPending &&
    listGrouping === grouping.grouping &&
    isSessionNavigationComplete(model)
  ) {
    setLoaded(true);
  }
  const workspaceCount = workspaces.length;
  const value = useMemo(
    () => ({ model, retrySource, refresh, loaded, workspaceCount }),
    [loaded, model, refresh, retrySource, workspaceCount],
  );
  // Show the first complete model at once. Defer live changes so list and badge updates give way
  // to touches and frames, including during a swipe back.
  const deferred = useDeferredValue(value);
  const shown = deferred.loaded ? deferred : value;
  usePublishNeedsYouCount(shown.loaded ? sessionsNeedsYouCount(shown.model) : 0);
  return (
    <SessionGroupingContext value={grouping}>
      <SessionNavigationContext value={shown}>{children}</SessionNavigationContext>
    </SessionGroupingContext>
  );
}

/** The grouping switch of the session list (see `SessionNavigationProvider`). */
export const useSessionListGrouping = (): SessionGrouping => {
  const value = use(SessionGroupingContext);
  if (!value) throw new Error("useSessionListGrouping must be used inside the Sessions stack.");
  return value;
};

/** The session model of every open workspace (see `SessionNavigationProvider`). */
export const useAllSessionNavigation = (): SessionNavigation => {
  const value = use(SessionNavigationContext);
  if (!value) throw new Error("useAllSessionNavigation must be used inside the Sessions stack.");
  return value;
};
