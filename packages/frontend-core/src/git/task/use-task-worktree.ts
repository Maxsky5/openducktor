import type { TaskWorktreeSummary } from "@openducktor/contracts";
import { useQuery } from "@tanstack/react-query";
import { useCallback, useMemo } from "react";
import { taskWorktreeQueryOptions } from "../../queries/build-runtime";
import {
  type TaskGitContextMode,
  type TaskWorktreeStatus,
  buildQueryWorktreeError,
  resolveQueriedBuildWorktreePath,
} from "./task-worktree-paths";

export type TaskWorktreeState = {
  path: string | null;
  status: TaskWorktreeStatus;
  error: string | null;
  /** Reads the worktree again. Rejects when the read fails. */
  retry: () => Promise<void>;
  isResolving: boolean;
  /** True while a read runs, also when the last read found no worktree. */
  isReading: boolean;
  shouldBlockDiffLoading: boolean;
  resolutionTaskId: string | null;
};

const EMPTY_ASYNC_RETRY = async (): Promise<void> => {};

export function useTaskWorktree({
  workspaceId,
  repoPath,
  taskId,
  contextMode,
  sessionWorktreePath,
  isEnabled,
  resolveWorktree,
  hasSelectedTask,
  taskWorktreeVersion,
}: {
  workspaceId: string | null;
  repoPath: string | null;
  taskId: string | null;
  contextMode: TaskGitContextMode;
  sessionWorktreePath: string | null;
  isEnabled: boolean;
  resolveWorktree: boolean;
  hasSelectedTask: boolean;
  taskWorktreeVersion: string | null;
}) {
  const plan = planQuery({
    repoPath,
    taskId,
    contextMode,
    sessionWorktreePath,
    isEnabled,
    resolveWorktree,
    hasSelectedTask,
  });
  const query = useQuery({
    ...taskWorktreeQueryOptions({
      workspaceId: workspaceId ?? "disabled",
      taskId: taskId ?? "",
      taskVersion: plan.shouldQuery ? taskWorktreeVersion : null,
    }),
    enabled: plan.queryEnabled && workspaceId !== null,
  });
  const read = readWorktree({
    plan,
    repoPath,
    taskId,
    contextMode,
    isEnabled,
    data: query.data,
    queryError: query.error,
    isFetching: query.isFetching,
  });
  const refetch = query.refetch;
  const retry = useCallback(async (): Promise<void> => {
    if (!plan.queryEnabled || repoPath === null || taskId === null) return;
    const { data } = await refetch({ throwOnError: true });
    const { error } = resolveQueriedBuildWorktreePath({
      repoPath,
      taskId,
      queriedWorkingDirectory: data?.workingDirectory ?? null,
    });
    if (error) throw new Error(error);
  }, [plan.queryEnabled, refetch, repoPath, taskId]);
  const worktree = useMemo<TaskWorktreeState>(
    () => ({
      path: read.path,
      status: read.status,
      error: read.error,
      retry: plan.queryEnabled ? retry : EMPTY_ASYNC_RETRY,
      isResolving: read.isResolving,
      isReading: read.isReading,
      shouldBlockDiffLoading: read.shouldBlockDiffLoading,
      resolutionTaskId: plan.queryEnabled ? taskId : null,
    }),
    [
      read.path,
      read.status,
      read.error,
      read.isResolving,
      read.isReading,
      read.shouldBlockDiffLoading,
      plan.queryEnabled,
      retry,
      taskId,
    ],
  );
  return {
    worktree,
    queriedPath: read.queriedPath,
  };
}

function planQuery({
  repoPath,
  taskId,
  contextMode,
  sessionWorktreePath,
  isEnabled,
  resolveWorktree,
  hasSelectedTask,
}: {
  repoPath: string | null;
  taskId: string | null;
  contextMode: TaskGitContextMode;
  sessionWorktreePath: string | null;
  isEnabled: boolean;
  resolveWorktree: boolean;
  hasSelectedTask: boolean;
}) {
  const directPath = repoPath != null ? sessionWorktreePath : null;
  const shouldQuery =
    contextMode === "worktree" && repoPath != null && taskId != null && directPath == null;
  const isResolutionEnabled = (isEnabled || resolveWorktree) && hasSelectedTask;
  return {
    directPath,
    shouldQuery,
    isResolutionEnabled,
    queryEnabled: isResolutionEnabled && shouldQuery,
  };
}

function readWorktree({
  plan,
  repoPath,
  taskId,
  contextMode,
  isEnabled,
  data,
  queryError,
  isFetching,
}: {
  plan: ReturnType<typeof planQuery>;
  repoPath: string | null;
  taskId: string | null;
  contextMode: TaskGitContextMode;
  isEnabled: boolean;
  data: TaskWorktreeSummary | null | undefined;
  queryError: Error | null;
  isFetching: boolean;
}) {
  const queried =
    plan.shouldQuery && repoPath != null && taskId != null && data !== undefined
      ? resolveQueriedBuildWorktreePath({
          repoPath,
          taskId,
          queriedWorkingDirectory: data?.workingDirectory ?? null,
        })
      : { path: null, error: null };
  const error =
    (plan.queryEnabled && taskId != null && queryError
      ? buildQueryWorktreeError(taskId, queryError)
      : null) ?? queried.error;
  const path = contextMode === "worktree" ? (plan.directPath ?? queried.path) : null;
  const isReading = plan.queryEnabled && isFetching;
  // A new read of a task without a worktree keeps that state on the page.
  const isMissing = plan.queryEnabled && data !== undefined && path == null && error == null;
  const isResolving = isReading && !isMissing;
  const status = resolveStatus({
    isEnabled: plan.isResolutionEnabled,
    contextMode,
    path,
    isResolving,
    isMissing,
    error,
  });
  const shouldBlockDiffLoading =
    !isEnabled ||
    (contextMode === "worktree" && plan.queryEnabled && (error != null || path == null));
  return {
    queriedPath: queried.path,
    error,
    path,
    isReading,
    isResolving,
    status,
    shouldBlockDiffLoading,
  };
}

function resolveStatus({
  isEnabled,
  contextMode,
  path,
  isResolving,
  isMissing,
  error,
}: {
  isEnabled: boolean;
  contextMode: TaskGitContextMode;
  path: string | null;
  isResolving: boolean;
  isMissing: boolean;
  error: string | null;
}): TaskWorktreeStatus {
  if (!isEnabled || contextMode === "repository") return "idle";
  if (path != null) return "resolved";
  if (isResolving) return "resolving";
  if (error != null) return "failed";
  if (isMissing) return "missing";
  return "idle";
}
