import {
  gitProviderConfigSchema,
  type RuntimeKind,
  type SettingsSnapshot,
} from "@openducktor/contracts";
import { plural } from "@openducktor/frontend-core/lib/plural";

export const buildCopyPathSaveError = (count: number): string =>
  `Fix ${plural(count, "path")} in Files copied to worktrees before saving.`;

export const validateGitProviderDrafts = (
  snapshotDraft: SettingsSnapshot | null,
  selectedWorkspaceId: string | null,
  reportedErrorCount: number,
) => {
  let errorCount = 0;
  const invalidWorkspaceIds: string[] = [];
  for (const [workspaceId, repoConfig] of Object.entries(snapshotDraft?.workspaces ?? {})) {
    const provider = repoConfig.git.provider;
    if (provider?.id !== "azure_devops" && provider?.id !== "gitlab") continue;
    const parsed = gitProviderConfigSchema.safeParse(provider);
    const savedErrorCount =
      (parsed.success ? 0 : parsed.error.issues.length) +
      (provider.enabled && !provider.repository ? 1 : 0);
    const workspaceErrorCount =
      workspaceId === selectedWorkspaceId
        ? Math.max(savedErrorCount, reportedErrorCount)
        : savedErrorCount;
    if (workspaceErrorCount > 0) {
      errorCount += workspaceErrorCount;
      invalidWorkspaceIds.push(workspaceId);
    }
  }
  return { errorCount, invalidWorkspaceIds };
};

export type SettingsSaveValidation = {
  openCodePermissions: readonly string[];
  gitProvider: {
    errorCount: number;
    invalidWorkspaceIds: string[];
    selectedWorkspaceId: string | null;
  };
  customAgentRoles: { errorCount: number };
  /** The invalid paths of Files copied to worktrees. */
  worktreeCopyPaths: { errorCount: number };
  prompt: { errorCount: number };
  reusablePrompts: { errorCount: number };
  runtimeRequest: { isPending: boolean; error: string | null };
  runtimeAvailability: {
    errorCount: number;
    invalidKind: RuntimeKind | null;
  };
  runtimeProfiles?: {
    errorCount: number;
    firstError: string | null;
    firstInvalidKind: RuntimeKind | null;
  };
  claude?: { error: string | null; unacknowledged: boolean };
  hasUnacknowledgedCodexDangerousSettings: boolean;
};

export type SettingsSaveBlocker = {
  reason: string;
  runtimeKind: RuntimeKind | null;
};

const saveBlocker = (
  reason: string,
  runtimeKind: RuntimeKind | null = null,
): SettingsSaveBlocker => ({
  reason,
  runtimeKind,
});

export const getSettingsSaveBlocker = (
  validation: SettingsSaveValidation,
): SettingsSaveBlocker | null => {
  if (validation.openCodePermissions.length > 0) {
    return saveBlocker(
      `Fix OpenCode permissions before saving. ${validation.openCodePermissions[0]}`,
      "opencode",
    );
  }
  if (validation.gitProvider.errorCount > 0) {
    const count = validation.gitProvider.errorCount;
    const workspaceSummary = validation.gitProvider.invalidWorkspaceIds
      .map((workspaceId) =>
        workspaceId === validation.gitProvider.selectedWorkspaceId
          ? "the selected repository"
          : `\`${workspaceId}\``,
      )
      .join(", ");
    return saveBlocker(
      `Fix ${plural(count, "Git provider field error")}${workspaceSummary ? ` in ${workspaceSummary}` : ""} before saving.`,
    );
  }
  if (validation.customAgentRoles.errorCount > 0) {
    const count = validation.customAgentRoles.errorCount;
    return saveBlocker(`Fix ${plural(count, "custom role field error")} before saving.`);
  }
  const copyPathErrorCount = validation.worktreeCopyPaths.errorCount;
  if (copyPathErrorCount > 0) return saveBlocker(buildCopyPathSaveError(copyPathErrorCount));
  if (validation.prompt.errorCount > 0) {
    const count = validation.prompt.errorCount;
    return saveBlocker(`Fix ${plural(count, "prompt placeholder error")} before saving.`);
  }
  if (validation.reusablePrompts.errorCount > 0) {
    const count = validation.reusablePrompts.errorCount;
    return saveBlocker(`Fix ${plural(count, "reusable prompt field error")} before saving.`);
  }
  if (validation.runtimeRequest.error) {
    return saveBlocker(`Runtime configuration check failed: ${validation.runtimeRequest.error}`);
  }
  if (validation.runtimeRequest.isPending) {
    return saveBlocker("Wait for runtime configuration checks to finish before saving.");
  }
  if (validation.runtimeProfiles && validation.runtimeProfiles.errorCount > 0) {
    return saveBlocker(
      validation.runtimeProfiles.firstError ?? "Fix runtime profile errors before saving.",
      validation.runtimeProfiles.firstInvalidKind,
    );
  }
  if (validation.runtimeAvailability.errorCount > 0) {
    const { errorCount, invalidKind } = validation.runtimeAvailability;
    return saveBlocker(
      `Fix ${plural(errorCount, "runtime executable error")} before saving.`,
      invalidKind,
    );
  }
  if (validation.claude?.error)
    return saveBlocker(`Fix Claude settings before saving: ${validation.claude.error}`, "claude");
  if (validation.claude?.unacknowledged)
    return saveBlocker("Confirm the Claude safety acknowledgement before saving.", "claude");
  if (validation.hasUnacknowledgedCodexDangerousSettings) {
    return saveBlocker("Confirm the Codex safety acknowledgement before saving.");
  }
  return null;
};
