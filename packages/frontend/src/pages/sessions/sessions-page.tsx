import { taskHasSessionPage } from "@openducktor/workflows";
import { AlertTriangle, LoaderCircle } from "lucide-react";
import type { ReactElement } from "react";
import { Navigate, useNavigate, useSearchParams } from "react-router";
import { useTopLevelPageActive } from "@/components/layout/top-level-page-visibility";
import { Button } from "@/components/ui/button";
import {
  buildSessionsPageHref,
  parseSessionsPageKind,
  SESSIONS_QUERY_KEYS,
  TASK_SESSION_QUERY_KEYS,
} from "@/features/session-navigation/sessions-route";
import { useSessionPanelLayoutPruning } from "@/features/session-panels";
import { SessionViews, useSessionViews } from "./session-views";
import { previewSessionViewId } from "./session-view-resolution";
import { useActiveWorkspace } from "@/state/app-state-provider";
import { useTaskSnapshotContext } from "@openducktor/frontend-core/app-state/app-state-contexts";
import { buildKanbanWorkspaceHref } from "@/pages/kanban/kanban-task-link";
import { SessionsEmptyState } from "./sessions-empty-state";
import {
  isSessionsWorkspaceReady,
  useSessionsWorkspaceMatch,
} from "./use-sessions-workspace-match";

/**
 * One page for task sessions and workspace sessions.
 *
 * The address kind selects the content that owns the rest of the address, so the task and
 * workspace contents never write the same address at the same time.
 */
export function SessionsPage(): ReactElement {
  useSessionPanelLayoutPruning();
  const isPageActive = useTopLevelPageActive();
  const activeWorkspace = useActiveWorkspace();
  const { tasks } = useTaskSnapshotContext();
  const [searchParams] = useSearchParams();
  const kind = parseSessionsPageKind(searchParams.get(SESSIONS_QUERY_KEYS.kind));
  const sessionViews = useSessionViews({
    workspace: activeWorkspace,
    kind,
    isReady:
      isPageActive &&
      isSessionsWorkspaceReady(
        searchParams.get(SESSIONS_QUERY_KEYS.workspace),
        activeWorkspace?.workspaceId ?? null,
      ),
  });
  const workspaceMatch = useSessionsWorkspaceMatch(sessionViews.views, isPageActive);
  const previewId =
    isPageActive && workspaceMatch.kind === "pending"
      ? previewSessionViewId(sessionViews.views, `?${searchParams.toString()}`, kind)
      : null;

  if (!activeWorkspace) {
    return workspaceMatch.kind === "pending" ? (
      <SessionsStatus>Opening workspace…</SessionsStatus>
    ) : (
      <div className="flex h-full min-h-0 items-center justify-center bg-panel p-6 text-sm text-muted-foreground">
        No workspace is selected. Select a workspace in the workspace list to see its sessions.
      </div>
    );
  }
  if (isPageActive && kind === "task" && workspaceMatch.kind === "ready") {
    const taskId = searchParams.get(TASK_SESSION_QUERY_KEYS.task);
    if (tasks.some((task) => task.id === taskId && !taskHasSessionPage(task))) {
      return <Navigate to={buildKanbanWorkspaceHref(activeWorkspace.workspaceId)} replace />;
    }
  }
  return (
    <>
      {isPageActive ? (
        <SessionsPageOverlay
          workspaceMatch={workspaceMatch}
          activeWorkspace={activeWorkspace}
          kind={kind}
          previewId={previewId}
        />
      ) : null}
      <SessionViews {...sessionViews} previewId={previewId} />
    </>
  );
}

function SessionsPageOverlay({
  workspaceMatch,
  activeWorkspace,
  kind,
  previewId,
}: {
  workspaceMatch: ReturnType<typeof useSessionsWorkspaceMatch>;
  activeWorkspace: NonNullable<ReturnType<typeof useActiveWorkspace>>;
  kind: ReturnType<typeof parseSessionsPageKind>;
  previewId: string | null;
}): ReactElement | null {
  if (workspaceMatch.kind === "failed") {
    return (
      <SessionsWorkspaceUnavailable
        message={workspaceMatch.message}
        retry={workspaceMatch.retry}
        activeWorkspaceId={activeWorkspace.workspaceId}
      />
    );
  }
  if (workspaceMatch.kind === "pending") {
    // The preview is inert while its workspace opens, so screen readers hear the status.
    return previewId === null ? (
      <SessionsStatus>Opening workspace…</SessionsStatus>
    ) : (
      <p role="status" className="sr-only">
        Opening workspace…
      </p>
    );
  }
  if (kind === null) {
    return <SessionsEmptyState key={activeWorkspace.workspaceId} workspace={activeWorkspace} />;
  }
  return null;
}

function SessionsStatus({ children }: { children: string }): ReactElement {
  return (
    <div className="flex h-full min-h-0 items-center justify-center bg-panel p-6">
      <p
        className="fade-in-late flex items-center gap-2 text-sm text-muted-foreground"
        role="status"
      >
        <LoaderCircle className="size-4 animate-spin" aria-hidden="true" />
        {children}
      </p>
    </div>
  );
}

function SessionsWorkspaceUnavailable({
  message,
  retry,
  activeWorkspaceId,
}: {
  message: string;
  retry: (() => void) | null;
  activeWorkspaceId: string;
}): ReactElement {
  const navigate = useNavigate();
  return (
    <div className="flex h-full min-h-0 items-center justify-center bg-panel p-6">
      <div
        className="flex max-w-md flex-col gap-3 rounded-lg border border-border bg-card p-5 text-sm"
        role="alert"
      >
        <p className="flex items-center gap-2 font-medium text-foreground">
          <AlertTriangle className="size-4 text-warning-accent" aria-hidden="true" />
          This conversation is unavailable
        </p>
        <p className="text-muted-foreground">{message}</p>
        <div className="flex flex-wrap gap-2">
          {retry ? (
            <Button type="button" size="sm" variant="outline" onClick={retry}>
              Retry
            </Button>
          ) : null}
          <Button
            type="button"
            size="sm"
            variant="outline"
            onClick={() => navigate(buildSessionsPageHref(activeWorkspaceId, null))}
          >
            Show the current workspace
          </Button>
        </div>
      </div>
    </div>
  );
}
