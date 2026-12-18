import { DEFAULT_KANBAN_SETTINGS } from "@openducktor/contracts";
import { useCallback, useEffect, useRef } from "react";
import { toast } from "sonner";
import type { TaskWorkflowActions } from "@openducktor/frontend-core/tasks/workflow/task-workflow-actions-context";
import { TASK_SESSION_HISTORY_ERROR_TOAST_ID } from "@/features/task-workflow/use-task-details-historical-sessions";
import { errorMessage } from "@openducktor/frontend-core/lib/errors";
import { useChecksState, useTasksState, useWorkspaceState } from "@/state";
import { isKanbanTaskCreationDisabled } from "@openducktor/frontend-core/tasks/board/task-creation-availability";
import { useKanbanTaskCardView } from "@/state/mutations/use-kanban-task-card-view";
import { showsHorizontalScrollbars } from "@/lib/horizontal-scrollbars";
import {
  useAutoCloseFailures,
  useMergedTaskTargets,
} from "@openducktor/frontend-core/tasks/board/use-merged-task-targets";
import type { KanbanPageModels } from "./kanban-page-model-types";
import { useKanbanBoardData } from "@openducktor/frontend-core/tasks/board/use-kanban-board-data";
import { useKanbanBoardModel } from "./use-kanban-board-model";
import type { CloseTaskOptions } from "@openducktor/frontend-core/types/task-close";

type UseKanbanPageModelsArgs = {
  onOpenDetails: (taskId: string) => void;
  onOpenKanbanSettings?: (() => void) | undefined;
  actions: TaskWorkflowActions;
};

export function useKanbanPageModels({
  onOpenDetails,
  onOpenKanbanSettings,
  actions,
}: UseKanbanPageModelsArgs): KanbanPageModels {
  const { activeWorkspace, isSwitchingWorkspace } = useWorkspaceState();
  const { taskStoreCheck } = useChecksState();
  const activeWorkspaceId = activeWorkspace?.workspaceId ?? null;
  const {
    refreshTasks,
    linkMergedPullRequest,
    cancelLinkMergedPullRequest,
    linkingMergedPullRequestTaskId,
    pendingMergedPullRequest,
  } = useTasksState();
  const reportedSettingsErrorRef = useRef<string | null>(null);
  const board = useKanbanBoardData({ workspaceId: activeWorkspaceId });
  const { settingsQuery: settingsSnapshotQuery, filter } = board;
  const taskCardViewState = useKanbanTaskCardView();
  const horizontalScrollbarVisibility =
    settingsSnapshotQuery.data?.appearance.horizontalScrollbarVisibility;
  useEffect(() => {
    if (!settingsSnapshotQuery.isError && !board.workflowError) {
      reportedSettingsErrorRef.current = null;
      return;
    }

    const description = errorMessage(board.workflowError ?? settingsSnapshotQuery.error);
    if (reportedSettingsErrorRef.current === description) {
      return;
    }

    reportedSettingsErrorRef.current = description;
    toast.error("Failed to load Kanban settings", {
      description,
    });
  }, [board.workflowError, settingsSnapshotQuery.error, settingsSnapshotQuery.isError]);
  const showHorizontalScrollbars =
    activeWorkspaceId !== null && !settingsSnapshotQuery.isPending && !settingsSnapshotQuery.isError
      ? showsHorizontalScrollbars(horizontalScrollbarVisibility)
      : null;

  const historicalSessionsError = board.historicalSessionsError ?? undefined;
  const reportedHistoricalSessionsErrorRef = useRef<string | null>(null);
  useEffect(() => {
    if (!historicalSessionsError) {
      reportedHistoricalSessionsErrorRef.current = null;
      return;
    }

    const description = errorMessage(historicalSessionsError);
    if (reportedHistoricalSessionsErrorRef.current === description) {
      return;
    }

    reportedHistoricalSessionsErrorRef.current = description;
    toast.error("Failed to load task session history", {
      id: TASK_SESSION_HISTORY_ERROR_TOAST_ID,
      description,
    });
  }, [historicalSessionsError]);
  const isLoadingKanbanTasks = board.isLoadingTasks;

  const onRefreshTasks = useCallback((): void => {
    void refreshTasks();
  }, [refreshTasks]);
  const { onCreateTask: openCreateTask } = actions;
  const onCreateTask = useCallback((): void => {
    openCreateTask();
  }, [openCreateTask]);
  const isTaskCreationDisabled = isKanbanTaskCreationDisabled(activeWorkspace, taskStoreCheck);
  const mergedTargetByTaskId = useMergedTaskTargets(activeWorkspace, board.kanbanTasks);
  const autoCloseFailureByTaskId = useAutoCloseFailures(activeWorkspace, board.kanbanTasks);

  const content = useKanbanBoardModel({
    workspaceId: activeWorkspaceId,
    boardDefinition: board.boardDefinition,
    loadError: board.workflowError ? errorMessage(board.workflowError) : null,
    isLoadingTasks: isLoadingKanbanTasks,
    isSwitchingWorkspace,
    emptyColumnDisplay: board.emptyColumnDisplay,
    taskCardView: taskCardViewState.taskCardView ?? DEFAULT_KANBAN_SETTINGS.taskCardView,
    showHorizontalScrollbars,
    tasks: board.matchingTasks,
    mixedBoard: board.mixedBoard,
    hasLoadedTasks: board.kanbanTasks.length > 0,
    filter,
    historicalSessionsByTaskId: board.historicalSessionsByTaskId,
    mergedTargetByTaskId,
    autoCloseFailureByTaskId,
    pendingState: actions.kanbanPendingState,
    taskSessionsByTaskId: actions.taskSessionsByTaskId,
    activeTaskSessionContextByTaskId: actions.activeTaskSessionContextByTaskId,
    onOpenDetails,
    onCreateTask,
    isTaskCreationDisabled,
    onOpenKanbanSettings,
  });
  return {
    header: {
      isLoadingTasks: isLoadingKanbanTasks,
      isSwitchingWorkspace,
      taskCardView: taskCardViewState.taskCardView,
      isTaskCardViewPending: taskCardViewState.isPending,
      onTaskCardViewChange: taskCardViewState.changeTaskCardView,
      onRefreshTasks,
      filter,
    },
    content,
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
