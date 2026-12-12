import type { TaskUpdatePatch, WorkspaceRecord, WorkspaceRef } from "@openducktor/contracts";
import type { QueryClient } from "@tanstack/react-query";
import { workspaceQueryKeys } from "../../queries/workspace";

export const WORKSPACE_REQUIRED_ERROR = "Select a workspace first.";

export const requireWorkspaceRef = (workspaceId: string | null): WorkspaceRef => {
  if (!workspaceId) throw new Error(WORKSPACE_REQUIRED_ERROR);
  return { workspaceId };
};

/** The name of an open workspace for a message, or its ID when the list does not hold it. */
export const workspaceLabel = (queryClient: QueryClient, workspaceId: string): string =>
  queryClient
    .getQueryData<WorkspaceRecord[]>(workspaceQueryKeys.list())
    ?.find((workspace) => workspace.workspaceId === workspaceId)?.workspaceName ?? workspaceId;

export const toNormalizedTitle = (title: string): string => title.trim();

export const toUpdateSuccessDescription = (taskId: string, patch: TaskUpdatePatch): string => {
  const nextTitle = patch.title?.trim();
  return nextTitle && nextTitle.length > 0 ? nextTitle : taskId;
};
