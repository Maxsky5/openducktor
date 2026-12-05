import { type ResolvedTaskCard as TaskCard } from "@openducktor/workflows";
import {
  useAutoCloseFailures,
  useMergedTaskTargets,
} from "@openducktor/frontend-core/tasks/board/use-merged-task-targets";
import {
  DEFAULT_KANBAN_SETTINGS,
  type WorkspaceRecord,
  type WorkspaceRef,
} from "@openducktor/contracts";
import {
  TasksStateContext,
  useRequiredContext,
} from "@openducktor/frontend-core/app-state/app-state-contexts";
import { agentSessionQueryKeys } from "@openducktor/frontend-core/queries/agent-sessions";
import { repoTaskDataQueryOptions } from "@openducktor/frontend-core/queries/tasks";
import { useAgentSessionSummaries } from "@openducktor/frontend-core/sessions/session-store-hooks";
import {
  deriveActiveTaskSessionContextByTaskId,
  buildTaskSessionsByTaskId,
  getRequiredTaskActivityState,
} from "@openducktor/frontend-core/tasks/board/kanban-board-sessions";
import type {
  ActiveTaskSessionContext,
  KanbanTaskActivityState,
  KanbanTaskSession,
} from "@openducktor/frontend-core/tasks/board/kanban-task-activity";
import type { KanbanBoardFilterModel } from "@openducktor/frontend-core/tasks/board/use-kanban-board-filter-model";
import { useKanbanBoardColumns } from "@openducktor/frontend-core/tasks/board/use-kanban-board-columns";
import { useKanbanBoardTasks } from "@openducktor/frontend-core/tasks/board/use-kanban-board-data";
import { type QueryFilters, useQuery, useQueryClient } from "@tanstack/react-query";
import { useCallback, useMemo } from "react";
import { type BoardColumn, buildBoardColumns } from "./board-columns";
import { resolveTaskBoardState, type TaskBoardState } from "./task-board-state";

export const failedActiveSessionListFilters = (scope: WorkspaceRef) =>
  ({
    queryKey: agentSessionQueryKeys.repoLists(scope),
    type: "active",
    exact: false,
    predicate: ({ state }) => state.status === "error",
  }) satisfies QueryFilters;

const EMPTY_SESSIONS: KanbanTaskSession[] = [];

/** The session data of one card. Each card reads only its own entries. */
export type BoardSessionLookup = {
  sessionsOf: (taskId: string) => KanbanTaskSession[];
  activeContextOf: (taskId: string) => ActiveTaskSessionContext | undefined;
  activityOf: (taskId: string) => KanbanTaskActivityState;
  /** The target that the task branch is merged into. The card then proposes Close Task. */
  mergedTargetOf: (taskId: string) => string | undefined;
  /** Why the pull request sync could not close the task. */
  autoCloseFailureOf: (taskId: string) => string | undefined;
};

export type TaskBoard = {
  state: TaskBoardState;
  /** All tasks of the workspace that the host returns, before the search and filters. */
  allTasks: TaskCard[];
  /** The tasks that the search and filters keep. */
  matchingTasks: TaskCard[];
  columns: BoardColumn[];
  filter: KanbanBoardFilterModel;
  sessions: BoardSessionLookup;
  refresh: () => Promise<void>;
};

/**
 * The board of the selected workspace: the task list that the task stream keeps current, the host
 * Kanban settings, the search and filters, and the live sessions of each task. It reads
 * the board data with the desktop rules.
 */
export function useTaskBoard(workspace: WorkspaceRecord): TaskBoard {
  const queryClient = useQueryClient();
  const { refreshTasks } = useRequiredContext(TasksStateContext, "useTaskBoard");
  const { workspaceId, repoPath } = workspace;
  const board = useKanbanBoardTasks({
    workspaceId,
    repoPath,
  });
  const { settingsQuery, filter, matchingTasks } = board;
  const { refetch: refetchSettings } = settingsQuery;
  // Observe the task list read of the task owner without starting another read.
  const taskRead = useQuery({
    ...repoTaskDataQueryOptions({
      workspaceId: workspace.workspaceId,
      repoPath: workspace.repoPath,
    }),
    enabled: false,
  });

  const mergedTargetByTaskId = useMergedTaskTargets(
    { workspaceId: workspace.workspaceId, repoPath: workspace.repoPath },
    board.kanbanTasks,
  );
  const autoCloseFailureByTaskId = useAutoCloseFailures(
    { workspaceId: workspace.workspaceId, repoPath: workspace.repoPath },
    board.kanbanTasks,
  );
  const allSummaries = useAgentSessionSummaries();
  const summaries = useMemo(
    () => allSummaries.filter((summary) => summary.workspaceId === workspace.workspaceId),
    [allSummaries, workspace.workspaceId],
  );
  const taskSessionsByTaskId = useMemo(() => buildTaskSessionsByTaskId(summaries), [summaries]);
  const activeContextByTaskId = useMemo(
    () => deriveActiveTaskSessionContextByTaskId(taskSessionsByTaskId),
    [taskSessionsByTaskId],
  );
  const { columns: kanbanColumns, taskActivityStateByTaskId } = useKanbanBoardColumns(
    board.kanbanTasks,
    taskSessionsByTaskId,
    board.boardDefinition,
  );

  const doneVisibleDays =
    settingsQuery.data?.kanban.doneVisibleDays ?? DEFAULT_KANBAN_SETTINGS.doneVisibleDays;
  const columns = useMemo(
    () =>
      buildBoardColumns({
        columns: kanbanColumns,
        matchingTasks: filter.isActive ? matchingTasks : undefined,
        creationStateId: board.creationStateId,
        emptyColumnDisplay: board.emptyColumnDisplay,
        doneVisibleDays,
      }),
    [
      board.creationStateId,
      board.emptyColumnDisplay,
      doneVisibleDays,
      filter.isActive,
      kanbanColumns,
      matchingTasks,
    ],
  );

  const sessions = useMemo<BoardSessionLookup>(
    () => ({
      sessionsOf: (taskId) => taskSessionsByTaskId.get(taskId) ?? EMPTY_SESSIONS,
      activeContextOf: (taskId) => activeContextByTaskId.get(taskId),
      activityOf: (taskId) => getRequiredTaskActivityState(taskActivityStateByTaskId, taskId),
      mergedTargetOf: (taskId) => mergedTargetByTaskId.get(taskId),
      autoCloseFailureOf: (taskId) => autoCloseFailureByTaskId.get(taskId),
    }),
    [
      mergedTargetByTaskId,
      autoCloseFailureByTaskId,
      activeContextByTaskId,
      taskActivityStateByTaskId,
      taskSessionsByTaskId,
    ],
  );

  const state = resolveTaskBoardState({
    settingsError: board.workflowError ?? settingsQuery.error,
    taskReadError: taskRead.error,
    taskCount: board.kanbanTasks.length,
    isLoadingTasks: board.isLoadingTasks,
  });

  const refresh = useCallback(async () => {
    await Promise.all([refreshTasks(), refetchSettings()]);
    await queryClient.refetchQueries(failedActiveSessionListFilters({ workspaceId, repoPath }));
  }, [queryClient, refreshTasks, refetchSettings, repoPath, workspaceId]);

  return {
    state,
    allTasks: board.kanbanTasks,
    matchingTasks,
    columns,
    filter,
    sessions,
    refresh,
  };
}
