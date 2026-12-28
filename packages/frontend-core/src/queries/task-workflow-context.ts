import type { WorkspaceRef } from "@openducktor/contracts";
import { useQuery, type QueryKey, type QueryClient } from "@tanstack/react-query";
import { useCallback, useMemo } from "react";
import { skippedQueryOptions } from "./skipped-query";
import { unfilteredRepoTaskDataQueryOptions, type RepoTaskData } from "./tasks";

const findTask = (data: RepoTaskData, taskId: string) =>
  data.tasks.find(({ id }) => id === taskId) ?? null;

const taskUnavailable = (workspaceId: string, taskId: string): Error =>
  new Error(`Task "${taskId}" is unavailable in workspace "${workspaceId}". Reload its task list.`);

/**
 * Session and artifact views reuse the task cache beyond board retention. A view that does not need
 * the task gets no error, because the shared list keeps the failure of another view.
 */
export const useTaskWorkflowContextQuery = (
  scope: WorkspaceRef | null,
  taskId: string,
  enabled: boolean,
) => {
  const workspaceId = scope?.workspaceId ?? null;
  const select = useCallback((data: RepoTaskData) => findTask(data, taskId), [taskId]);
  const query = useQuery<RepoTaskData, Error, ReturnType<typeof findTask>, QueryKey>({
    ...(scope && taskId
      ? unfilteredRepoTaskDataQueryOptions(scope)
      : skippedQueryOptions<RepoTaskData>({
          queryKey: ["tasks", "skipped", "workflow-context"],
          staleTime: Infinity,
        })),
    enabled,
    select,
  });
  // A missing task is a result of the list read. Selector errors keep changing the query snapshot.
  const isMissing = query.data === null;
  const unavailable = useMemo(
    () => (isMissing && workspaceId !== null ? taskUnavailable(workspaceId, taskId) : null),
    [isMissing, workspaceId, taskId],
  );
  return {
    data: query.data ?? undefined,
    error: enabled ? (query.error ?? unavailable) : null,
    isPending: query.isPending,
    refetch: query.refetch,
  };
};
const loadTaskWorkflowContext = async (
  queryClient: QueryClient,
  scope: WorkspaceRef,
  taskId: string,
) => {
  const task = findTask(
    await queryClient.ensureQueryData(unfilteredRepoTaskDataQueryOptions(scope)),
    taskId,
  );
  if (!task) throw taskUnavailable(scope.workspaceId, taskId);
  return task;
};
/**
 * The catalog role of a task session. A moved task can keep sessions of a role that its version
 * does not bind, so the role comes from the catalog that compiled the task workflow.
 */
export const loadTaskWorkflowRole = async (
  queryClient: QueryClient,
  scope: WorkspaceRef,
  taskId: string,
  roleId: string,
) => {
  const role = (await loadTaskWorkflowContext(queryClient, scope, taskId)).taskWorkflow.catalogRole(
    roleId,
  );
  if (!role)
    throw new Error(
      `Role "${roleId}" of a session of task "${taskId}" is not in the host role catalog. Reload the task metadata.`,
    );
  return role;
};
