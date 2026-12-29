import {
  checkoutForRunner,
  type AgentSessionRecord,
  type TaskWorktreeSummary,
} from "@openducktor/contracts";
import type { TaskPlacement } from "../../connection/runner-selection";
import { normalizePathForComparison } from "@openducktor/path-support";
import { useQueries, useQueryClient } from "@tanstack/react-query";
import { useMemo } from "react";
import { useActiveWorkspaceContext } from "../../app-state/app-state-contexts";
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

/** The cleanup impact of the tasks. The terminals of each task run on the runner of that task. */
export function useTaskCleanupImpact(
  tasks: ReadonlyArray<TaskPlacement & { id: string }>,
  enabled: boolean,
): TaskCleanupImpact {
  const { activeWorkspace } = useActiveWorkspaceContext();
  const queryClient = useQueryClient();
  const owned = useMemo(
    () =>
      tasks.flatMap(({ id, runnerId, pendingRunnerId }) => {
        const owner = runnerId ?? pendingRunnerId;
        return owner ? [{ id, runnerId: owner }] : [];
      }),
    [tasks],
  );
  const taskIds = useMemo(() => owned.map((task) => task.id), [owned]);
  const queryScope = { workspaceId: activeWorkspace?.workspaceId ?? "disabled" };
  const shouldLoadImpact = enabled && Boolean(activeWorkspace);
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
      queries: owned.map((task) =>
        terminalListByFilterQueryOptions({
          runnerId: task.runnerId,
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
    if (!shouldLoadImpact || taskIds.length === 0) return EMPTY_CLEANUP_IMPACT;
    const groups = new Map<string, number[]>();
    for (const [index, { runnerId }] of owned.entries()) {
      const items = groups.get(runnerId) ?? [];
      items.push(index);
      groups.set(runnerId, items);
    }
    const sessionImpact = { ...EMPTY_CLEANUP_IMPACT };
    for (const [runnerId, indices] of groups) {
      const path = checkoutForRunner(activeWorkspace, runnerId)?.repoPath;
      if (!path)
        return {
          ...EMPTY_CLEANUP_IMPACT,
          impactError: "Reconnect the task runner to check worktree cleanup.",
        };
      const group = getTaskCleanupImpactFromSessionQueries(
        path,
        indices.map((i) => taskIds[i]!),
        indices.map((i) => {
          const query = taskSessionObservers[i]!;
          return {
            ...query,
            error: sessionLists.error ?? query.error,
            isLoading: sessionLists.isPending || query.isLoading,
          };
        }),
        indices.map((i) => taskWorktreeQueries[i]!),
      );
      sessionImpact.hasCanonicalWorktree ||= group.hasCanonicalWorktree;
      sessionImpact.hasManagedSessionCleanup ||= group.hasManagedSessionCleanup;
      sessionImpact.isLoadingImpact ||= group.isLoadingImpact;
      sessionImpact.impactError ??= group.impactError;
      sessionImpact.managedWorktreeCount += group.managedWorktreeCount;
      sessionImpact.legacyWorktreeCount += group.legacyWorktreeCount;
    }
    if (terminalQueries.some((query) => query.error != null)) {
      return {
        ...sessionImpact,
        impactError: "Unable to load terminal cleanup impact.",
        isLoadingImpact: false,
      };
    }
    if (terminalQueries.some((query) => query.isLoading || query.isFetching)) {
      return { ...sessionImpact, isLoadingImpact: true };
    }
    return {
      ...sessionImpact,
      terminalCount: terminalQueries.reduce(
        (count, query) => count + runningTerminalCount(query.data),
        0,
      ),
    };
  }, [
    owned,
    activeWorkspace,
    shouldLoadImpact,
    taskIds,
    sessionLists.error,
    sessionLists.isPending,
    taskSessionObservers,
    taskWorktreeQueries,
    terminalQueries,
  ]);
}
