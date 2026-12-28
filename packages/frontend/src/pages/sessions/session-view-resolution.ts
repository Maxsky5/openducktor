import { jsonValuesEqual, type JsonValue } from "@openducktor/contracts";
import type { SessionNavigationTarget } from "@openducktor/frontend-core/sessions/navigation/session-navigation-target";
import { MAX_MOUNTED_CHATS } from "@openducktor/frontend-core/sessions/transcript/agent-chat-transcript-model-cache";
import { z } from "zod";
import {
  buildSessionNavigationSearch,
  sameSessionSelection,
  SESSION_SELECTION_KEYS,
  SESSIONS_QUERY_KEYS,
  TASK_SESSION_QUERY_KEYS,
  WORKSPACE_SESSION_QUERY_KEYS,
  type SessionsPageKind,
} from "@/features/session-navigation/sessions-route";
import type { ActiveWorkspace } from "@/types/state-slices";
import type { SessionViewScope } from "./session-view-scope";

/** The search and history state of an address. */
export type SessionViewAddress = { search: string; state: unknown; hash?: string };

export type SessionView = SessionViewAddress & {
  id: string;
  kind: SessionsPageKind;
  workspace: ActiveWorkspace;
  scope: SessionViewScope;
};

export type SessionViewsState = { views: SessionView[]; activeId: string | null };

export type SessionViewsInput = {
  workspace: ActiveWorkspace | null;
  kind: SessionsPageKind | null;
  isReady: boolean;
  location: SessionViewAddress;
  /** The target that the content of a view shows. */
  published: { viewId: string | null; target: SessionNavigationTarget } | null;
  scope: SessionViewScope;
  isOpen: (workspace: ActiveWorkspace) => boolean;
  hasOwner: (view: SessionView) => boolean;
  createId: () => string;
};

const ADDRESS_KEYS = [
  SESSIONS_QUERY_KEYS.workspace,
  SESSIONS_QUERY_KEYS.kind,
  ...SESSION_SELECTION_KEYS,
];

/**
 * Selects the views to keep and the view that shows the address. Returns `state` when nothing
 * changes.
 *
 * Two kept views of one workspace and content kind never hold the same selection. Content that
 * resolves a selection of another view leaves it to that view, and its address write then shows
 * that view.
 *
 * `useSessionViews` stores the result during render, so the same input must return the result
 * unchanged. Otherwise React renders without end and stops with error 301.
 */
export function resolveSessionViews(
  state: SessionViewsState,
  input: SessionViewsInput,
): SessionViewsState {
  const isLive = (view: SessionView): boolean =>
    hasSelection(view.search, view.kind) && input.hasOwner(view);
  const open = state.views.filter((view) => input.isOpen(view.workspace));
  const openLive = open.filter(isLive);
  const follow = (view: SessionView): SessionView =>
    followPublished(view, input.published, openLive);
  let views = open.map(follow);
  let activeId: string | null = null;
  const { workspace, kind } = input;
  // The active workspace can resolve to a record that the workspace list no longer has. Its
  // view would leave the kept views on each render, so no view is active until the two agree.
  if (input.isReady && workspace && kind !== null && input.isOpen(workspace)) {
    const view = resolveActiveView(views, state.activeId, input, workspace, kind, follow);
    views = [
      ...views.filter((entry) => entry.id !== view.id && hasSelection(entry.search, entry.kind)),
      view,
    ];
    if (hasSelection(view.search, view.kind)) views = views.slice(-MAX_MOUNTED_CHATS);
    activeId = view.id;
    // The active view can give up the selection that the published content resolved.
    const live = views.filter(isLive);
    views = views.map((entry) => followPublished(entry, input.published, live));
  }
  views = views.filter((view) => view.id === activeId || isLive(view));
  const changed =
    activeId !== state.activeId ||
    views.length !== state.views.length ||
    views.some((view, index) => view !== state.views[index]);
  return changed ? { views, activeId } : state;
}

/**
 * The address of the last view that the user saw in a workspace and content kind. It keeps the
 * page and selection keys only, so a one-time request such as a notification focus does not
 * repeat.
 */
export function keptSessionViewAddress(
  views: readonly SessionView[],
  workspaceId: string,
  kind: SessionsPageKind,
): SessionViewAddress | null {
  const view = views.findLast(
    (entry) =>
      entry.workspace.workspaceId === workspaceId &&
      entry.kind === kind &&
      hasSelection(entry.search, entry.kind),
  );
  if (!view) return null;
  const params = [...new URLSearchParams(view.search)].filter(([key]) =>
    ADDRESS_KEYS.some((addressKey) => addressKey === key),
  );
  return { search: `?${new URLSearchParams(params).toString()}`, state: view.state };
}

/**
 * The kept view that shows an address while its workspace opens. Its scope keeps the contexts of
 * that workspace, so it can show at once and becomes active when the workspace is active.
 */
export function previewSessionViewId(
  views: readonly SessionView[],
  search: string,
  kind: SessionsPageKind | null,
): string | null {
  if (kind === null || !hasSelection(search, kind)) return null;
  const workspaceId = new URLSearchParams(search).get(SESSIONS_QUERY_KEYS.workspace);
  const view = views.find(
    (entry) =>
      entry.workspace.workspaceId === workspaceId &&
      entry.kind === kind &&
      sameSessionSelection(entry.search, search),
  );
  return view?.id ?? null;
}

/** A selected view can leave before its own URL write reaches the router. */
function followPublished(
  view: SessionView,
  published: SessionViewsInput["published"],
  liveViews: readonly SessionView[],
): SessionView {
  if (published?.viewId !== view.id) return view;
  const { target } = published;
  const isWorkspaceTarget =
    target.kind === "workspace_session" || target.kind === "workspace_session_draft";
  if (
    target.workspaceId !== view.workspace.workspaceId ||
    isWorkspaceTarget !== (view.kind === "workspace")
  )
    return view;
  const search = buildSessionNavigationSearch(target);
  if (sameSessionSelection(view.search, search)) return view;
  const isHeld = liveViews.some(
    (other) =>
      other.id !== view.id &&
      sameOwner(other, view.workspace, view.kind) &&
      sameSessionSelection(other.search, search),
  );
  return !isHeld &&
    (!hasSelection(view.search, view.kind) || matchesResolvedSelection(view, search, target))
    ? { ...view, search }
    : view;
}

function resolveActiveView(
  views: SessionView[],
  activeId: string | null,
  { location, scope, hasOwner, createId }: SessionViewsInput,
  workspace: ActiveWorkspace,
  kind: SessionsPageKind,
  follow: (view: SessionView) => SessionView,
): SessionView {
  const params = new URLSearchParams(location.search);
  const candidates = views.filter((view) => sameOwner(view, workspace, kind));
  const active = candidates.find((view) => view.id === activeId);
  const activeView = views.find((view) => view.id === activeId);
  // A view whose task or chat has gone can still share a selection, so the active view wins.
  const exact = candidates.filter((view) => sameSessionSelection(view.search, location.search));
  const activeAddress = new URLSearchParams(active?.search);
  const requestedDraftId =
    kind === "workspace" ? params.get(WORKSPACE_SESSION_QUERY_KEYS.draft) : null;
  const activeViewDraftId =
    kind === "workspace" && activeView?.kind === "workspace"
      ? new URLSearchParams(activeView.search).get(WORKSPACE_SESSION_QUERY_KEYS.draft)
      : null;
  // Moving the active draft to another workspace reuses its view in place so the draft page and
  // sidebar selection do not unmount or flicker.
  const movesActiveDraft =
    exact.length === 0 &&
    activeView !== undefined &&
    requestedDraftId !== null &&
    activeViewDraftId === requestedDraftId;
  // The active view stays for an address that names no selection, or less than the view.
  const keepsActive =
    exact.length === 0 &&
    active !== undefined &&
    (!hasSelection(location.search, kind) || fitsAddress(active, params));
  // The active view takes an address that adds to an empty selection, to a task without a session,
  // or replaces a retired/missing workspace draft in place with its saved session or recovery draft.
  const replacesMissingDraft =
    kind === "workspace" &&
    active !== undefined &&
    activeAddress.has(WORKSPACE_SESSION_QUERY_KEYS.draft) &&
    !hasOwner(active) &&
    (params.has(WORKSPACE_SESSION_QUERY_KEYS.session) ||
      params.has(WORKSPACE_SESSION_QUERY_KEYS.draft));
  const growsActive =
    exact.length === 0 &&
    active !== undefined &&
    (!hasSelection(active.search, kind) ||
      replacesMissingDraft ||
      (kind === "task" &&
        activeAddress.get(TASK_SESSION_QUERY_KEYS.task) ===
          params.get(TASK_SESSION_QUERY_KEYS.task) &&
        !activeAddress.has(TASK_SESSION_QUERY_KEYS.session)));
  const previous =
    (active && exact.includes(active) ? active : exact[0]) ??
    (keepsActive || growsActive ? active : undefined) ??
    (movesActiveDraft ? activeView : undefined) ??
    // An address without a session goes back to the last view of its task.
    (kind !== "task" || params.has(TASK_SESSION_QUERY_KEYS.session)
      ? undefined
      : candidates.findLast(
          (view) =>
            new URLSearchParams(view.search).get(TASK_SESSION_QUERY_KEYS.task) ===
            params.get(TASK_SESSION_QUERY_KEYS.task),
        ));
  // Returning to a kept view with the same search, state, and hash only changes React Router's
  // random location.key (and route-intent writers may emit fresh structurally identical state
  // objects). Keep the view's existing LocationContext binding (scope[0]) and state reference so
  // warm switches do not re-render the kept page tree with an identical address.
  const canKeepLocationBinding =
    previous !== undefined &&
    previous.search === location.search &&
    sameLocationState(previous, location) &&
    (previous.hash ?? "") === (location.hash ?? "") &&
    previous.workspace === workspace &&
    previous.kind === kind &&
    previous.scope.length === scope.length &&
    previous.scope[0] !== undefined;
  const resolvedScope: SessionViewScope = canKeepLocationBinding
    ? [previous.scope[0]!, ...scope.slice(1)]
    : scope;
  const resolvedState = canKeepLocationBinding ? previous.state : location.state;
  // The view takes the address. `followPublished` then adds what the content shows past it.
  const baseView: SessionView = {
    id: previous?.id ?? createId(),
    search: location.search,
    state: resolvedState,
    kind,
    workspace,
    scope: resolvedScope,
  };
  if (location.hash !== undefined) {
    baseView.hash = location.hash;
  }
  const view = follow(baseView);
  return previous && sameView(previous, view) ? previous : view;
}

const locationStateRecordSchema = z.record(z.string(), z.json());

function parseLocationState(
  address: Pick<SessionViewAddress, "state">,
): { ok: true; value: JsonValue | null } | { ok: false } {
  if (address.state == null) return { ok: true, value: null };
  const parsed = locationStateRecordSchema.safeParse(address.state);
  if (!parsed.success) return { ok: false };
  return {
    ok: true,
    value: Object.keys(parsed.data).length === 0 ? null : parsed.data,
  };
}

function sameLocationState(
  left: Pick<SessionViewAddress, "state">,
  right: Pick<SessionViewAddress, "state">,
): boolean {
  if (Object.is(left.state, right.state)) return true;
  const parsedLeft = parseLocationState(left);
  if (!parsedLeft.ok) return false;
  const parsedRight = parseLocationState(right);
  if (!parsedRight.ok) return false;
  return jsonValuesEqual(parsedLeft.value, parsedRight.value);
}

function sameView(left: SessionView, right: SessionView): boolean {
  return (
    left.search === right.search &&
    left.state === right.state &&
    (left.hash ?? "") === (right.hash ?? "") &&
    left.workspace === right.workspace &&
    left.scope.every((binding, index) => binding === right.scope[index])
  );
}

function sameOwner(view: SessionView, workspace: ActiveWorkspace, kind: SessionsPageKind): boolean {
  return view.workspace.workspaceId === workspace.workspaceId && view.kind === kind;
}

/** The address names no part of the selection that differs from the view. */
function fitsAddress(view: SessionView, params: URLSearchParams): boolean {
  const address = new URLSearchParams(view.search);
  return SESSION_SELECTION_KEYS.every(
    (key) => !params.has(key) || params.get(key) === address.get(key),
  );
}

function hasSelection(search: string, kind: SessionsPageKind): boolean {
  const params = new URLSearchParams(search);
  if (kind === "task") return params.has(TASK_SESSION_QUERY_KEYS.task);
  return (
    params.has(WORKSPACE_SESSION_QUERY_KEYS.session) ||
    params.has(WORKSPACE_SESSION_QUERY_KEYS.draft)
  );
}

/** Either address can stay partial until the resolved session's URL write commits. */
function matchesResolvedSelection(
  view: SessionView,
  search: string,
  target: SessionNavigationTarget,
): boolean {
  if (
    view.kind !== "task" ||
    target.kind !== "task_session" ||
    target.workspaceId !== view.workspace.workspaceId
  )
    return false;
  const resolved = new URLSearchParams(buildSessionNavigationSearch(target));
  return [view.search, search].every((address) => {
    const params = new URLSearchParams(address);
    return (
      params.get(TASK_SESSION_QUERY_KEYS.task) === target.taskId &&
      [TASK_SESSION_QUERY_KEYS.session, TASK_SESSION_QUERY_KEYS.agent].every(
        (key) => !params.has(key) || params.get(key) === resolved.get(key),
      )
    );
  });
}
