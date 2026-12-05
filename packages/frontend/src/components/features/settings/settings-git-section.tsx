import type { GitMergeMethod, GlobalGitConfig } from "@openducktor/contracts";
import type { ReactElement } from "react";
import {
  type SettingsSegmentedOption,
  SettingsSegmentedOptionRow,
} from "./settings-segmented-option-row";
import { SettingsSwitchRow } from "./settings-switch-row";

const MERGE_METHOD_OPTIONS: readonly SettingsSegmentedOption<GitMergeMethod>[] = [
  { value: "merge_commit", label: "Merge commit" },
  { value: "squash", label: "Squash" },
  { value: "rebase", label: "Rebase" },
];

type SettingsGitSectionProps = {
  git: GlobalGitConfig;
  disabled: boolean;
  onUpdateGit: (updater: (current: GlobalGitConfig) => GlobalGitConfig) => void;
};

export function SettingsGitSection({
  git,
  disabled,
  onUpdateGit,
}: SettingsGitSectionProps): ReactElement {
  return (
    <div className="grid gap-4 p-4">
      <div className="space-y-2">
        <h3 className="text-sm font-semibold text-foreground">Git defaults</h3>
        <p className="text-xs text-muted-foreground">
          Set the default direct-merge behavior and the cleanup that runs when a task closes.
        </p>
      </div>

      <SettingsSegmentedOptionRow
        title="Default merge method"
        description="Choose how a direct merge adds the task changes to the target branch."
        value={git.defaultMergeMethod}
        options={MERGE_METHOD_OPTIONS}
        disabled={disabled}
        onValueChange={(defaultMergeMethod) =>
          onUpdateGit((current) => ({ ...current, defaultMergeMethod }))
        }
      />

      <SettingsSwitchRow
        title="Remove task worktree on close"
        description="When a task closes, remove its worktree and local task branch."
        checked={git.removeWorktreeOnClose}
        disabled={disabled}
        ariaLabel="Remove task worktree on close"
        onCheckedChange={(removeWorktreeOnClose) =>
          onUpdateGit((current) => ({ ...current, removeWorktreeOnClose }))
        }
      />
    </div>
  );
}
