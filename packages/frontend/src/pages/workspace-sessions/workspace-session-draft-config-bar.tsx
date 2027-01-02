import type { RunnerChoice } from "@openducktor/frontend-core/queries/runners";
import { runnerPickerHint } from "@openducktor/frontend-core/connection/runner-selection";
import { RunnerPicker } from "@/components/features/runners/runner-picker";
import { hasRepository } from "@openducktor/frontend-core/workspaces/workspace-functions";
import type { WorkspaceRef, WorkspaceSessionLocation } from "@openducktor/contracts";
import { Bot, Folder, FolderGit2, GitBranch as GitBranchIcon, Settings2 } from "lucide-react";
import { type ReactElement, use, useState } from "react";
import { errorMessage } from "@openducktor/frontend-core/lib/errors";
import {
  targetBranchFromSelection,
  targetBranchSelectionValue,
} from "@openducktor/frontend-core/lib/target-branch";
import type { WorkspaceSessionDraftOptionsModel } from "@openducktor/frontend-core/workspace-sessions/create/use-workspace-session-draft-core";
import { NO_CUSTOM_AGENT_ROLE } from "@openducktor/frontend-core/workspace-sessions/create/workspace-session-role-choices";
import { hasActiveNewWorktreeError } from "@openducktor/frontend-core/workspace-sessions/create/workspace-session-draft-validation";
import { COMPOSER_QUIET_CONTROL_CLASS_NAME } from "@/components/features/agents/agent-chat/agent-chat-composer-surface";
import {
  type EditableSessionMcpControlProps,
  SessionMcpControl,
} from "@/components/features/agents/session-mcp/session-mcp-control";
import { BranchSelector } from "@/components/features/repository/branch-selector";
import { SettingsModalContext } from "@/components/features/settings/settings-modal-context";
import { Button } from "@/components/ui/button";
import { Combobox, type ComboboxOption } from "@/components/ui/combobox";
import { Label } from "@/components/ui/label";
import { cn } from "@/lib/utils";
import {
  DraftExistingWorktreePicker,
  DraftNewWorktreePopover,
} from "./workspace-session-draft-worktree-sections";

const LOCATION_OPTIONS: ComboboxOption[] = [
  {
    value: "local_repo_root",
    label: "Current checkout",
    description: "Work directly in the repository",
    icon: <Folder className="size-3.5" aria-hidden="true" />,
  },
  {
    value: "local_worktree",
    label: "New worktree",
    description: "Create an isolated branch worktree",
    icon: <GitBranchIcon className="size-3.5" aria-hidden="true" />,
  },
  {
    value: "existing_worktree",
    label: "Existing worktree",
    description: "Reuse another registered worktree",
    icon: <FolderGit2 className="size-3.5" aria-hidden="true" />,
  },
];

const FALLBACK_ROLE_OPTIONS: ComboboxOption[] = [{ value: NO_CUSTOM_AGENT_ROLE, label: "No role" }];

const isWorkspaceSessionLocation = (value: string): value is WorkspaceSessionLocation =>
  value === "local_repo_root" || value === "local_worktree" || value === "existing_worktree";

type DraftConfigurationBarProps = {
  optionsModel: WorkspaceSessionDraftOptionsModel;
  disabled: boolean;
};

/** No project has no work location and no target branch. */
type WithRepository = { withRepository: boolean };

function DraftInlineError({ message }: { message: string | null }): ReactElement | null {
  if (!message) return null;
  return (
    <p role="alert" className="wrap-anywhere text-xs text-destructive">
      {message}
    </p>
  );
}

function DraftInlineRetryAlert({
  message,
  retryLabel,
  disabled,
  onRetry,
}: {
  message: string;
  retryLabel: string;
  disabled: boolean;
  onRetry: () => void;
}): ReactElement {
  return (
    <div role="alert" className="flex items-center gap-2 text-[11px] text-destructive">
      <span className="flex-1">{message}</span>
      <Button type="button" size="sm" variant="outline" disabled={disabled} onClick={onRetry}>
        {retryLabel}
      </Button>
    </div>
  );
}

function DraftWorktreeFeedback({
  optionsModel,
  disabled,
}: DraftConfigurationBarProps): ReactElement | null {
  const { options, worktrees, fieldErrors, onSelectLocation } = optionsModel;
  if (options.location === "local_worktree") {
    return <DraftInlineError message={hasActiveNewWorktreeError(options.worktree, fieldErrors)} />;
  }
  if (options.location !== "existing_worktree") return null;
  if (worktrees.isError) {
    return (
      <DraftInlineRetryAlert
        message={`Could not load worktrees: ${errorMessage(worktrees.error)}`}
        retryLabel="Retry worktrees"
        disabled={disabled || worktrees.isFetching}
        onRetry={() => void worktrees.refetch()}
      />
    );
  }
  if (worktrees.isSuccess && worktrees.data.worktrees.length === 0) {
    return (
      <p
        role="status"
        className="flex flex-wrap items-center gap-1.5 text-[11px] text-muted-foreground"
      >
        <span>No other worktrees exist for this repository.</span>
        <button
          type="button"
          disabled={disabled}
          onClick={() => onSelectLocation("local_worktree")}
          className="font-medium text-foreground underline underline-offset-2 transition-colors hover:text-primary disabled:pointer-events-none disabled:opacity-50"
        >
          Switch to New worktree
        </button>
      </p>
    );
  }
  if (options.existingWorktreeDirectory !== null) {
    return <DraftInlineError message={fieldErrors.existingWorktree} />;
  }
  return null;
}

function DraftConfigurationFeedback({
  optionsModel,
  withRepository,
  disabled,
}: DraftConfigurationBarProps & WithRepository): ReactElement {
  const { roles, branches, fieldErrors } = optionsModel;
  return (
    <div className="flex flex-col gap-1.5 px-1 empty:hidden">
      {withRepository && <DraftWorktreeFeedback optionsModel={optionsModel} disabled={disabled} />}
      <DraftInlineError message={fieldErrors.targetBranch} />
      {fieldErrors.role && roles.isError ? (
        <DraftInlineRetryAlert
          message={fieldErrors.role}
          retryLabel="Retry roles"
          disabled={disabled}
          onRetry={() => void roles.refetch()}
        />
      ) : (
        <DraftInlineError message={fieldErrors.role} />
      )}
      {branches.isError ? (
        <DraftInlineRetryAlert
          message={`Could not load branches: ${errorMessage(branches.error)}`}
          retryLabel="Retry branches"
          disabled={disabled}
          onRetry={() => void branches.refetch()}
        />
      ) : null}
      <DraftInlineError message={fieldErrors.runtime} />
    </div>
  );
}

function DraftRolePicker({ optionsModel, disabled }: DraftConfigurationBarProps): ReactElement {
  const [open, setOpen] = useState(false);
  const settingsModal = use(SettingsModalContext);
  const { options, roles, roleChoices, onSelectRole } = optionsModel;
  const pickerDisabled = disabled || roles.isPending || roles.isError;
  const roleOptions: ComboboxOption[] = roleChoices ?? FALLBACK_ROLE_OPTIONS;

  return (
    <div className="flex min-w-0 items-center">
      <Label id="draft-custom-role-label" className="sr-only">
        Role
      </Label>
      <div className="relative min-w-0 max-w-[12rem]">
        <Bot
          className={cn(
            "pointer-events-none absolute left-2 top-1/2 size-3.5 -translate-y-1/2 text-muted-foreground",
            pickerDisabled && "opacity-50",
          )}
          aria-hidden="true"
        />
        <Combobox
          open={open}
          onOpenChange={setOpen}
          triggerAriaLabelledBy="draft-custom-role-label"
          value={options.customAgentRoleId ?? NO_CUSTOM_AGENT_ROLE}
          options={roleOptions}
          disabled={pickerDisabled}
          className="w-80"
          triggerClassName={cn(
            "h-8 w-full gap-1 rounded-lg border-transparent bg-transparent pl-7 pr-1 disabled:bg-transparent text-xs font-medium hover:bg-muted/70 [&>span]:pr-0",
            COMPOSER_QUIET_CONTROL_CLASS_NAME,
          )}
          onValueChange={onSelectRole}
          footer={
            settingsModal ? (
              <div className="border-t border-border p-1">
                <button
                  type="button"
                  onClick={() => {
                    setOpen(false);
                    settingsModal.openSettings({
                      deepLink: { kind: "global", section: "custom-agent-roles" },
                    });
                  }}
                  className="flex w-full items-center gap-2 rounded-sm px-2 py-1.5 text-xs font-medium text-muted-foreground transition-colors hover:bg-accent hover:text-accent-foreground"
                >
                  <Settings2 className="size-3.5 shrink-0" aria-hidden="true" />
                  <span>Manage roles…</span>
                </button>
              </div>
            ) : null
          }
        />
      </div>
    </div>
  );
}

const LOCATION_TRIGGER = cn(
  "h-8 w-auto max-w-full gap-1 rounded-lg border-transparent bg-transparent px-1.5 disabled:bg-transparent text-xs font-medium hover:bg-muted/70 [&>span]:pr-0",
  "@max-[20rem]/session-options:gap-0.5 @max-[20rem]/session-options:px-0.5",
  COMPOSER_QUIET_CONTROL_CLASS_NAME,
);

function DraftLocationPicker({ optionsModel, disabled }: DraftConfigurationBarProps) {
  const { options, onSelectLocation } = optionsModel;
  return (
    <div className="flex min-w-0 items-center">
      <Label id="draft-work-location-label" className="sr-only">
        Work location
      </Label>
      <Combobox
        triggerAriaLabelledBy="draft-work-location-label"
        value={options.location}
        options={LOCATION_OPTIONS}
        searchable={false}
        disabled={disabled}
        className="w-72"
        triggerClassName={LOCATION_TRIGGER}
        onValueChange={(next) => {
          if (isWorkspaceSessionLocation(next)) {
            onSelectLocation(next);
          }
        }}
      />
    </div>
  );
}

function DraftWorktreePicker({ optionsModel, disabled }: DraftConfigurationBarProps) {
  const { location } = optionsModel.options;
  if (location === "local_repo_root") return null;
  return (
    <div className="flex min-w-0 items-center gap-1">
      <span className="mx-0.5 h-3.5 w-px shrink-0 bg-border/70" aria-hidden="true" />
      {location === "local_worktree" ? (
        <DraftNewWorktreePopover optionsModel={optionsModel} disabled={disabled} />
      ) : (
        <DraftExistingWorktreePicker optionsModel={optionsModel} disabled={disabled} />
      )}
    </div>
  );
}

function DraftTargetBranchPicker({ optionsModel, disabled }: DraftConfigurationBarProps) {
  const { branches, effectiveTargetBranch, targetBranchChoices, onSelectTargetBranch } =
    optionsModel;
  return (
    <div className="flex min-w-0 items-center">
      <Label id="draft-target-branch-label" className="sr-only">
        Target branch
      </Label>
      <div className="min-w-0 max-w-[13rem]">
        <BranchSelector
          triggerAriaLabelledBy="draft-target-branch-label"
          value={effectiveTargetBranch ? targetBranchSelectionValue(effectiveTargetBranch) : ""}
          options={targetBranchChoices ?? []}
          placeholder={branches.isLoading ? "Loading…" : "Target branch"}
          disabled={disabled}
          popoverClassName="w-64"
          triggerClassName={cn(
            "h-8 gap-1 rounded-lg border-transparent bg-transparent pl-7 pr-1 disabled:bg-transparent text-xs font-medium hover:bg-muted/70 [&>span]:pr-0",
            COMPOSER_QUIET_CONTROL_CLASS_NAME,
          )}
          onValueChange={(selection) => onSelectTargetBranch(targetBranchFromSelection(selection))}
        />
      </div>
    </div>
  );
}

function DraftSessionOptions({
  optionsModel,
  mcpControl,
  withRepository,
  disabled,
}: DraftConfigurationBarProps & WithRepository & { mcpControl: EditableSessionMcpControlProps }) {
  return (
    <div className="ml-auto flex min-w-0 items-center justify-end gap-1">
      {withRepository && (
        <DraftTargetBranchPicker optionsModel={optionsModel} disabled={disabled} />
      )}
      <DraftRolePicker optionsModel={optionsModel} disabled={disabled} />
      <SessionMcpControl {...mcpControl} />
    </div>
  );
}

/** Every control keeps its place for each runner. An offline runner only disables them. */
export function DraftConfigurationBar({
  workspace,
  choice,
  onSelectRunner,
  optionsModel,
  mcpControl,
  disabled,
}: DraftConfigurationBarProps & {
  workspace: WorkspaceRef;
  choice: RunnerChoice;
  onSelectRunner: (runnerId: string) => void;
  mcpControl: EditableSessionMcpControlProps;
}): ReactElement {
  const blocked = disabled || !choice.ready;
  const withRepository = hasRepository(workspace);
  return (
    <section
      aria-label="Session options"
      className="@container/session-options flex min-w-0 flex-col gap-1 text-xs"
    >
      <div className="flex min-w-0 flex-wrap items-center gap-1">
        <div className="flex min-w-0 items-center gap-1">
          <RunnerPicker
            choice={choice}
            onSelect={onSelectRunner}
            disabled={disabled}
            showReason={false}
            className="max-w-48 @min-[42rem]/session-options:max-w-72"
            triggerClassName={LOCATION_TRIGGER}
          />
          {withRepository && <DraftLocationPicker optionsModel={optionsModel} disabled={blocked} />}
        </div>
        {withRepository && <DraftWorktreePicker optionsModel={optionsModel} disabled={blocked} />}
        <DraftSessionOptions
          optionsModel={optionsModel}
          mcpControl={mcpControl}
          withRepository={withRepository}
          disabled={blocked}
        />
      </div>
      {choice.ready && (
        <DraftConfigurationFeedback
          optionsModel={optionsModel}
          withRepository={withRepository}
          disabled={disabled}
        />
      )}
      {runnerPickerHint(choice.reason) && (
        <p role="status" className="px-2 text-xs text-muted-foreground">
          {choice.reason}
        </p>
      )}
    </section>
  );
}
