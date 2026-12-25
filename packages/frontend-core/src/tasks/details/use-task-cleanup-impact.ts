import type {
  AgentSessionRecord,
  TaskWorktreeSummary,
  TerminalListResponse,
} from "@openducktor/contracts";
import type { ResolvedTaskCard as TaskCard } from "@openducktor/workflows";
import { normalizePathForComparison } from "@openducktor/path-support";
import { useQueries, useQueryClient } from "@tanstack/react-query";
import { useMemo } from "react";
import { useActiveWorkspaceContext } from "../../app-state/app-state-contexts";
import { taskRunnerId } from "../../workspaces/workspace-runner";
import { agentSessionListQueryOptions } from "../../queries/agent-sessions";
import { taskWorktreeQueryOptions } from "../../queries/build-runtime";
import { terminalListByFilterQueryOptions } from "../../queries/terminals";
import { useAgentSessionLists } from "../../queries/use-agent-session-lists";
import { runningTerminalCount } from "./task-cleanup-impact-model";

export type TaskCleanupImpact = {
  hasCanonicalWorktree: boolean;
  hasManagedSessionCleanup: boolean;
  managedWorktreeCount: number;
  legacyWorktreeCount: number;
  impactError: string | null;
  isLoadingImpact: boolean;
  terminalCount: number;
};

type TaskCleanupImpactQuerySnapshot = {
  data: AgentSessionRecord[] | undefined;
  error: unknown;
  isLoading: boolean;
  isFetching: boolean;
};

type TaskWorktreeImpactQuerySnapshot = {
  data: TaskWorktreeSummary | null | undefined;
  error: unknown;
  isLoading: boolean;
  isFetching: boolean;
};

const EMPTY_CLEANUP_IMPACT: TaskCleanupImpact = {
  hasCanonicalWorktree: false,
  hasManagedSessionCleanup: false,
  managedWorktreeCount: 0,
  legacyWorktreeCount: 0,
  impactError: null,
  isLoadingImpact: false,
  terminalCount: 0,
};

export const getManagedTaskCleanupImpact = (
  repoPath: string,
  sessions: AgentSessionRecord[],
): TaskCleanupImpact => {
  const normalizedRepoPath = normalizePathForComparison(repoPath);
  const managedWorktrees = new Set<string>();

  for (const session of sessions) {
    const normalizedWorkingDirectory = normalizePathForComparison(session.workingDirectory);
    if (
      normalizedWorkingDirectory.length === 0 ||
      normalizedWorkingDirectory === normalizedRepoPath
    ) {
      continue;
    }

    managedWorktrees.add(normalizedWorkingDirectory);
  }

  return {
    hasCanonicalWorktree: false,
    hasManagedSessionCleanup: managedWorktrees.size > 0,
    managedWorktreeCount: managedWorktrees.size,
    legacyWorktreeCount: managedWorktrees.size,
    impactError: null,
    isLoadingImpact: false,
    terminalCount: 0,
  };
};

export const getManagedTaskCleanupImpactFromTasks = (
  repoPath: string,
  taskSessions: AgentSessionRecord[][],
): TaskCleanupImpact => getManagedTaskCleanupImpact(repoPath, taskSessions.flat());

export const TASK_CLEANUP_IMPACT_ERROR_MESSAGE = "Unable to load linked worktree cleanup impact.";

export const getTaskCleanupImpactFromSessionQueries = (
  repoPath: string | null,
  taskIds: string[],
  taskSessionQueries: readonly TaskCleanupImpactQuerySnapshot[],
  taskWorktreeQueries: readonly TaskWorktreeImpactQuerySnapshot[] = [],
): TaskCleanupImpact => {
  if (taskIds.length === 0 || !repoPath) {
    return EMPTY_CLEANUP_IMPACT;
  }

  const failedQuery = [...taskSessionQueries, ...taskWorktreeQueries].find(
    (query) => query.error != null,
  );
  if (failedQuery) {
    return {
      hasCanonicalWorktree: false,
      hasManagedSessionCleanup: false,
      managedWorktreeCount: 0,
      legacyWorktreeCount: 0,
      impactError: TASK_CLEANUP_IMPACT_ERROR_MESSAGE,
      isLoadingImpact: false,
      terminalCount: 0,
    };
  }

  if (
    [...taskSessionQueries, ...taskWorktreeQueries].some(
      (query) => query.isLoading || query.isFetching,
    )
  ) {
    return {
      ...EMPTY_CLEANUP_IMPACT,
      isLoadingImpact: true,
    };
  }

  const sessionImpact = getManagedTaskCleanupImpactFromTasks(
    repoPath,
    taskSessionQueries.map((query) => query.data ?? []),
  );
  const managedPaths = new Set<string>();
  const canonicalPaths = new Set<string>();
  const legacyWorktreePaths = new Set<string>();
  for (const query of taskWorktreeQueries) {
    const path = query.data?.workingDirectory
      ? normalizePathForComparison(query.data.workingDirectory)
      : "";
    if (path && path !== normalizePathForComparison(repoPath)) {
      managedPaths.add(path);
      canonicalPaths.add(path);
    }
  }
  for (const sessions of taskSessionQueries) {
    for (const session of sessions.data ?? []) {
      const path = normalizePathForComparison(session.workingDirectory);
      if (path && path !== normalizePathForComparison(repoPath)) {
        managedPaths.add(path);
        if (!canonicalPaths.has(path)) {
          legacyWorktreePaths.add(path);
        }
      }
    }
  }
  return {
    ...sessionImpact,
    hasCanonicalWorktree: canonicalPaths.size > 0,
    hasManagedSessionCleanup: managedPaths.size > 0,
    managedWorktreeCount: managedPaths.size,
    legacyWorktreeCount: legacyWorktreePaths.size,
  };
};

/** The cleanup impact of one task from finished reads. */
export const taskCleanupImpactOf = (
  repoPath: string | null,
  taskId: string,
  sessions: AgentSessionRecord[],
  worktree: TaskWorktreeSummary | null,
  terminals: readonly TerminalListResponse[],
): TaskCleanupImpact => ({
  ...getTaskCleanupImpactFromSessionQueries(
    repoPath,
    [taskId],
    [{ data: sessions, ...FINISHED_READ }],
    [{ data: worktree, ...FINISHED_READ }],
  ),
  terminalCount: terminalCountOf(terminals),
});

const FINISHED_READ = { error: null, isLoading: false, isFetching: false };

const terminalCountOf = (lists: readonly (TerminalListResponse | undefined)[]): number =>
  lists.reduce((count, list) => count + runningTerminalCount(list), 0);

/** The cleanup impact of the tasks. The terminals of each task run on the runner of that task. */
export function useTaskCleanupImpact(
  tasks: ReadonlyArray<Pick<TaskCard, "id" | "runnerId">>,
  enabled: boolean,
): TaskCleanupImpact {
  const { activeWorkspace } = useActiveWorkspaceContext();
  const taskIds = useMemo(() => tasks.map((task) => task.id), [tasks]);
  const queryClient = useQueryClient();
  // The repository folder tells task worktrees from the checkout itself.
  const workspaceRepoPath = activeWorkspace?.checkout?.repoPath ?? null;
  const queryScope = { workspaceId: activeWorkspace?.workspaceId ?? "disabled" };
  const shouldLoadImpact = enabled && Boolean(workspaceRepoPath);
  const sessionLists = useAgentSessionLists({
    workspaceId: activeWorkspace?.workspaceId ?? null,
    taskIds,
    enabled: shouldLoadImpact,
    queryClient,
  });
  // Observe canonical per-task state without starting reads here; useAgentSessionLists owns session loading so cold gaps stay batched.
  const taskSessionObservers = useQueries(
    {
      queries: taskIds.map((taskId) => ({
        ...agentSessionListQueryOptions(queryScope, taskId),
        enabled: false,
      })),
    },
    queryClient,
  );
  const taskWorktreeQueries = useQueries(
    {
      queries: taskIds.map((taskId) => ({
        ...taskWorktreeQueryOptions({ ...queryScope, taskId }),
        enabled: shouldLoadImpact,
      })),
    },
    queryClient,
  );
  const terminalQueries = useQueries(
    {
      queries: tasks.map((task) =>
        terminalListByFilterQueryOptions({
          runnerId: taskRunnerId(task, activeWorkspace),
          filter: {
            kind: "task",
            workspaceId: queryScope.workspaceId,
            taskId: task.id,
          },
          enabled: shouldLoadImpact,
        }),
      ),
    },
    queryClient,
  );

  return useMemo((): TaskCleanupImpact => {
    const sessionImpact = getTaskCleanupImpactFromSessionQueries(
      shouldLoadImpact ? workspaceRepoPath : null,
      taskIds,
      taskSessionObservers.map((query) => ({
        ...query,
        error: sessionLists.error ?? query.error,
        isLoading: sessionLists.isPending || query.isLoading,
        isFetching: query.fetchStatus !== "idle",
      })),
      taskWorktreeQueries.map((query) => ({
        ...query,
        isFetching: query.fetchStatus !== "idle",
      })),
    );
    if (!shouldLoadImpact || taskIds.length === 0 || !workspaceRepoPath) return sessionImpact;
    if (terminalQueries.some((query) => query.error != null)) {
      return {
        ...sessionImpact,
        impactError: "Unable to load terminal cleanup impact.",
        isLoadingImpact: false,
      };
    }
    if (terminalQueries.some((query) => query.isLoading || query.fetchStatus !== "idle")) {
      return { ...sessionImpact, isLoadingImpact: true };
    }
    return {
      ...sessionImpact,
      terminalCount: terminalCountOf(terminalQueries.map((query) => query.data)),
    };
  }, [
    workspaceRepoPath,
    shouldLoadImpact,
    taskIds,
    sessionLists.error,
    sessionLists.isPending,
    taskSessionObservers,
    taskWorktreeQueries,
    terminalQueries,
  ]);
}
