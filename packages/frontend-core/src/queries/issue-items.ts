import { workspaceScopeValue } from "./workspace-scope";
import type { WorkspaceRef } from "@openducktor/contracts";
import type { QueryClient } from "@tanstack/react-query";

export const issueItemsQueryKeys = {
  repo: (workspace: WorkspaceRef) => ["issue-items", workspaceScopeValue(workspace)] as const,
};

export const invalidateRepoIssueItemsQueries = (
  queryClient: QueryClient,
  workspace: WorkspaceRef,
): Promise<void> =>
  queryClient.invalidateQueries({ queryKey: issueItemsQueryKeys.repo(workspace) });
