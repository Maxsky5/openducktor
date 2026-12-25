import { workspaceScopeValue } from "./workspace-scope";
import type { WorkspaceRef } from "@openducktor/contracts";
import type { TaskApprovalContextLoadResult } from "@openducktor/contracts";
import { type QueryClient, queryOptions } from "@tanstack/react-query";
import { connectionHost } from "../connection/client-connection";

const taskApprovalQueryKeys = {
  all: ["task-approval"] as const,
  context: (workspace: WorkspaceRef, taskId: string) =>
    [...taskApprovalQueryKeys.all, "context", workspaceScopeValue(workspace), taskId] as const,
  localProvider: (workspace: WorkspaceRef) =>
    [...taskApprovalQueryKeys.all, "local-provider", workspaceScopeValue(workspace)] as const,
};

export const taskApprovalContextQueryOptions = (workspace: WorkspaceRef, taskId: string) =>
  queryOptions({
    queryKey: taskApprovalQueryKeys.context(workspace, taskId),
    queryFn: ({ client }): Promise<TaskApprovalContextLoadResult> =>
      connectionHost(client).taskApprovalContextGet(workspace, taskId),
    staleTime: 0,
  });

/**
 * The early Git provider read of an approval, for a workspace without a provider. Its own key
 * keeps a failure away from the views that show the provider state.
 */
export const localGitProviderQueryOptions = (workspace: WorkspaceRef) =>
  queryOptions({
    queryKey: taskApprovalQueryKeys.localProvider(workspace),
    queryFn: ({ client }) => connectionHost(client).workspaceGetGitProviderContext(workspace),
    staleTime: 0,
    gcTime: 0,
    retry: false,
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
