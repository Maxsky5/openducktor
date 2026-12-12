import type { WorkspaceRef } from "@openducktor/contracts";
import { HostValidationError } from "../effect/host-errors";

export const workspaceMatchesScope = <Workspace extends WorkspaceRef>(
  scope: WorkspaceRef,
  workspace: Workspace | undefined,
): workspace is Workspace => workspace?.workspaceId === scope.workspaceId;

export const workspaceScopeMismatch = () =>
  new HostValidationError({
    field: "workspaceId",
    message: "The workspace is no longer registered. Reload the workspace before retrying.",
  });
