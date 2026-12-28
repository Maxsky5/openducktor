import { workspaceScopeValue } from "./workspace-scope";
import type { GitCheck, PathCheck, TaskStoreCheck, WorkspaceRef } from "@openducktor/contracts";
import { type QueryClient, type QueryKey, queryOptions, skipToken } from "@tanstack/react-query";
import { waitWithAbort } from "@openducktor/host-client/remote";
import { errorMessage } from "../lib/errors";
import { scheduleTask, type ScheduleTask } from "../lib/scheduling";
import type { DiagnosticsFailureKind } from "../types/diagnostics";
import { connectionHost } from "../connection/client-connection";
import { SKIPPED_QUERY_KEY_SEGMENT, skippedQueryOptions } from "./skipped-query";

export type ChecksQueryDependencies = {
  pathCheck: (force: boolean, signal: AbortSignal) => Promise<PathCheck>;
  gitCheck: (signal: AbortSignal) => Promise<GitCheck>;
  taskStoreCheck: (scope: WorkspaceRef, signal: AbortSignal) => Promise<TaskStoreCheck>;
};

const HOST_CHECK_STALE_TIME_MS = 5 * 60_000;
const TASK_STORE_CHECK_STALE_TIME_MS = 60_000;
const DIAGNOSTICS_QUERY_TIMEOUT_MS = 15_000;
// Allow time for the login-shell probe, which has its own 15-second limit.
const PATH_CHECK_TIMEOUT_MS = 30_000;

export class DiagnosticsQueryTimeoutError extends Error {
  readonly failureKind = "timeout" as const;
  readonly timeoutMs: number;

  constructor(timeoutMs: number) {
    super(`Timed out after ${timeoutMs}ms`);
    this.name = "DiagnosticsQueryTimeoutError";
    this.timeoutMs = timeoutMs;
  }
}

export const checksQueryKeys = {
  all: ["checks"] as const,
  path: (runnerId: string | null) => [...checksQueryKeys.all, "path", runnerId] as const,
  git: (runnerId: string | null) => [...checksQueryKeys.all, "git", runnerId] as const,
  taskStore: (scope: WorkspaceRef) =>
    [...checksQueryKeys.all, "task-store", workspaceScopeValue(scope)] as const,
  taskStoreSkipped: () =>
    [...checksQueryKeys.all, SKIPPED_QUERY_KEY_SEGMENT, "task-store"] as const,
};

export const pathCheckQueryOptions = (
  runnerId: string | null,
  force = false,
  pathCheck?: ChecksQueryDependencies["pathCheck"],
  scheduler: ScheduleTask = scheduleTask,
) =>
  queryOptions({
    queryKey: checksQueryKeys.path(runnerId),
    queryFn: runnerId
      ? ({ client, signal }): Promise<PathCheck> =>
          withDiagnosticsQueryTimeout(
            (timeoutSignal) =>
              pathCheck
                ? pathCheck(force, timeoutSignal)
                : connectionHost(client).pathCheck(runnerId, force, { signal: timeoutSignal }),
            scheduler,
            signal,
            PATH_CHECK_TIMEOUT_MS,
          )
      : skipToken,
    staleTime: HOST_CHECK_STALE_TIME_MS,
  });

export const gitCheckQueryOptions = (
  runnerId: string | null,
  gitCheck?: ChecksQueryDependencies["gitCheck"],
  scheduler: ScheduleTask = scheduleTask,
) =>
  queryOptions({
    queryKey: checksQueryKeys.git(runnerId),
    queryFn: runnerId
      ? ({ client, signal }): Promise<GitCheck> =>
          withDiagnosticsQueryTimeout(
            (timeoutSignal) =>
              gitCheck
                ? gitCheck(timeoutSignal)
                : connectionHost(client).gitCheck(runnerId, { signal: timeoutSignal }),
            scheduler,
            signal,
          )
      : skipToken,
    staleTime: HOST_CHECK_STALE_TIME_MS,
  });

export const taskStoreCheckQueryOptions = (
  workspace: WorkspaceRef,
  taskStoreCheck?: ChecksQueryDependencies["taskStoreCheck"],
  scheduler: ScheduleTask = scheduleTask,
) =>
  queryOptions<TaskStoreCheck, Error, TaskStoreCheck, QueryKey>({
    queryKey: checksQueryKeys.taskStore(workspace),
    queryFn: ({ client, signal }): Promise<TaskStoreCheck> =>
      withDiagnosticsQueryTimeout(
        (timeoutSignal) =>
          taskStoreCheck
            ? taskStoreCheck(workspace, timeoutSignal)
            : connectionHost(client).taskStoreCheck(workspace, { signal: timeoutSignal }),
        scheduler,
        signal,
      ),
    staleTime: TASK_STORE_CHECK_STALE_TIME_MS,
  });

export const taskStoreCheckQueryOptionsOrSkip = (workspace: WorkspaceRef | null) =>
  workspace === null
    ? skippedQueryOptions<TaskStoreCheck, QueryKey>({
        queryKey: checksQueryKeys.taskStoreSkipped(),
        staleTime: TASK_STORE_CHECK_STALE_TIME_MS,
      })
    : taskStoreCheckQueryOptions(workspace);

/** Refresh PATH before Git, and keep each failure in its own query. */
export const refreshPathAndGitChecks = async (
  queryClient: QueryClient,
  runnerId: string,
  pathCheck?: ChecksQueryDependencies["pathCheck"],
  gitCheck?: ChecksQueryDependencies["gitCheck"],
  scheduler: ScheduleTask = scheduleTask,
): Promise<void> => {
  // Query reuses a pending request for the same key. Wait before forcing a new PATH read.
  if (queryClient.isFetching({ queryKey: checksQueryKeys.path(runnerId), exact: true }) > 0) {
    await Promise.allSettled([
      queryClient.fetchQuery(pathCheckQueryOptions(runnerId, false, pathCheck, scheduler)),
    ]);
  }
  await queryClient.invalidateQueries({
    queryKey: checksQueryKeys.path(runnerId),
    exact: true,
    refetchType: "none",
  });
  // Git needs the refreshed PATH. A failed PATH read must not block the Git check.
  await Promise.allSettled([
    queryClient.fetchQuery(pathCheckQueryOptions(runnerId, true, pathCheck, scheduler)),
  ]);
  if (queryClient.isFetching({ queryKey: checksQueryKeys.git(runnerId), exact: true }) > 0) {
    await Promise.allSettled([
      queryClient.fetchQuery(gitCheckQueryOptions(runnerId, gitCheck, scheduler)),
    ]);
  }
  await queryClient.invalidateQueries({
    queryKey: checksQueryKeys.git(runnerId),
    exact: true,
    refetchType: "none",
  });
  await queryClient.fetchQuery(gitCheckQueryOptions(runnerId, gitCheck, scheduler));
};

export const loadTaskStoreCheck = async (
  queryClient: QueryClient,
  workspace: WorkspaceRef,
  taskStoreCheck?: ChecksQueryDependencies["taskStoreCheck"],
  scheduler: ScheduleTask = scheduleTask,
  force = false,
): Promise<TaskStoreCheck> => {
  if (force) {
    await queryClient.invalidateQueries({
      queryKey: checksQueryKeys.taskStore(workspace),
      exact: true,
      refetchType: "none",
    });
  }
  return queryClient.fetchQuery(taskStoreCheckQueryOptions(workspace, taskStoreCheck, scheduler));
};

type CheckFailure = {
  message: string;
  failureKind: Exclude<DiagnosticsFailureKind, null>;
};

export const classifyDiagnosticsQueryError = (cause: unknown): CheckFailure => {
  if (cause instanceof DiagnosticsQueryTimeoutError) {
    return {
      message: cause.message,
      failureKind: cause.failureKind,
    };
  }

  return {
    message: errorMessage(cause),
    failureKind: "error",
  };
};

/**
 * Runs a diagnostics read with a deadline. The timeout aborts the request, so it releases its
 * resources, and the read fails with `DiagnosticsQueryTimeoutError`. A query cancellation also
 * aborts the request.
 */
export const withDiagnosticsQueryTimeout = async <T>(
  run: (signal: AbortSignal) => Promise<T>,
  scheduler: ScheduleTask,
  querySignal: AbortSignal,
  timeoutMs = DIAGNOSTICS_QUERY_TIMEOUT_MS,
): Promise<T> => {
  const timeout = new AbortController();
  const cancelTimeout = scheduler(() => {
    timeout.abort(new DiagnosticsQueryTimeoutError(timeoutMs));
  }, timeoutMs);
  const signal = AbortSignal.any([querySignal, timeout.signal]);
  try {
    return await waitWithAbort(run(signal), signal);
  } finally {
    cancelTimeout();
  }
};
