import type { TaskWorktreeSummary } from "@openducktor/contracts";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useCallback, useMemo } from "react";
import type { SessionWorktreeIssue } from "./use-task-worktree-recovery";
import { taskWorktreeQueryKeys, taskWorktreeQueryOptions } from "../../queries/build-runtime";
import {
  type TaskGitContextMode,
  type TaskWorktreeStatus,
  buildQueryWorktreeError,
  resolveQueriedBuildWorktreePath,
} from "./task-worktree-paths";

export type TaskWorktreeState = {
  status: TaskWorktreeStatus;
  path: string | null;
  error: string | null;
  /** Reads the worktree again. Rejects when the read fails. */
  retry: () => Promise<void>;
  isResolving: boolean;
  shouldBlockDiffLoading: boolean;
};

export function useTaskWorktree({
  sessionIssue,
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
  sessionIssue?: SessionWorktreeIssue;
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
  const queries = useQueryClient();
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
    enabled: !sessionIssue && plan.queryEnabled && workspaceId !== null,
  });
  const lookup = sessionIssue
    ? {
        data: sessionIssue === "missing" ? null : undefined,
        error: sessionIssue instanceof Error ? sessionIssue : null,
        isFetching: sessionIssue === "checking",
      }
    : query;
  const read = readWorktree({
    plan,
    repoPath,
    taskId,
    contextMode,
    isEnabled,
    data: lookup.data,
    queryError: lookup.error,
    isFetching: lookup.isFetching,
  });
  const refetch = query.refetch;
  const retry = useCallback(async (): Promise<void> => {
    if (!plan.queryEnabled || repoPath === null || taskId === null || !workspaceId) return;
    if (sessionIssue) {
      return queries.refetchQueries(
        { queryKey: taskWorktreeQueryKeys.recovery({ workspaceId, taskId }), type: "active" },
        { throwOnError: true },
      );
    }
    const { data } = await refetch({ throwOnError: true });
    const { error } = resolveQueriedBuildWorktreePath({
      repoPath,
      taskId,
      queriedWorkingDirectory: data?.workingDirectory ?? null,
    });
    if (error) throw new Error(error);
  }, [plan.queryEnabled, refetch, repoPath, taskId, sessionIssue, queries, workspaceId]);
  const worktree = useMemo<TaskWorktreeState>(
    () => ({
      path: read.path,
      status: read.status,
      error: read.error,
      retry,
      isResolving: read.isResolving,
      shouldBlockDiffLoading: read.shouldBlockDiffLoading,
    }),
    [read.path, read.status, read.error, read.isResolving, read.shouldBlockDiffLoading, retry],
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
  // A new read of a task without a worktree keeps that state on the page.
  const isMissing = plan.queryEnabled && data !== undefined && path == null && error == null;
  const isResolving = plan.queryEnabled && isFetching && !isMissing;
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
