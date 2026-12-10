import type { GitBranch, SettingsRepoConfig, WorkspaceRecord } from "@openducktor/contracts";
import { FolderOpen } from "lucide-react";
import { type ReactElement, useState } from "react";
import { TargetBranchSelect } from "@/components/features/repository/default-target-branch-field";
import { FolderPickerDialog } from "@/components/features/repository/folder-picker-dialog";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { CopyIconButton } from "@/components/ui/copy-icon-button";
import { useCopyToClipboard } from "@/lib/use-copy-to-clipboard";
import { SharingControl, SharingHint } from "./repository-sharing/sharing-control";
import { resolveFolderPickerInitialPath } from "./settings-repository-configuration-section-model";
import { SettingsCard, SettingsCardRow } from "./settings-card-row";
import { WorkspaceTileCard } from "./settings-workspace-tile-card";

const BRANCH_PREFIX = { name: "branchPrefix" } as const;
const TARGET_BRANCH = { name: "defaultTargetBranch" } as const;

type RepositoryConfigurationSectionProps = {
  selectedRepoConfig: SettingsRepoConfig | null;
  selectedRepoEffectiveWorktreeBasePath: string | null;
  /** The live workspace: its repository image shows in place of the tile letters. */
  selectedWorkspace: Pick<WorkspaceRecord, "iconDataUrl"> | null;
  selectedRepoBranches: GitBranch[];
  selectedRepoBranchesError: string | null;
  loadingState: {
    isLoadingSettings: boolean;
    isSaving: boolean;
    isLoadingSelectedRepoBranches: boolean;
  };
  onRetrySelectedRepoBranchesLoad: () => void;
  onUpdateSelectedRepoConfig: (
    updater: (current: SettingsRepoConfig) => SettingsRepoConfig,
  ) => void;
};

type UpdateSelectedRepoConfig = RepositoryConfigurationSectionProps["onUpdateSelectedRepoConfig"];

export function RepositoryConfigurationSection({
  selectedRepoConfig,
  selectedRepoEffectiveWorktreeBasePath,
  selectedWorkspace,
  selectedRepoBranches,
  selectedRepoBranchesError,
  loadingState,
  onRetrySelectedRepoBranchesLoad,
  onUpdateSelectedRepoConfig,
}: RepositoryConfigurationSectionProps): ReactElement {
  const [isFolderPickerOpen, setIsFolderPickerOpen] = useState(false);
  const [isRepoPathPickerOpen, setIsRepoPathPickerOpen] = useState(false);
  const { isLoadingSettings, isSaving, isLoadingSelectedRepoBranches } = loadingState;
  const isDisabled = isLoadingSettings || isSaving;

  if (!selectedRepoConfig) {
    return (
      <div className="rounded-md border border-warning-border bg-warning-surface p-3 text-sm text-warning-surface-foreground">
        Select a repository to edit repository settings.
      </div>
    );
  }

  const folderPickerInitialPath = resolveFolderPickerInitialPath(
    selectedRepoConfig,
    selectedRepoEffectiveWorktreeBasePath,
  );

  return (
    <>
      <div className="grid gap-6 p-4">
        <RepositoryWorkspaceSection
          isDisabled={isDisabled}
          selectedRepoConfig={selectedRepoConfig}
          onPickRepoPath={() => setIsRepoPathPickerOpen(true)}
          onUpdateSelectedRepoConfig={onUpdateSelectedRepoConfig}
        />

        <WorkspaceTileCard
          selectedRepoConfig={selectedRepoConfig}
          iconDataUrl={selectedWorkspace?.iconDataUrl ?? null}
          isDisabled={isDisabled}
          onUpdateSelectedRepoConfig={onUpdateSelectedRepoConfig}
        />

        <RepositoryWorktreeBasePathSection
          isDisabled={isDisabled}
          selectedRepoConfig={selectedRepoConfig}
          selectedRepoEffectiveWorktreeBasePath={selectedRepoEffectiveWorktreeBasePath}
          onPickWorktreeBasePath={() => setIsFolderPickerOpen(true)}
          onUpdateSelectedRepoConfig={onUpdateSelectedRepoConfig}
        />

        <RepositoryBranchSettingsSection
          selectedRepoConfig={selectedRepoConfig}
          branches={selectedRepoBranches}
          branchesError={selectedRepoBranchesError}
          isLoadingBranches={isLoadingSelectedRepoBranches}
          isDisabled={isDisabled}
          onRetryBranchesLoad={onRetrySelectedRepoBranchesLoad}
          onUpdateSelectedRepoConfig={onUpdateSelectedRepoConfig}
        />
      </div>

      {isFolderPickerOpen ? (
        <FolderPickerDialog
          open={isFolderPickerOpen}
          onOpenChange={setIsFolderPickerOpen}
          title="Choose a worktree folder"
          description="OpenDucktor creates the worktrees of this repository in this folder."
          confirmLabel="Use this folder"
          {...(folderPickerInitialPath
            ? {
                initialPath: folderPickerInitialPath,
              }
            : {})}
          onConfirm={async (path) => {
            onUpdateSelectedRepoConfig((repoConfig) => ({
              ...repoConfig,
              worktreeBasePath: path,
            }));
          }}
        />
      ) : null}

      {isRepoPathPickerOpen ? (
        <FolderPickerDialog
          open={isRepoPathPickerOpen}
          onOpenChange={setIsRepoPathPickerOpen}
          title="Change repository folder"
          description="Choose this workspace's repository folder. Its ID stays the same."
          confirmLabel="Use this repository"
          initialPath={selectedRepoConfig.repoPath}
          requireGitRepo
          onConfirm={async (path) => {
            onUpdateSelectedRepoConfig((repoConfig) => ({
              ...repoConfig,
              repoPath: path,
            }));
          }}
        />
      ) : null}
    </>
  );
}

function RepositoryWorkspaceSection({
  isDisabled,
  selectedRepoConfig,
  onPickRepoPath,
  onUpdateSelectedRepoConfig,
}: {
  isDisabled: boolean;
  selectedRepoConfig: SettingsRepoConfig;
  onPickRepoPath: () => void;
  onUpdateSelectedRepoConfig: UpdateSelectedRepoConfig;
}): ReactElement {
  const { copied, copyToClipboard } = useCopyToClipboard({
    getSuccessDescription: (workspaceId) => workspaceId,
    errorLogContext: "RepositoryWorkspaceSection",
  });

  return (
    <SettingsCard title="Workspace">
      <SettingsCardRow
        label={<Label htmlFor="repo-workspace-name">Workspace name</Label>}
        descriptionId="repo-workspace-name-description"
        description="The name shows in the workspace rail, the sidebar, and session lists."
      >
        <Input
          id="repo-workspace-name"
          value={selectedRepoConfig.workspaceName}
          disabled={isDisabled}
          aria-describedby="repo-workspace-name-description"
          onChange={(event) => {
            const workspaceName = event.currentTarget.value;
            onUpdateSelectedRepoConfig((repoConfig) => ({
              ...repoConfig,
              workspaceName,
            }));
          }}
        />
      </SettingsCardRow>

      <SettingsCardRow
        label={<Label htmlFor="repo-workspace-id">Workspace ID</Label>}
        descriptionId="repo-workspace-id-description"
        description="Agents and MCP clients use this ID. You cannot change it."
      >
        <div className="flex items-center gap-2">
          <Input
            id="repo-workspace-id"
            className="flex-1 font-mono"
            value={selectedRepoConfig.workspaceId}
            readOnly
            aria-describedby="repo-workspace-id-description"
          />
          <CopyIconButton
            className="size-9"
            copied={copied}
            ariaLabel="Copy workspace ID"
            tooltipLabel="Copy workspace ID"
            tooltipSide="top"
            onClick={() => void copyToClipboard(selectedRepoConfig.workspaceId)}
          />
        </div>
      </SettingsCardRow>

      <SettingsCardRow
        label={<Label id="repo-path-label">Repository folder</Label>}
        descriptionId="repo-path-description"
        description="Change it if you moved the repository."
      >
        <div className="flex items-center gap-2">
          <RepositoryPathField path={selectedRepoConfig.repoPath} />
          <FolderButton
            label="Change repository folder"
            isDisabled={isDisabled}
            onClick={onPickRepoPath}
          />
        </div>
      </SettingsCardRow>
    </SettingsCard>
  );
}

/**
 * The read-only repository path, in the look of a read-only field. A long path loses its start, not
 * the folder name at its end, and the ellipsis marks the cut.
 */
function RepositoryPathField({ path }: { path: string }): ReactElement {
  return (
    <div
      id="repo-path"
      role="textbox"
      aria-readonly="true"
      aria-labelledby="repo-path-label"
      aria-describedby="repo-path-description"
      title={path}
      dir="rtl"
      className="h-9 min-w-0 flex-1 truncate rounded-md border border-field-read-only-border bg-field-read-only px-3 font-mono text-sm leading-[2.125rem] text-muted-foreground shadow-sm"
    >
      <bdi>{path}</bdi>
    </div>
  );
}

/** The square button that opens a folder picker. */
function FolderButton({
  label,
  isDisabled,
  onClick,
}: {
  label: string;
  isDisabled: boolean;
  onClick: () => void;
}): ReactElement {
  return (
    <Button
      type="button"
      variant="outline"
      size="icon"
      className="size-9 shrink-0"
      disabled={isDisabled}
      onClick={onClick}
      aria-label={label}
      title={label}
    >
      <FolderOpen className="size-4" />
    </Button>
  );
}

function RepositoryWorktreeBasePathSection({
  isDisabled,
  selectedRepoConfig,
  selectedRepoEffectiveWorktreeBasePath,
  onPickWorktreeBasePath,
  onUpdateSelectedRepoConfig,
}: {
  isDisabled: boolean;
  selectedRepoConfig: SettingsRepoConfig;
  selectedRepoEffectiveWorktreeBasePath: string | null;
  onPickWorktreeBasePath: () => void;
  onUpdateSelectedRepoConfig: UpdateSelectedRepoConfig;
}): ReactElement {
  return (
    <SettingsCard title="Worktrees">
      <SettingsCardRow
        label={<Label htmlFor="repo-worktree-path">Worktree folder</Label>}
        descriptionId="repo-worktree-path-description"
        description={
          <>
            <span className="block">
              OpenDucktor creates the worktrees of this repository in this folder. Leave it blank to
              use the default folder.
            </span>
            {selectedRepoEffectiveWorktreeBasePath === null ? null : (
              <span
                className="mt-1 flex min-w-0 gap-1"
                title={selectedRepoEffectiveWorktreeBasePath}
              >
                <span className="shrink-0">In use:</span>
                <span dir="rtl" className="min-w-0 truncate font-mono">
                  <bdi>{selectedRepoEffectiveWorktreeBasePath}</bdi>
                </span>
              </span>
            )}
          </>
        }
      >
        <div className="flex items-center gap-2">
          <Input
            id="repo-worktree-path"
            className="flex-1"
            placeholder="Default folder"
            value={selectedRepoConfig.worktreeBasePath ?? ""}
            disabled={isDisabled}
            aria-describedby="repo-worktree-path-description"
            onChange={(event) => {
              const worktreeBasePath = event.currentTarget.value;
              onUpdateSelectedRepoConfig((repoConfig) => ({
                ...repoConfig,
                worktreeBasePath,
              }));
            }}
          />
          <FolderButton
            label="Choose worktree folder"
            isDisabled={isDisabled}
            onClick={onPickWorktreeBasePath}
          />
        </div>
      </SettingsCardRow>
    </SettingsCard>
  );
}

function RepositoryBranchSettingsSection({
  selectedRepoConfig,
  branches,
  branchesError,
  isLoadingBranches,
  isDisabled,
  onRetryBranchesLoad,
  onUpdateSelectedRepoConfig,
}: {
  selectedRepoConfig: SettingsRepoConfig;
  branches: GitBranch[];
  branchesError: string | null;
  isLoadingBranches: boolean;
  isDisabled: boolean;
  onRetryBranchesLoad: () => void;
  onUpdateSelectedRepoConfig: UpdateSelectedRepoConfig;
}): ReactElement {
  return (
    <SettingsCard title="Branches">
      <SettingsCardRow
        label={
          <div className="flex min-h-6 flex-wrap items-center gap-x-3 gap-y-1">
            <Label htmlFor="repo-branch-prefix">Branch prefix</Label>
            <SharingControl target={BRANCH_PREFIX} label="Branch prefix" />
          </div>
        }
        descriptionId="repo-branch-prefix-description"
        description={
          <>
            <span className="block">Task branch names start with this prefix.</span>
            <SharingHint target={BRANCH_PREFIX} className="mt-1" />
          </>
        }
      >
        <Input
          id="repo-branch-prefix"
          value={selectedRepoConfig.branchPrefix}
          disabled={isDisabled}
          aria-describedby="repo-branch-prefix-description"
          onChange={(event) => {
            const nextBranchPrefix = event.currentTarget.value;
            onUpdateSelectedRepoConfig((repoConfig) => ({
              ...repoConfig,
              branchPrefix: nextBranchPrefix,
            }));
          }}
        />
      </SettingsCardRow>

      <SettingsCardRow
        label={
          <div className="flex min-h-6 flex-wrap items-center gap-x-3 gap-y-1">
            <Label id="repo-target-branch-label">Default target branch</Label>
            <SharingControl target={TARGET_BRANCH} label="Default target branch" />
          </div>
        }
        descriptionId="repo-target-branch-description"
        description={
          <>
            <span className="block">Task work starts from this branch and merges into it.</span>
            <SharingHint target={TARGET_BRANCH} className="mt-1" />
          </>
        }
      >
        <TargetBranchSelect
          value={selectedRepoConfig.defaultTargetBranch}
          branches={branches}
          isLoading={isLoadingBranches}
          error={branchesError}
          disabled={isDisabled}
          labelId="repo-target-branch-label"
          descriptionId="repo-target-branch-description"
          onRetry={onRetryBranchesLoad}
          onChange={(defaultTargetBranch) =>
            onUpdateSelectedRepoConfig((repoConfig) => ({ ...repoConfig, defaultTargetBranch }))
          }
        />
      </SettingsCardRow>
    </SettingsCard>
  );
}
