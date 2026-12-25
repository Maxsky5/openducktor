import { workspaceScopeValue } from "./workspace-scope";
import type { WorkspaceRef } from "@openducktor/contracts";
import type { TaskApprovalContextLoadResult } from "@openducktor/contracts";
import { type QueryClient, queryOptions } from "@tanstack/react-query";
import { connectionHost } from "../connection/client-connection";
import { DIALOG_READ_FRESH_MS } from "./early-dialog-read";

const taskApprovalQueryKeys = {
  all: ["task-approval"] as const,
  context: (workspace: WorkspaceRef, taskId: string) =>
    [...taskApprovalQueryKeys.all, "context", workspaceScopeValue(workspace), taskId] as const,
};

export const taskApprovalContextQueryOptions = (workspace: WorkspaceRef, taskId: string) =>
  queryOptions({
    queryKey: taskApprovalQueryKeys.context(workspace, taskId),
    queryFn: ({ client }): Promise<TaskApprovalContextLoadResult> =>
      connectionHost(client).taskApprovalContextGet(workspace, taskId),
    staleTime: 0,
  });

export const loadTaskApprovalContextFromQuery = (
  queryClient: QueryClient,
  workspace: WorkspaceRef,
  taskId: string,
): Promise<TaskApprovalContextLoadResult> =>
  queryClient.fetchQuery(taskApprovalContextQueryOptions(workspace, taskId));

/**
 * The approval context of an early read that ended a moment ago, or undefined. One opening uses it,
 * so the next opening reads again.
 */
export const takeEarlyTaskApprovalContext = (
  queryClient: QueryClient,
  workspace: WorkspaceRef,
  taskId: string,
): TaskApprovalContextLoadResult | undefined => {
  const { queryKey } = taskApprovalContextQueryOptions(workspace, taskId);
  const query = queryClient
    .getQueryCache()
    .find<TaskApprovalContextLoadResult>({ queryKey, exact: true });
  // Only an early read observes this query.
  if (!query?.isActive() || query.isStaleByTime(DIALOG_READ_FRESH_MS)) return undefined;
  query.invalidate();
  return query.state.data;
};

/** The approval context for one opening, from its early read when that read runs or is fresh. */
export const loadOpeningTaskApprovalContext = async (
  queryClient: QueryClient,
  workspace: WorkspaceRef,
  taskId: string,
): Promise<TaskApprovalContextLoadResult> => {
  const early = takeEarlyTaskApprovalContext(queryClient, workspace, taskId);
  if (early) return early;
  const result = await loadTaskApprovalContextFromQuery(queryClient, workspace, taskId);
  // This opening can share an early read that still ran, so the next opening must not use it.
  takeEarlyTaskApprovalContext(queryClient, workspace, taskId);
  return result;
};

export const invalidateTaskApprovalContextQuery = (
  queryClient: QueryClient,
  workspace: WorkspaceRef,
  taskId: string,
): Promise<void> =>
  queryClient.invalidateQueries({
    queryKey: taskApprovalQueryKeys.context(workspace, taskId),
  });
