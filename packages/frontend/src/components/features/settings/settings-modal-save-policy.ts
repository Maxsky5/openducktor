import {
  gitProviderConfigSchema,
  type RuntimeKind,
  type SettingsSnapshot,
} from "@openducktor/contracts";
import type { DirtySections } from "./use-settings-modal-dirty-state";

const DIRTY_SECTION_KEYS = [
  "customAgentRoles",
  "general",
  "appearance",
  "chat",
  "notifications",
  "reusablePrompts",
  "globalGit",
  "agentRuntimes",
  "kanban",
  "autopilot",
  "globalPrompts",
  "repoSettings",
] as const satisfies readonly (keyof DirtySections)[];

export const hasAnyDirtySections = (dirtySections: DirtySections): boolean =>
  DIRTY_SECTION_KEYS.some((section) => Boolean(dirtySections[section]));

export const buildPromptValidationSaveError = (totalErrorCount: number): string => {
  const suffix = totalErrorCount > 1 ? "s" : "";
  return `Fix ${totalErrorCount} prompt placeholder error${suffix} before saving.`;
};

export const buildCopyPathSaveError = (count: number): string =>
  `Fix ${count} path${count > 1 ? "s" : ""} in Files copied to worktrees before saving.`;

export const buildReusablePromptValidationSaveError = (totalErrorCount: number): string => {
  const suffix = totalErrorCount > 1 ? "s" : "";
  return `Fix ${totalErrorCount} reusable prompt field error${suffix} before saving.`;
};

export const buildRuntimeAvailabilitySaveError = (totalErrorCount: number): string => {
  const suffix = totalErrorCount > 1 ? "s" : "";
  return `Fix ${totalErrorCount} runtime executable error${suffix} before saving.`;
};

export const buildCodexDangerousSettingsSaveError = (): string =>
  "Confirm the Codex safety acknowledgement before saving.";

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
    hasErrors: boolean;
    errorCount: number;
    invalidWorkspaceIds: string[];
    selectedWorkspaceId: string | null;
  };
  customAgentRoles: { hasErrors: boolean; errorCount: number };
  /** The invalid paths of Files copied to worktrees. */
  worktreeCopyPaths: { errorCount: number };
  prompt: { hasErrors: boolean; errorCount: number };
  reusablePrompts: { hasErrors: boolean; errorCount: number };
  runtimeRequest: { isPending: boolean; error: string | null };
  runtimeAvailability: {
    hasErrors: boolean;
    errorCount: number;
    invalidKind: RuntimeKind | null;
  };
  runtimeProfiles?: {
    hasErrors: boolean;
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
  if (validation.gitProvider.hasErrors) {
    const count = validation.gitProvider.errorCount;
    const workspaceSummary = validation.gitProvider.invalidWorkspaceIds
      .map((workspaceId) =>
        workspaceId === validation.gitProvider.selectedWorkspaceId
          ? "the selected repository"
          : `\`${workspaceId}\``,
      )
      .join(", ");
    return saveBlocker(
      `Fix ${count} Git provider field error${count > 1 ? "s" : ""}${workspaceSummary ? ` in ${workspaceSummary}` : ""} before saving.`,
    );
  }
  if (validation.customAgentRoles.hasErrors) {
    const count = validation.customAgentRoles.errorCount;
    return saveBlocker(
      `Fix ${count} custom role field error${count > 1 ? "s" : ""} before saving.`,
    );
  }
  const copyPathErrorCount = validation.worktreeCopyPaths.errorCount;
  if (copyPathErrorCount > 0) return saveBlocker(buildCopyPathSaveError(copyPathErrorCount));
  if (validation.prompt.hasErrors) {
    return saveBlocker(buildPromptValidationSaveError(validation.prompt.errorCount));
  }
  if (validation.reusablePrompts.hasErrors) {
    return saveBlocker(
      buildReusablePromptValidationSaveError(validation.reusablePrompts.errorCount),
    );
  }
  if (validation.runtimeRequest.error) {
    return saveBlocker(`Runtime configuration check failed: ${validation.runtimeRequest.error}`);
  }
  if (validation.runtimeRequest.isPending) {
    return saveBlocker("Wait for runtime configuration checks to finish before saving.");
  }
  if (validation.runtimeProfiles?.hasErrors) {
    return saveBlocker(
      validation.runtimeProfiles.firstError ?? "Fix runtime profile errors before saving.",
      validation.runtimeProfiles.firstInvalidKind,
    );
  }
  if (validation.runtimeAvailability.hasErrors) {
    return saveBlocker(
      buildRuntimeAvailabilitySaveError(validation.runtimeAvailability.errorCount),
      validation.runtimeAvailability.invalidKind,
    );
  }
  if (validation.claude?.error)
    return saveBlocker(`Fix Claude settings before saving: ${validation.claude.error}`, "claude");
  if (validation.claude?.unacknowledged)
    return saveBlocker("Confirm the Claude safety acknowledgement before saving.", "claude");
  if (validation.hasUnacknowledgedCodexDangerousSettings) {
    return saveBlocker(buildCodexDangerousSettingsSaveError());
  }
  return null;
};
