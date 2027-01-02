import { workspaceScopeValue } from "./workspace-scope";
import type { WorkspaceRef } from "@openducktor/contracts";
import { type QueryClient, type QueryKey, queryOptions } from "@tanstack/react-query";
import { resolveTaskCards } from "./workflows";
import type { HostClient } from "@openducktor/host-client";
import { connectionHost } from "../connection/client-connection";
import type { ResolvedTaskCard as TaskCard } from "@openducktor/workflows";
import { hasTaskBoard } from "../workspaces/workspace-functions";

const TASK_DATA_STALE_TIME_MS = 30_000;

export type RepoTaskData = {
  tasks: TaskCard[];
};

/** No project has no task board, so its task reads give no tasks and do not reach the host. */
const NO_TASKS: RepoTaskData = { tasks: [] };

export const taskQueryKeys = {
  all: ["tasks"] as const,
  skippedBoard: ["tasks", "skipped", "board"] as const,
  skippedComplete: ["tasks", "skipped", "complete"] as const,
  skippedLabels: ["tasks", "skipped", "labels"] as const,
  repoDataPrefix: (scope: WorkspaceRef) =>
    [...taskQueryKeys.all, "repo-data", workspaceScopeValue(scope)] as const,
  repoData: (scope: WorkspaceRef) => taskQueryKeys.repoDataPrefix(scope),
  unfilteredRepoData: (scope: WorkspaceRef) =>
    [...taskQueryKeys.repoDataPrefix(scope), "unfiltered"] as const,
  /** Under the repository data prefix, so task events mark it stale with the task list. */
  ids: (scope: WorkspaceRef) => [...taskQueryKeys.repoDataPrefix(scope), "ids"] as const,
};

export const repoTaskDataQueryOptions = (scope: WorkspaceRef) =>
  queryOptions<RepoTaskData, Error, RepoTaskData, QueryKey>({
    queryKey: taskQueryKeys.repoData(scope),
    queryFn: async ({ client, signal }): Promise<RepoTaskData> => {
      if (!hasTaskBoard(scope)) return NO_TASKS;
      const tasks = await resolveTaskCards(
        client,
        scope,
        connectionHost(client).tasksList(scope, signal),
      );
      signal.throwIfAborted();
      return { tasks };
    },
    // The first render of No project is complete, so its lists do not wait for tasks.
    ...(!hasTaskBoard(scope) && { initialData: NO_TASKS }),
    staleTime: TASK_DATA_STALE_TIME_MS,
  });

export const unfilteredRepoTaskDataQueryOptions = (scope: WorkspaceRef) =>
  queryOptions<RepoTaskData, Error, RepoTaskData, QueryKey>({
    queryKey: taskQueryKeys.unfilteredRepoData(scope),
    queryFn: async ({ client, signal }): Promise<RepoTaskData> => {
      if (!hasTaskBoard(scope)) return NO_TASKS;
      const tasks = await resolveTaskCards(
        client,
        scope,
        connectionHost(client).tasksListAll(scope),
      );
      signal.throwIfAborted();
      return { tasks };
    },
    staleTime: TASK_DATA_STALE_TIME_MS,
  });

/** The IDs of all tasks of a repository, also closed tasks that the Kanban list hides. */
export const repoTaskIdsQueryOptions = (
  scope: WorkspaceRef,
  readPort?: Pick<HostClient, "taskIdsList">,
) =>
  queryOptions({
    queryKey: taskQueryKeys.ids(scope),
    queryFn: async ({ client }): Promise<string[]> =>
      hasTaskBoard(scope) ? (readPort ?? connectionHost(client)).taskIdsList(scope) : [],
    staleTime: TASK_DATA_STALE_TIME_MS,
  });

export const invalidateRepoTaskQueries = (
  queryClient: QueryClient,
  scope: WorkspaceRef,
): Promise<void> =>
  queryClient.invalidateQueries({
    queryKey: taskQueryKeys.repoDataPrefix(scope),
    refetchType: "none",
  });
