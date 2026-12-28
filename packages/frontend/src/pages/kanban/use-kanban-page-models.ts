import { DEFAULT_KANBAN_SETTINGS } from "@openducktor/contracts";
import { useEffect } from "react";
import { toast } from "sonner";
import type { TaskWorkflowActions } from "@openducktor/frontend-core/tasks/workflow/task-workflow-actions-context";
import { TASK_SESSION_HISTORY_ERROR_TOAST_ID } from "@/features/task-workflow/use-task-details-historical-sessions";
import { errorMessage } from "@openducktor/frontend-core/lib/errors";
import { useTasksState, useWorkspaceState } from "@/state";
import { useKanbanTaskCardView } from "@/state/mutations/use-kanban-task-card-view";
import { showsHorizontalScrollbars } from "@/lib/horizontal-scrollbars";
import {
  useAutoCloseFailures,
  useMergedTaskTargets,
} from "@openducktor/frontend-core/tasks/board/use-merged-task-targets";
import type { KanbanPageModels } from "./kanban-page-model-types";
import { useKanbanBoardData } from "@openducktor/frontend-core/tasks/board/use-kanban-board-data";
import { useKanbanBoardColumns } from "@openducktor/frontend-core/tasks/board/use-kanban-board-columns";
import type { CloseTaskOptions } from "@openducktor/frontend-core/types/task-close";

export function useKanbanPageModels(actions: TaskWorkflowActions): KanbanPageModels {
  const { activeWorkspace, isSwitchingWorkspace } = useWorkspaceState();
  const activeWorkspaceId = activeWorkspace?.workspaceId ?? null;
  const {
    refreshTasks,
    linkMergedPullRequest,
    cancelLinkMergedPullRequest,
    linkingMergedPullRequestTaskId,
    pendingMergedPullRequest,
  } = useTasksState();
  const board = useKanbanBoardData({ workspaceId: activeWorkspaceId });
  const { settingsQuery: settingsSnapshotQuery, filter } = board;
  const taskCardViewState = useKanbanTaskCardView();
  const horizontalScrollbarVisibility =
    settingsSnapshotQuery.data?.appearance.horizontalScrollbarVisibility;
  const settingsError = board.workflowError ?? settingsSnapshotQuery.error;
  const settingsErrorText = settingsError ? errorMessage(settingsError) : null;
  useEffect(() => {
    if (settingsErrorText !== null) {
      toast.error("Failed to load Kanban settings", { description: settingsErrorText });
    }
  }, [settingsErrorText]);
  const showHorizontalScrollbars =
    activeWorkspaceId !== null && !settingsSnapshotQuery.isPending && !settingsSnapshotQuery.isError
      ? showsHorizontalScrollbars(horizontalScrollbarVisibility)
      : null;

  const historyErrorText = board.historicalSessionsError
    ? errorMessage(board.historicalSessionsError)
    : null;
  useEffect(() => {
    if (historyErrorText !== null) {
      toast.error("Failed to load task session history", {
        id: TASK_SESSION_HISTORY_ERROR_TOAST_ID,
        description: historyErrorText,
      });
    }
  }, [historyErrorText]);

  const mergedTargetByTaskId = useMergedTaskTargets(activeWorkspace, board.kanbanTasks);
  const autoCloseFailureByTaskId = useAutoCloseFailures(activeWorkspace, board.kanbanTasks);

  const { columns, taskActivityStateByTaskId } = useKanbanBoardColumns(
    board.matchingTasks,
    actions.taskSessionsByTaskId,
    board.boardDefinition,
  );

  return {
    header: {
      isLoadingTasks: board.isLoadingTasks,
      isSwitchingWorkspace,
      taskCardView: taskCardViewState.taskCardView,
      isTaskCardViewPending: taskCardViewState.isPending,
      onTaskCardViewChange: taskCardViewState.changeTaskCardView,
      onRefreshTasks: () => void refreshTasks(),
      filter,
    },
    content: {
      workspaceId: activeWorkspaceId,
      loadError: board.workflowError ? errorMessage(board.workflowError) : null,
      isLoadingTasks: board.isLoadingTasks,
      isSwitchingWorkspace,
      emptyColumnDisplay: board.emptyColumnDisplay,
      taskCardView: taskCardViewState.taskCardView ?? DEFAULT_KANBAN_SETTINGS.taskCardView,
      pendingState: actions.kanbanPendingState,
      showHorizontalScrollbars,
      columns,
      mixedBoard: board.mixedBoard,
      hasLoadedTasks: board.kanbanTasks.length > 0,
      filter,
      taskSessionsByTaskId: actions.taskSessionsByTaskId,
      historicalSessionsByTaskId: board.historicalSessionsByTaskId,
      mergedTargetByTaskId,
      autoCloseFailureByTaskId,
      activeTaskSessionContextByTaskId: actions.activeTaskSessionContextByTaskId,
      taskActivityStateByTaskId,
      onOpenDetails: actions.onOpenTaskDetails,
    },
    activeWorkspace,
    mergedPullRequestModal: pendingMergedPullRequest
      ? {
          ...pendingMergedPullRequest,
          isLinking: pendingMergedPullRequest.taskId === linkingMergedPullRequestTaskId,
          onCancel: cancelLinkMergedPullRequest,
          onConfirm: (options: CloseTaskOptions) => {
            void linkMergedPullRequest(options);
          },
        }
      : null,
  };
}
