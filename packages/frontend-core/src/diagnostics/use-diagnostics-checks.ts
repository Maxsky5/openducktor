import type { GitCheck, PathCheck, TaskStoreCheck, WorkspaceRef } from "@openducktor/contracts";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useCallback, useMemo, useState } from "react";
import type { ScheduleTask } from "../lib/scheduling";
import {
  type ChecksQueryDependencies,
  classifyDiagnosticsQueryError,
  gitCheckQueryOptions,
  loadTaskStoreCheck,
  pathCheckQueryOptions,
  refreshPathAndGitChecks,
  taskStoreCheckQueryOptions,
} from "../queries/checks";
import type { ObservedCheck } from "../types/diagnostics";
import type { ActiveWorkspace } from "../types/session-slices";

export type UseDiagnosticsChecksArgs = {
  activeWorkspace: ActiveWorkspace | null;
  runnerId: string | null;
  refreshHostRuntimeStatus: () => Promise<void>;
  pathCheck?: ChecksQueryDependencies["pathCheck"] | undefined;
  gitCheck?: ChecksQueryDependencies["gitCheck"] | undefined;
  taskStoreCheck?: ChecksQueryDependencies["taskStoreCheck"] | undefined;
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
  pathCheck,
  gitCheck,
  taskStoreCheck,
  scheduleTask,
}: UseDiagnosticsChecksArgs): DiagnosticsChecks {
  const activeWorkspaceId = activeWorkspace?.workspaceId ?? null;
  const queryClient = useQueryClient();
  const [isRefreshingChecks, setIsRefreshingChecks] = useState(false);
  const pathCheckQuery = useQuery(pathCheckQueryOptions(runnerId, false, pathCheck, scheduleTask));
  const gitCheckQuery = useQuery(gitCheckQueryOptions(runnerId, gitCheck, scheduleTask));
  const taskStoreCheckQuery = useQuery({
    ...taskStoreCheckQueryOptions(
      { workspaceId: activeWorkspaceId ?? "__disabled__" },
      taskStoreCheck,
      scheduleTask,
    ),
    enabled: activeWorkspaceId !== null,
  });

  const refreshTaskStoreCheckForRepo = useCallback(
    (scope: WorkspaceRef, force = false): Promise<TaskStoreCheck> =>
      loadTaskStoreCheck(queryClient, scope, taskStoreCheck, scheduleTask, force),
    [taskStoreCheck, queryClient, scheduleTask],
  );

  const refreshChecks = useCallback(async (): Promise<void> => {
    setIsRefreshingChecks(true);
    try {
      const checks: Promise<void | TaskStoreCheck>[] = [
        refreshHostRuntimeStatus(),
        ...(runnerId
          ? [refreshPathAndGitChecks(queryClient, runnerId, pathCheck, gitCheck, scheduleTask)]
          : []),
      ];
      if (activeWorkspaceId !== null) {
        checks.push(refreshTaskStoreCheckForRepo({ workspaceId: activeWorkspaceId }, true));
      }
      await Promise.allSettled(checks);
    } finally {
      setIsRefreshingChecks(false);
    }
  }, [
    activeWorkspaceId,
    runnerId,
    refreshHostRuntimeStatus,
    queryClient,
    pathCheck,
    gitCheck,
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
  const taskStoreCheckState = useMemo((): ObservedCheck<TaskStoreCheck> => {
    const check = toObservedCheck(
      taskStoreCheckQuery.data,
      taskStoreCheckQuery.dataUpdatedAt,
      taskStoreCheckQuery.error,
    );
    return activeWorkspaceId === null ? { ...check, data: null } : check;
  }, [
    activeWorkspaceId,
    taskStoreCheckQuery.data,
    taskStoreCheckQuery.dataUpdatedAt,
    taskStoreCheckQuery.error,
  ]);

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
