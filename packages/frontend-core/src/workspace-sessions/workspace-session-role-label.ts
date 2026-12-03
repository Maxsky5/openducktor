import {
  isBuiltinWorkspaceSessionRoleId,
  type WorkspaceSessionRoleSnapshot,
} from "@openducktor/contracts";

export type WorkspaceSessionRoleKindLabel = "Built-in role" | "Custom role";

/** Names the kind of the role of a Workspace Session, for labels and screen readers. */
export const workspaceSessionRoleKindLabel = (
  role: Pick<WorkspaceSessionRoleSnapshot, "id">,
): WorkspaceSessionRoleKindLabel =>
  isBuiltinWorkspaceSessionRoleId(role.id) ? "Built-in role" : "Custom role";
