import {
  isBuiltinWorkspaceSessionRoleId,
  type RuntimeSessionRepositoryScope,
  type WorkspaceSessionRoleSnapshot,
} from "@openducktor/contracts";
import { resolveBuiltinWorkspaceSessionRole } from "@openducktor/workflows";

/**
 * The runtime scope of a Workspace Session. Only the host sets `builtinRole`: it reads it from the
 * saved role snapshot, so a runtime attaches the tools of a built-in role only to its sessions.
 */
export const repositoryScopeForSession = (
  workspaceId: string,
  roleSnapshotId: string | null | undefined,
  title?: string | null,
): RuntimeSessionRepositoryScope => ({
  kind: "repository",
  workspaceId,
  ...(title !== null && title !== undefined && { title }),
  ...(isBuiltinWorkspaceSessionRoleId(roleSnapshotId) && { builtinRole: roleSnapshotId }),
});

/**
 * The system prompt that a Workspace Session runs with. A built-in role uses its current
 * instructions, so an update reaches saved sessions. The saved snapshot stays unchanged for history.
 */
export const resolveWorkspaceSessionSystemPrompt = (
  roleSnapshot: WorkspaceSessionRoleSnapshot | null,
): string =>
  resolveBuiltinWorkspaceSessionRole(roleSnapshot?.id)?.systemPrompt ??
  roleSnapshot?.systemPrompt ??
  "";
