import type { useSettingsTarget } from "./use-settings-target";
import { jsonValuesEqual, type SettingsSnapshot } from "@openducktor/contracts";

type UseSettingsModalDirtyStateArgs = {
  open: boolean;
  target: ReturnType<typeof useSettingsTarget>;
  hasPendingSecrets?: boolean;
  sharedFilesDirty: boolean;
};

/** Dirty sections follow field values, including the baseline of a partial save. */
export const useSettingsModalDirtyState = ({
  open,
  target,
  hasPendingSecrets = false,
  sharedFilesDirty,
}: UseSettingsModalDirtyStateArgs) => {
  const { owner, setOwner, runnerId, machine, snapshotState } = target;
  const { draftBaseline: baseline, snapshotDraft: draft } = snapshotState;
  const runtimeDirty =
    open && baseline && draft
      ? hasPendingSecrets || changed(baseline, draft, RUNTIME_SETTINGS)
      : false;
  const machineDirty = sharedFilesDirty || runtimeDirty;
  // Keep the same computer across settings pages while its edits are pending.
  const draftOwner = machineDirty ? runnerId : null;
  if (draft && owner !== draftOwner) setOwner(draftOwner);
  return {
    machineDirty,
    unavailableTargetError:
      snapshotState.unavailableTargetError ?? (machineDirty ? machine.reason : null),
    hasUnsavedChanges:
      machineDirty ||
      (open && baseline && draft ? changed(baseline, draft, SHARED_SETTINGS) : false),
  };
};

/** The settings of one computer. The rest belongs to every computer. */
const RUNTIME_SETTINGS = ["agentRuntimes", "runtimeProfiles"] as const;
const SHARED_SETTINGS = [
  "customAgentRoles",
  "general",
  "appearance",
  "system",
  "chat",
  "notifications",
  "reusablePrompts",
  "git",
  "kanban",
  "autopilot",
  "globalPromptOverrides",
  "globalPromptAppends",
  "workspaces",
] as const;

const changed = (
  baseline: SettingsSnapshot,
  draft: SettingsSnapshot,
  keys: readonly (keyof SettingsSnapshot)[],
): boolean => keys.some((key) => !jsonValuesEqual(baseline[key] ?? [], draft[key] ?? []));
