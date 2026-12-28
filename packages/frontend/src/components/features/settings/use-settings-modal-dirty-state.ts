import type { useSettingsTarget } from "./use-settings-target";
import { hasAnyDirtySections } from "./settings-modal-save-policy";
import { type JsonValue, jsonValuesEqual, type SettingsSnapshot } from "@openducktor/contracts";

export type DirtySections = {
  customAgentRoles: boolean;
  general: boolean;
  appearance: boolean;
  chat: boolean;
  notifications: boolean;
  reusablePrompts: boolean;
  globalGit: boolean;
  agentRuntimes?: boolean;
  kanban: boolean;
  autopilot: boolean;
  globalPrompts: boolean;
  repoSettings: boolean;
};

export const EMPTY_DIRTY_SECTIONS: DirtySections = {
  customAgentRoles: false,
  general: false,
  appearance: false,
  chat: false,
  notifications: false,
  reusablePrompts: false,
  globalGit: false,
  agentRuntimes: false,
  kanban: false,
  autopilot: false,
  globalPrompts: false,
  repoSettings: false,
};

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
  const dirtySections =
    open && baseline && draft
      ? changedSections(baseline, draft, hasPendingSecrets)
      : EMPTY_DIRTY_SECTIONS;
  const machineDirty = sharedFilesDirty || !!dirtySections.agentRuntimes;
  // Keep the same computer across settings pages while its edits are pending.
  const draftOwner = machineDirty ? runnerId : null;
  if (draft && owner !== draftOwner) setOwner(draftOwner);
  return {
    dirtySections,
    machineDirty,
    unavailableTargetError:
      snapshotState.unavailableTargetError ?? (machineDirty ? machine.reason : null),
    hasUnsavedChanges: sharedFilesDirty || hasAnyDirtySections(dirtySections),
  };
};

function changedSections(
  baseline: SettingsSnapshot,
  draft: SettingsSnapshot,
  hasPendingSecrets: boolean,
): DirtySections {
  return {
    customAgentRoles: different(baseline.customAgentRoles, draft.customAgentRoles),
    general: different(baseline.general, draft.general),
    appearance:
      different(baseline.appearance, draft.appearance) || different(baseline.system, draft.system),
    chat: different(baseline.chat, draft.chat),
    notifications: different(baseline.notifications, draft.notifications),
    reusablePrompts: different(baseline.reusablePrompts, draft.reusablePrompts),
    globalGit: different(baseline.git, draft.git),
    agentRuntimes:
      different(baseline.agentRuntimes, draft.agentRuntimes) ||
      different(baseline.runtimeProfiles ?? [], draft.runtimeProfiles ?? []) ||
      hasPendingSecrets,
    kanban: different(baseline.kanban, draft.kanban),
    autopilot: different(baseline.autopilot, draft.autopilot),
    globalPrompts:
      different(baseline.globalPromptOverrides, draft.globalPromptOverrides) ||
      different(baseline.globalPromptAppends, draft.globalPromptAppends),
    repoSettings: different(baseline.workspaces, draft.workspaces),
  };
}

const different = (left: JsonValue, right: JsonValue): boolean => !jsonValuesEqual(left, right);
