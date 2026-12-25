import { workspaceScopeValue } from "./workspace-scope";
import type { WorkspaceRef } from "@openducktor/contracts";
import type { TaskApprovalContextLoadResult } from "@openducktor/contracts";
import { type QueryClient, queryOptions } from "@tanstack/react-query";
import { connectionHost } from "../connection/client-connection";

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

export const invalidateTaskApprovalContextQuery = (
  queryClient: QueryClient,
  workspace: WorkspaceRef,
  taskId: string,
): Promise<void> =>
  queryClient.invalidateQueries({
    queryKey: taskApprovalQueryKeys.context(workspace, taskId),
  });
