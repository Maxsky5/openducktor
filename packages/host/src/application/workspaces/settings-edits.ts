import type { WorkspaceCatalogRepo } from "../../ports/settings-config-port";
import {
  applyAutopilotSettingsPatch,
  applyCustomAgentRoleEdits,
  applyGlobalSettingsPatch,
  applyWorkspaceSettingsPatch,
  globalConfigSchema,
  type GlobalConfig,
  type SettingsSnapshotSaveInput,
  checkoutForRunner,
  isNoProjectWorkspace,
} from "@openducktor/contracts";
import { ensureRepoPathAvailable } from "./workspace-settings-model";
import { builtinCustomAgentRoleIdError } from "./custom-agent-role-operations";
import { configValidationError } from "../../config/config-validation-message";
import { HostValidationError } from "../../effect/host-errors";

/** No project is a system workspace without a repository. Its identity never changes. */
const NO_PROJECT_FIXED_SETTINGS = [
  "workspaceName",
  "abbreviation",
  "tileColor",
  "checkout",
  "git",
] as const;

/** Rebase validated field edits on the transaction's current workspace records. */
export const applySettingsEdits = (
  current: GlobalConfig,
  input: SettingsSnapshotSaveInput,
  catalog: readonly WorkspaceCatalogRepo[],
): GlobalConfig => {
  try {
    const candidate = { ...applyGlobalSettingsPatch(current, input.global, "request") };
    candidate.workspaces = { ...current.workspaces };
    for (const [id, patch] of Object.entries(input.workspaces ?? {})) {
      const existing = current.workspaces[id];
      if (!existing || existing.closed || existing.removal)
        throw new HostValidationError({
          field: "workspaces",
          message: `Workspace ${id} is no longer open. Reload settings and retry.`,
        });
      if (
        isNoProjectWorkspace(id) &&
        NO_PROJECT_FIXED_SETTINGS.some((field) => patch[field] !== undefined)
      )
        throw new HostValidationError({
          field: "workspaces",
          message:
            "The name, the tile, and the repository settings of No project are fixed. Change only its models, naming, actions, and environment variables.",
        });
      if (
        patch.checkout &&
        checkoutForRunner(existing, patch.checkout.runnerId)?.repoPath !==
          patch.checkout.expectedRepoPath
      )
        throw new HostValidationError({
          field: "repoPath",
          message: `Workspace ${id} repository path changed. Reload settings and retry.`,
        });
      candidate.workspaces[id] = applyWorkspaceSettingsPatch(existing, patch);
    }
    for (const [id, patch] of Object.entries(input.workspaces ?? {})) {
      const repoPath = patch.checkout?.repoPath;
      if (repoPath === undefined || repoPath === patch.checkout?.expectedRepoPath) continue;
      ensureRepoPathAvailable(
        Object.values({
          ...Object.fromEntries(catalog.map((workspace) => [workspace.workspaceId, workspace])),
          ...candidate.workspaces,
        }),
        repoPath,
        id,
        patch.checkout?.runnerId,
      );
    }
    const roleEdits = input.customAgentRoles;
    for (const id of [
      ...(roleEdits?.create ?? []).map((role) => role.id),
      ...Object.keys(roleEdits?.update ?? {}),
      ...(roleEdits?.remove ?? []),
    ]) {
      const error = builtinCustomAgentRoleIdError(id);
      if (error) throw error;
    }
    candidate.customAgentRoles = applyCustomAgentRoleEdits(
      current.customAgentRoles,
      input.customAgentRoles,
      "request",
    );
    candidate.autopilot = applyAutopilotSettingsPatch(current.autopilot, input.autopilot);
    return globalConfigSchema.parse(candidate);
  } catch (cause) {
    if (cause instanceof HostValidationError) throw cause;
    throw configValidationError(cause);
  }
};
