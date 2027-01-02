import type { WorkspaceSessionRoleSnapshot } from "@openducktor/contracts";
import { resolveBuiltinWorkspaceSessionRole } from "@openducktor/workflows";
import { Effect } from "effect";
import type { WorkspaceSettingsError, WorkspaceSettingsService } from "./workspace-settings-model";

/** Finds a role of Workspace Sessions, built-in or saved. Null: no role has this ID. */
export const findWorkspaceSessionRole = (
  settings: Pick<WorkspaceSettingsService, "listCustomAgentRoles">,
  roleId: string,
): Effect.Effect<WorkspaceSessionRoleSnapshot | null, WorkspaceSettingsError> =>
  Effect.gen(function* () {
    return (
      resolveBuiltinWorkspaceSessionRole(roleId) ??
      (yield* settings.listCustomAgentRoles()).find(({ id }) => id === roleId) ??
      null
    );
  });
