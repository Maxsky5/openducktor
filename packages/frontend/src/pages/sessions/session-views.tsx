import { taskHasSessionPage } from "@openducktor/workflows";
import {
  memo,
  type ReactElement,
  type ReactNode,
  useEffect,
  useEffectEvent,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  useSyncExternalStore,
} from "react";
import { useLocation } from "react-router";
import { type QueryClient, useQueryClient } from "@tanstack/react-query";
import { useClientConnection } from "@openducktor/frontend-core/connection/client-connection-react";
import type { NewWorkspaceSessionDraftStore } from "@openducktor/frontend-core/drafts/new-workspace-session-draft-store";
import { type RepoTaskData, taskQueryKeys } from "@openducktor/frontend-core/queries/tasks";
import { workspaceSessionQueryKeys } from "@openducktor/frontend-core/queries/workspace-sessions";
import type { WorkspaceSession } from "@openducktor/contracts";
import { SessionTerminalHost } from "@/features/session-panels/session-terminal-host";
import {
  useVisibleSessionControls,
  type VisibleSession,
} from "@openducktor/frontend-core/sessions/navigation/visible-session-target";
import {
  buildSessionNavigationSearch,
  sameSessionSelection,
  WORKSPACE_SESSION_QUERY_KEYS,
  type SessionsPageKind,
} from "@/features/session-navigation/sessions-route";
import {
  SessionViewContext,
  SessionViewShownContext,
  SessionViewVisibilityBusContext,
  type SessionViewVisibilityBus,
} from "@openducktor/frontend-core/sessions/navigation/session-view-context";
import { AgentsPage } from "@/pages/agents/shell/agents-page";
import WorkspaceSessionsPage from "@/pages/workspace-sessions/workspace-sessions-page";
import { findSessionWorkspace } from "@openducktor/frontend-core/workspaces/workspace-functions";
import { useWorkspaceState } from "@/state/app-state-provider";
import type { ActiveWorkspace } from "@/types/state-slices";
import { useSessionViewScope } from "./session-view-scope";
import {
  resolveSessionViews,
  type SessionView as View,
  type SessionViewsState,
} from "./session-view-resolution";

/** Keeps recent session content mounted and selects the view that shows the address. */
export function useSessionViews({
  workspace,
  kind,
  isReady,
}: {
  workspace: ActiveWorkspace | null;
  kind: SessionsPageKind | null;
  isReady: boolean;
}): SessionViewsState {
  const location = useLocation();
  const visibleControls = useVisibleSessionControls();
  const client = useQueryClient();
  const draftStore = useClientConnection().drafts.newWorkspaceSessions;
  const scope = useSessionViewScope();
  const { workspaces } = useWorkspaceState();
  const [state, setState] = useState<SessionViewsState>({ views: [], activeId: null });
  // Only re-render SessionsPage for a published target when `followPublished` could still change
  // a view's selection (e.g. a partial URL resolving to a concrete session). Warm switches and
  // read-key updates already match the URL and kept view, so they skip re-rendering SessionsPage.
  const readRelevantPublishedKey = (): string | null => {
    const visible = visibleControls.readVisible();
    if (!visible?.viewId) return null;
    const search = buildSessionNavigationSearch(visible.target);
    const view = state.views.find((entry) => entry.id === visible.viewId);
    if (
      view &&
      sameSessionSelection(view.search, search) &&
      (visible.viewId !== state.activeId || sameSessionSelection(location.search, search))
    ) {
      return null;
    }
    return `${visible.viewId}\0${search}`;
  };
  const relevantPublishedKey = useSyncExternalStore(
    visibleControls.subscribe,
    readRelevantPublishedKey,
    readRelevantPublishedKey,
  );
  const published = relevantPublishedKey === null ? null : visibleControls.readVisible();
  // Keep one pending view ID across StrictMode render replays so a new view never commits under two keys.
  const [pendingId, setPendingId] = useState<string>(() => crypto.randomUUID());
  const next = resolveSessionViews(state, {
    workspace,
    kind,
    isReady,
    location: { search: location.search, state: location.state, hash: location.hash },
    published,
    scope,
    isOpen: (candidate) => findSessionWorkspace(workspaces, candidate.workspaceId) !== undefined,
    hasOwner: (view) => hasOwner(client, draftStore, view),
    createId: () => pendingId,
  });
  if (next !== state) {
    setState(next);
    if (next.views.some((view) => view.id === pendingId)) {
      setPendingId(crypto.randomUUID());
    }
  }
  // Track committed views in a ref so query-cache updates skip calling `setState` when nothing
  // needs pruning. Calling `setState` eagerly on unrelated query successes during a render-phase
  // update races with the newly added view and remounts it under the next pending ID.
  const committedStateRef = useRef(next);
  useLayoutEffect(() => {
    committedStateRef.current = next;
  });
  useLayoutEffect(() => {
    const prune = () => {
      const latest = committedStateRef.current;
      const needsPrune = latest.views.some(
        (view) => view.id !== latest.activeId && !hasOwner(client, draftStore, view),
      );
      if (!needsPrune) return;
      setState((current) => {
        const views = current.views.filter(
          (view) => view.id === current.activeId || hasOwner(client, draftStore, view),
        );
        return views.length === current.views.length ? current : { ...current, views };
      });
    };
    const unsubscribeQuery = client.getQueryCache().subscribe((event) => {
      if (event.type !== "updated" || event.action.type !== "success") return;
      const rootKey = event.query.queryKey[0];
      if (rootKey !== taskQueryKeys.all[0] && rootKey !== workspaceSessionQueryKeys.all[0]) return;
      prune();
    });
    const unsubscribeDrafts = draftStore.subscribe(prune);
    prune();
    return () => {
      unsubscribeQuery();
      unsubscribeDrafts();
    };
  }, [client, draftStore]);
  return next;
}

/** A preview view shows while its workspace opens, and it stays inactive until then. */
export function SessionViews({
  views,
  activeId,
  previewId = null,
}: SessionViewsState & { previewId?: string | null }): ReactElement {
  const { publish, hideView, readVisible, subscribe } = useVisibleSessionControls();
  const shown = views.find((view) => view.id === (activeId ?? previewId));
  const shownId = shown?.id ?? null;
  const readShownView = useEffectEvent(() => shown ?? null);
  // The target that each kept view last published. Track via subscription so publishing does not
  // re-render SessionViews on every session switch.
  const lastPublished = useRef(new Map<string, VisibleSession>());
  useLayoutEffect(() => {
    const sync = () => {
      const visible = readVisible();
      if (visible?.viewId) lastPublished.current.set(visible.viewId, visible);
    };
    sync();
    return subscribe(sync);
  }, [readVisible, subscribe]);
  useEffect(() => {
    const ids = new Set(views.map((view) => view.id));
    for (const id of lastPublished.current.keys()) {
      if (!ids.has(id)) lastPublished.current.delete(id);
    }
  }, [views]);
  // The session list marks a kept view in the paint that shows it, before its content turns
  // active and publishes again. A view that leaves the screen clears its mark, also when its
  // content never turned active.
  useLayoutEffect(() => {
    if (shownId === null) return;
    const currentShown = readShownView();
    const shownSearch = currentShown?.search ?? "";
    const last = lastPublished.current.get(shownId);
    // Only active content marks its session as read, so the mark carries no read key.
    if (last && sameSessionSelection(buildSessionNavigationSearch(last.target), shownSearch)) {
      publish({ ...last, readKey: null });
    } else if (currentShown?.kind === "workspace") {
      const draftId = new URLSearchParams(shownSearch).get(WORKSPACE_SESSION_QUERY_KEYS.draft);
      if (draftId) {
        publish({
          target: {
            kind: "workspace_session_draft",
            workspaceId: currentShown.workspace.workspaceId,
            draftId,
          },
          readKey: null,
          viewId: shownId,
        });
      }
    }
    return () => hideView(shownId);
  }, [hideView, publish, shownId]);
  const viewIds = useMemo(() => views.map((view) => view.id), [views]);
  const sortedViews = useMemo(
    () => views.toSorted((left, right) => left.id.localeCompare(right.id)),
    [views],
  );
  return (
    <SessionTerminalHost viewIds={viewIds}>
      {sortedViews.map((view) => (
        <SessionView
          key={view.id}
          view={view}
          isActive={view.id === activeId}
          isShown={view.id === activeId || view.id === previewId}
        />
      ))}
    </SessionTerminalHost>
  );
}

const SessionView = memo(function SessionView({
  view,
  isActive,
  isShown,
}: {
  view: View;
  isActive: boolean;
  isShown: boolean;
}) {
  // A new view, or a view that was on screen before it turned active, such as a preview, has no
  // paint to wait for. Its content turns active at once. Other content keeps its activity and
  // address scope until the switch paints.
  const [isContentActive, setIsContentActive] = useState(isActive);
  const [contentView, setContentView] = useState(view);
  const [last, setLast] = useState({ isActive, isShown });
  if (last.isActive !== isActive || last.isShown !== isShown) {
    if (isActive && !last.isActive && last.isShown && isShown) setIsContentActive(true);
    setLast({ isActive, isShown });
  }
  if (isContentActive === isActive && contentView !== view) setContentView(view);
  useEffect(() => {
    if (isContentActive === isActive) return;
    // The frame callbacks of the old and new views run before the next paint. React renders
    // their updates together after that paint, at default priority, so the render goes before
    // transitions, does not yield, and a stream update cannot hold it back.
    const frame = requestAnimationFrame(() => setIsContentActive(isActive));
    return () => cancelAnimationFrame(frame);
  }, [isActive, isContentActive]);
  // Stable event bus for hide/show listeners so popovers, menus, and scroll restoration react
  // synchronously before paint without subscribing dozens of components to SessionViewShownContext.
  const isShownRef = useRef(isShown);
  const hideVersionRef = useRef(0);
  const hideListenersRef = useRef(new Set<() => void>());
  const showListenersRef = useRef(new Set<() => void>());
  const visibilityBus = useMemo<SessionViewVisibilityBus>(
    () => ({
      isShown: () => isShownRef.current,
      hideVersion: () => hideVersionRef.current,
      subscribeHide: (listener) => {
        hideListenersRef.current.add(listener);
        return () => {
          hideListenersRef.current.delete(listener);
        };
      },
      subscribeShow: (listener) => {
        showListenersRef.current.add(listener);
        return () => {
          showListenersRef.current.delete(listener);
        };
      },
    }),
    [],
  );
  useLayoutEffect(() => {
    const wasShown = isShownRef.current;
    isShownRef.current = isShown;
    if (wasShown && !isShown) {
      hideVersionRef.current += 1;
      for (const listener of hideListenersRef.current) listener();
    } else if (!wasShown && isShown) {
      for (const listener of showListenersRef.current) listener();
    }
  }, [isShown]);
  // Each consumer in the view renders again when this value changes, so keep it stable.
  const context = useMemo(
    () => ({ id: view.id, isActive: isContentActive }),
    [view.id, isContentActive],
  );
  const page = useMemo(
    () =>
      contentView.kind === "task" ? (
        <AgentsPage />
      ) : (
        <WorkspaceSessionsPage workspace={contentView.workspace} />
      ),
    [contentView.kind, contentView.workspace],
  );
  return contentView.scope.reduceRight<ReactNode>(
    (children, bind) => bind(children),
    <SessionViewContext value={context}>
      <SessionViewVisibilityBusContext value={visibilityBus}>
        <SessionViewShownContext value={isShown}>
          <div
            className="h-full min-h-0"
            style={{ display: isShown ? undefined : "none" }}
            // Content that is not active yet takes no input.
            inert={!isActive || !isContentActive}
          >
            {page}
          </div>
        </SessionViewShownContext>
      </SessionViewVisibilityBusContext>
    </SessionViewContext>,
  );
});

function hasOwner(
  client: QueryClient,
  draftStore: NewWorkspaceSessionDraftStore,
  view: View,
): boolean {
  const params = new URLSearchParams(view.search);
  if (view.kind === "task") {
    const tasks = client.getQueryData<RepoTaskData>(taskQueryKeys.repoData(view.workspace));
    return (
      tasks === undefined ||
      tasks.tasks.some((task) => task.id === params.get("task") && taskHasSessionPage(task))
    );
  }
  const draftId = params.get(WORKSPACE_SESSION_QUERY_KEYS.draft);
  if (draftId !== null) {
    const draft = draftStore.getDraft(draftId);
    return draft !== null && draft.workspaceId === view.workspace.workspaceId;
  }
  const sessions = client.getQueryData<WorkspaceSession[]>(
    workspaceSessionQueryKeys.list(view.workspace.workspaceId, false),
  );
  return sessions === undefined || sessions.some((session) => session.id === params.get("session"));
}
