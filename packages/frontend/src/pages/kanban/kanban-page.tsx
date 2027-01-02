import { type ReactElement, useEffect } from "react";
import { Navigate, useSearchParams } from "react-router";
import { MergedPullRequestConfirmDialog } from "@/components/features/pull-requests/merged-pull-request-confirm-dialog";
import { useRequiredTaskWorkflowActions } from "@openducktor/frontend-core/tasks/workflow/task-workflow-actions-context";
import { hasTaskBoard } from "@openducktor/frontend-core/workspaces/workspace-functions";
import { buildSessionsPageHref } from "@/features/session-navigation/sessions-route";
import { useActiveWorkspace } from "@/state/app-state-provider";
import { useEndStartupSplashWhenRead } from "@/startup-splash/use-end-startup-splash-when-read";
import { KANBAN_TASK_QUERY_KEY } from "./kanban-task-link";
import { KanbanPageContent } from "./kanban-page-content";
import { KanbanPageHeader } from "./kanban-page-header";
import { useKanbanPageModels } from "./use-kanban-page-models";

/** The board of the active workspace. A workspace without a board opens its sessions instead. */
export function KanbanPage(): ReactElement {
  const workspace = useActiveWorkspace();
  return workspace && !hasTaskBoard(workspace) ? (
    <Navigate to={buildSessionsPageHref(workspace.workspaceId, "workspace")} replace />
  ) : (
    <KanbanBoardPage />
  );
}

function KanbanBoardPage(): ReactElement {
  const [searchParams, setSearchParams] = useSearchParams();
  const actions = useRequiredTaskWorkflowActions();
  const { onOpenTaskDetails } = actions;
  const models = useKanbanPageModels(actions);
  useEndStartupSplashWhenRead(models.activeWorkspace === null || models.content.isLoadingTasks);
  const requestedTaskId = searchParams.get(KANBAN_TASK_QUERY_KEY);
  useEffect(() => {
    if (!requestedTaskId) return;
    onOpenTaskDetails(requestedTaskId);
    const next = new URLSearchParams(searchParams);
    next.delete(KANBAN_TASK_QUERY_KEY);
    setSearchParams(next, { replace: true });
  }, [onOpenTaskDetails, requestedTaskId, searchParams, setSearchParams]);

  return (
    <div className="flex h-full min-h-full min-w-0 flex-col gap-4 py-4 pl-4">
      <KanbanPageHeader model={models.header} />
      <KanbanPageContent model={models.content} />
      {models.mergedPullRequestModal ? (
        <MergedPullRequestConfirmDialog
          key={models.mergedPullRequestModal.taskId}
          {...models.mergedPullRequestModal}
        />
      ) : null}
    </div>
  );
}
