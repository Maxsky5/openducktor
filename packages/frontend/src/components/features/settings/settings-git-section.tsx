import {
  type GitMergeMethod,
  type GlobalGitConfig,
  REMOTE_SESSION_PULL_REQUESTS_CAPABILITY,
  sessionPullRequestMergeActionSchema,
} from "@openducktor/contracts";
import { useHostCapability } from "@openducktor/frontend-core/connection/use-host-capability";
import {
  GLOBAL_SESSION_PULL_REQUEST_MERGE_ACTION_LABEL,
  SESSION_PULL_REQUEST_MERGE_ACTION_DESCRIPTIONS,
  SESSION_PULL_REQUEST_MERGE_ACTION_LABELS,
  SESSION_PULL_REQUEST_MERGE_ACTIONS,
} from "@openducktor/frontend-core/sessions/pull-requests/session-pull-request-merge-action";
import type { ReactElement } from "react";
import { Combobox } from "@/components/ui/combobox";
import {
  type SettingsSegmentedOption,
  SettingsSegmentedOptionRow,
} from "./settings-segmented-option-row";
import { SettingsSwitchRow } from "./settings-switch-row";

const SESSION_MERGE_ACTION_OPTIONS = SESSION_PULL_REQUEST_MERGE_ACTIONS.map((action) => ({
  value: action,
  label: SESSION_PULL_REQUEST_MERGE_ACTION_LABELS[action],
  description: SESSION_PULL_REQUEST_MERGE_ACTION_DESCRIPTIONS[action],
}));
const SESSION_MERGE_ACTION_LABEL_ID = "settings-session-pull-request-merge-action-label";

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
  // An older host has no session pull requests, so it shows no session choice.
  const supportsSessionPullRequests = useHostCapability(REMOTE_SESSION_PULL_REQUESTS_CAPABILITY);
  return (
    <div className="grid gap-4 p-4">
      <div className="space-y-2">
        <h3 className="text-sm font-semibold text-foreground">Git defaults</h3>
        <p className="text-xs text-muted-foreground">
          Set the default direct-merge behavior, the cleanup that runs when a task closes, and what
          happens when the pull request of a session merges.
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

      {supportsSessionPullRequests ? (
        <div className="grid gap-3 rounded-md border border-border bg-card p-4 sm:grid-cols-[minmax(0,1fr)_minmax(14rem,auto)] sm:items-center">
          <div className="flex min-w-0 flex-col gap-1">
            <p id={SESSION_MERGE_ACTION_LABEL_ID} className="text-sm font-medium text-foreground">
              {GLOBAL_SESSION_PULL_REQUEST_MERGE_ACTION_LABEL}
            </p>
            <p className="text-xs text-muted-foreground">
              The pull request sync can archive a Workspace Session when its pull request merges.
              Each session can change this choice.
            </p>
          </div>
          <Combobox
            value={git.sessionPullRequestMergeAction}
            options={SESSION_MERGE_ACTION_OPTIONS}
            searchable={false}
            disabled={disabled}
            triggerAriaLabelledBy={SESSION_MERGE_ACTION_LABEL_ID}
            onValueChange={(value) => {
              const parsed = sessionPullRequestMergeActionSchema.safeParse(value);
              if (!parsed.success) return;
              onUpdateGit((current) => ({
                ...current,
                sessionPullRequestMergeAction: parsed.data,
              }));
            }}
          />
        </div>
      ) : null}
    </div>
  );
}
