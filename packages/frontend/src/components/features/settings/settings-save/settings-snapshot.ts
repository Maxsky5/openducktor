import {
  diffSettingsSnapshot,
  type RuntimeProfileSecretDrafts,
  type SettingsSnapshot,
  type SettingsSnapshotSaveInput,
} from "@openducktor/contracts";
import { prepareReusablePromptsForSave } from "@/state/read-models/settings-read-model";
import { prepareRuntimeProfilesForSave } from "../settings-runtime-profiles-model";
import { prepareAutopilotSettingsForSave } from "./autopilot-settings";
import { prepareGlobalGitSettingsForSave } from "./global-git-settings";
import { preparePromptAppendsForSave, preparePromptOverridesForSave } from "./prompt-layers";
import { prepareRepoConfigForSave } from "./repo-config";

/** Normalize editor values, then send only the leaves that changed from its baseline. */
export const prepareSettingsSnapshotForSave = (
  snapshot: SettingsSnapshot,
  baseline: SettingsSnapshot,
  pendingSecrets?: RuntimeProfileSecretDrafts,
): SettingsSnapshotSaveInput => {
  const prepared: SettingsSnapshot = {
    ...snapshot,
    git: prepareGlobalGitSettingsForSave(snapshot.git),
    reusablePrompts: prepareReusablePromptsForSave(snapshot.reusablePrompts),
    autopilot: prepareAutopilotSettingsForSave(snapshot.autopilot),
    globalPromptOverrides: preparePromptOverridesForSave(snapshot.globalPromptOverrides),
    globalPromptAppends: preparePromptAppendsForSave(snapshot.globalPromptAppends),
    workspaces: Object.fromEntries(
      Object.entries(snapshot.workspaces).map(([id, config]) => [
        id,
        prepareRepoConfigForSave(config),
      ]),
    ),
  };
  if (snapshot.runtimeProfiles) {
    prepared.runtimeProfiles = prepareRuntimeProfilesForSave(snapshot.runtimeProfiles);
  }
  return diffSettingsSnapshot(baseline, prepared, pendingSecrets ? { pendingSecrets } : undefined);
};
