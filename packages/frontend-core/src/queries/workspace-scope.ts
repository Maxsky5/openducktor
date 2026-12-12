import { type WorkspaceRef, workspaceRefSchema } from "@openducktor/contracts";
import type { Query } from "@tanstack/react-query";

export const workspaceScopeKey = ({ workspaceId }: WorkspaceRef): string =>
  JSON.stringify([workspaceId]);

export const workspaceScopeValue = ({ workspaceId }: WorkspaceRef): WorkspaceRef => ({
  workspaceId,
});

export const queryWorkspaceScope = (query: Pick<Query, "queryKey">): WorkspaceRef | null => {
  const result = workspaceRefSchema.safeParse(query.queryKey[2]);
  return result.success ? result.data : null;
};

export const queryMatchesWorkspace = (
  query: Pick<Query, "queryKey">,
  scope: WorkspaceRef,
): boolean => queryWorkspaceScope(query)?.workspaceId === scope.workspaceId;
