import { useSessionListWorkspaces } from "@openducktor/frontend-core/workspaces/use-no-project";
import { useWatchSessionBlockers } from "@openducktor/frontend-core/sessions/navigation/session-read-state";
import {
  type SessionGrouping,
  useSessionGrouping,
} from "@openducktor/frontend-core/sessions/navigation/use-session-grouping";
import {
  type SessionNavigationModelResult,
  useSessionNavigationModel,
} from "@openducktor/frontend-core/sessions/navigation/use-session-navigation-model";
import { buildSessionNavigationModel } from "@openducktor/frontend-core/sessions/navigation/session-navigation-read-model";
import {
  createContext,
  type PropsWithChildren,
  type ReactElement,
  use,
  useDeferredValue,
  useMemo,
} from "react";
import { useMobileWorkspaces } from "@/composition/workspace-selection";
import { useOpenedOnce } from "@/ui/use-opened-once";
import { usePublishNeedsYouCount } from "./needs-you-count";
import { isSessionsFirstLoadComplete, sessionsNeedsYouCount } from "./session-list-model";

export type SessionNavigation = SessionNavigationModelResult & {
  /** True after the first load (`isSessionsFirstLoadComplete`), for the whole connection. */
  loaded: boolean;
  /** The number of open workspaces. The model can also have the drafts of an unused No project. */
  workspaceCount: number;
  /** The grouping of these rows. The switch can already show the next value. */
  listGrouping: SessionGrouping["grouping"];
};

/** The model that the Sessions stack reads until the first load ends. */
const LOADING_MODEL = buildSessionNavigationModel([]);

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
  const { model, retrySource, refresh } = useSessionNavigationModel(
    useSessionListWorkspaces(workspaces),
    listGrouping,
    { deferTaskSessionResults: true },
  );
  useWatchSessionBlockers(model);
  const loaded = useOpenedOnce(
    isSessionsFirstLoadComplete({ workspacesLoading, grouping, listGrouping, model }),
  );
  // Until the first load ends, the screen and the badge read one model that does not change with
  // each source that answers.
  const shownModel = loaded ? model : LOADING_MODEL;
  const workspaceCount = workspaces.length;
  const value = useMemo(
    () => ({ model: shownModel, retrySource, refresh, loaded, workspaceCount, listGrouping }),
    [listGrouping, loaded, refresh, retrySource, shownModel, workspaceCount],
  );
  // Show the first complete model at once. Defer live changes so list and badge updates give way
  // to touches and frames, including during a swipe back.
  const deferred = useDeferredValue(value);
  const shown = deferred.loaded ? deferred : value;
  usePublishNeedsYouCount(sessionsNeedsYouCount(shown.model));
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
