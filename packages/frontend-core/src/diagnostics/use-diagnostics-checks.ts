import type { GitCheck, PathCheck, TaskStoreCheck, WorkspaceRef } from "@openducktor/contracts";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useCallback, useMemo, useState } from "react";
import type { ScheduleTask } from "../lib/scheduling";
import {
  classifyDiagnosticsQueryError,
  gitCheckQueryOptions,
  loadTaskStoreCheck,
  pathCheckQueryOptions,
  refreshPathAndGitChecks,
  taskStoreCheckQueryOptionsOrSkip,
} from "../queries/checks";
import type { ObservedCheck } from "../types/diagnostics";
import type { ActiveWorkspace } from "../types/session-slices";
import { hasTaskBoard } from "../workspaces/workspace-functions";

export type UseDiagnosticsChecksArgs = {
  activeWorkspace: ActiveWorkspace | null;
  runnerId: string | null;
  refreshHostRuntimeStatus: () => Promise<void>;
  scheduleTask?: ScheduleTask | undefined;
};

export type DiagnosticsChecks = {
  pathCheck: ObservedCheck<PathCheck>;
  gitCheck: ObservedCheck<GitCheck>;
  /** The workspace that `taskStoreCheck` describes. */
  checksWorkspaceId: string | null;
  taskStoreCheck: ObservedCheck<TaskStoreCheck>;
  isRefreshingChecks: boolean;
  refreshTaskStoreCheckForRepo: (scope: WorkspaceRef, force?: boolean) => Promise<TaskStoreCheck>;
  /** Read the host runtime status, PATH, Git, and the task store of the workspace again. */
  refreshChecks: () => Promise<void>;
};

/** The host checks that diagnostics show: PATH, Git, and the task store of the workspace. */
export function useDiagnosticsChecks({
  activeWorkspace,
  runnerId,
  refreshHostRuntimeStatus,
  scheduleTask,
}: UseDiagnosticsChecksArgs): DiagnosticsChecks {
  const activeWorkspaceId = activeWorkspace?.workspaceId ?? null;
  // No project has no tasks, so its task store check tells the user nothing.
  const checksTaskStore = activeWorkspace !== null && hasTaskBoard(activeWorkspace);
  const queryClient = useQueryClient();
  const [isRefreshingChecks, setIsRefreshingChecks] = useState(false);
  const pathCheckQuery = useQuery(pathCheckQueryOptions(runnerId, false, scheduleTask));
  const gitCheckQuery = useQuery(gitCheckQueryOptions(runnerId, scheduleTask));
  const taskStoreCheckQuery = useQuery(
    taskStoreCheckQueryOptionsOrSkip(
      checksTaskStore && activeWorkspaceId ? { workspaceId: activeWorkspaceId } : null,
      scheduleTask,
    ),
  );

  const refreshTaskStoreCheckForRepo = useCallback(
    (scope: WorkspaceRef, force = false): Promise<TaskStoreCheck> =>
      loadTaskStoreCheck(queryClient, scope, scheduleTask, force),
    [queryClient, scheduleTask],
  );

  const refreshChecks = useCallback(async (): Promise<void> => {
    setIsRefreshingChecks(true);
    try {
      const checks: Promise<void | TaskStoreCheck>[] = [
        refreshHostRuntimeStatus(),
        ...(runnerId ? [refreshPathAndGitChecks(queryClient, runnerId, scheduleTask)] : []),
      ];
      if (checksTaskStore && activeWorkspaceId) {
        checks.push(refreshTaskStoreCheckForRepo({ workspaceId: activeWorkspaceId }, true));
      }
      await Promise.allSettled(checks);
    } finally {
      setIsRefreshingChecks(false);
    }
  }, [
    activeWorkspaceId,
    checksTaskStore,
    runnerId,
    refreshHostRuntimeStatus,
    queryClient,
    scheduleTask,
    refreshTaskStoreCheckForRepo,
  ]);

  const pathCheckState = useMemo(
    () => toObservedCheck(pathCheckQuery.data, pathCheckQuery.dataUpdatedAt, pathCheckQuery.error),
    [pathCheckQuery.data, pathCheckQuery.dataUpdatedAt, pathCheckQuery.error],
  );
  const gitCheckState = useMemo(
    () => toObservedCheck(gitCheckQuery.data, gitCheckQuery.dataUpdatedAt, gitCheckQuery.error),
    [gitCheckQuery.data, gitCheckQuery.dataUpdatedAt, gitCheckQuery.error],
  );
  const taskStoreCheckState = useMemo(
    () =>
      toObservedCheck(
        taskStoreCheckQuery.data,
        taskStoreCheckQuery.dataUpdatedAt,
        taskStoreCheckQuery.error,
      ),
    [taskStoreCheckQuery.data, taskStoreCheckQuery.dataUpdatedAt, taskStoreCheckQuery.error],
  );

  return {
    pathCheck: pathCheckState,
    gitCheck: gitCheckState,
    checksWorkspaceId: activeWorkspaceId,
    taskStoreCheck: taskStoreCheckState,
    isRefreshingChecks,
    refreshTaskStoreCheckForRepo,
    refreshChecks,
  };
}

const toObservedCheck = <T>(
  data: T | undefined,
  dataUpdatedAt: number,
  error: Error | null,
): ObservedCheck<T> => {
  const failure = error ? classifyDiagnosticsQueryError(error) : null;
  return {
    data: data ?? null,
    error: failure?.message ?? null,
    failureKind: failure?.failureKind ?? null,
    observedAt: data === undefined ? null : new Date(dataUpdatedAt).toISOString(),
  };
};
