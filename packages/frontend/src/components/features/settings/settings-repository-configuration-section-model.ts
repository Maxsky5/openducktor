import { checkoutForRunner, type SettingsRepoConfig } from "@openducktor/contracts";

export function resolveFolderPickerInitialPath(
  selectedRepoConfig: SettingsRepoConfig,
  selectedRepoEffectiveWorktreeBasePath: string | null,
  runnerId?: string | null,
): string | undefined {
  const configuredPath = checkoutForRunner(selectedRepoConfig, runnerId)?.worktreeBasePath?.trim();
  if (configuredPath) {
    return configuredPath;
  }

  return selectedRepoEffectiveWorktreeBasePath ?? undefined;
}
