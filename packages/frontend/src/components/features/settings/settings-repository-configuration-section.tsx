import type { GitBranch, SettingsRepoConfig, WorkspaceRecord } from "@openducktor/contracts";
import { FolderOpen } from "lucide-react";
import { type ReactElement, useState } from "react";
import { DefaultTargetBranchField } from "@/components/features/repository/default-target-branch-field";
import { FolderPickerDialog } from "@/components/features/repository/folder-picker-dialog";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { CopyIconButton } from "@/components/ui/copy-icon-button";
import { WorkspaceTile } from "@/components/layout/workspace-tile";
import { useCopyToClipboard } from "@/lib/use-copy-to-clipboard";
import { SharingControl, SharingHint } from "./repository-sharing/sharing-control";
import { resolveFolderPickerInitialPath } from "./settings-repository-configuration-section-model";
import { WorkspaceTileFields } from "./settings-workspace-tile-fields";

const BRANCH_PREFIX = { name: "branchPrefix" } as const;
const TARGET_BRANCH = { name: "defaultTargetBranch" } as const;

type RepositoryConfigurationSectionProps = {
  selectedRepoConfig: SettingsRepoConfig | null;
  selectedRepoEffectiveWorktreeBasePath: string | null;
  /**
   * The live workspace: its repository image shows in place of the tile label, and its saved tile
   * color stays on the Custom swatch.
   */
  selectedWorkspace: Pick<WorkspaceRecord, "iconDataUrl" | "tileColor"> | null;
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
      <div className="grid gap-4 p-4">
        <RepositoryWorkspaceSection
          isDisabled={isDisabled}
          selectedRepoConfig={selectedRepoConfig}
          selectedWorkspace={selectedWorkspace}
          onPickRepoPath={() => setIsRepoPathPickerOpen(true)}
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
          description="Choose the directory where OpenDucktor should create managed worktrees for this repository."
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
  selectedWorkspace,
  onPickRepoPath,
  onUpdateSelectedRepoConfig,
}: {
  isDisabled: boolean;
  selectedRepoConfig: SettingsRepoConfig;
  selectedWorkspace: RepositoryConfigurationSectionProps["selectedWorkspace"];
  onPickRepoPath: () => void;
  onUpdateSelectedRepoConfig: UpdateSelectedRepoConfig;
}): ReactElement {
  const { copied, copyToClipboard } = useCopyToClipboard({
    getSuccessDescription: (workspaceId) => workspaceId,
    errorLogContext: "RepositoryWorkspaceSection",
  });
  const iconDataUrl = selectedWorkspace?.iconDataUrl ?? null;

  return (
    <div className="grid gap-4">
      <div className="grid gap-2">
        <Label htmlFor="repo-workspace-name">Workspace name</Label>
        <div className="flex items-center gap-3">
          <WorkspaceTile
            size="md"
            workspace={{
              workspaceName: selectedRepoConfig.workspaceName,
              abbreviation: selectedRepoConfig.abbreviation ?? null,
              tileColor: selectedRepoConfig.tileColor ?? null,
              iconDataUrl,
            }}
          />
          <Input
            id="repo-workspace-name"
            className="flex-1"
            value={selectedRepoConfig.workspaceName}
            disabled={isDisabled}
            onChange={(event) => {
              const workspaceName = event.currentTarget.value;
              onUpdateSelectedRepoConfig((repoConfig) => ({
                ...repoConfig,
                workspaceName,
              }));
            }}
          />
        </div>
        <div className="flex flex-wrap items-center gap-x-2 gap-y-1 text-xs text-muted-foreground">
          <span>
            ID <code className="font-mono text-foreground">{selectedRepoConfig.workspaceId}</code>
          </span>
          <CopyIconButton
            className="size-6"
            copied={copied}
            ariaLabel="Copy workspace ID"
            tooltipLabel="Copy workspace ID"
            tooltipSide="top"
            onClick={() => void copyToClipboard(selectedRepoConfig.workspaceId)}
          />
          <span>Agents and MCP clients use this ID.</span>
        </div>
      </div>

      <div className="grid gap-2">
        <Label htmlFor="repo-path">Repository folder</Label>
        <div className="flex items-center gap-2">
          <Input id="repo-path" className="flex-1" value={selectedRepoConfig.repoPath} readOnly />
          <Button
            type="button"
            variant="outline"
            disabled={isDisabled}
            onClick={() => void onPickRepoPath()}
          >
            <FolderOpen className="size-4" />
            Change folder
          </Button>
        </div>
        <p className="text-xs text-muted-foreground">
          Use a different Git repository folder if this workspace has moved on disk.
        </p>
      </div>

      {/* Mounting again for each workspace drops the custom color of the workspace that the user
          just left. */}
      <WorkspaceTileFields
        key={selectedRepoConfig.workspaceId}
        selectedRepoConfig={selectedRepoConfig}
        hasImage={iconDataUrl !== null}
        savedTileColor={selectedWorkspace?.tileColor ?? null}
        isDisabled={isDisabled}
        onUpdateSelectedRepoConfig={onUpdateSelectedRepoConfig}
      />
    </div>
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
    <div className="grid gap-2">
      <Label htmlFor="repo-worktree-path">Custom worktree folder (optional)</Label>
      <div className="flex items-center gap-2">
        <Input
          id="repo-worktree-path"
          className="flex-1"
          placeholder="/absolute/path/outside/repo"
          value={selectedRepoConfig.worktreeBasePath ?? ""}
          disabled={isDisabled}
          onChange={(event) => {
            const worktreeBasePath = event.currentTarget.value;
            onUpdateSelectedRepoConfig((repoConfig) => ({
              ...repoConfig,
              worktreeBasePath,
            }));
          }}
        />
        <Button
          type="button"
          size="icon"
          className="shrink-0 bg-primary text-primary-foreground hover:bg-primary/90"
          disabled={isDisabled}
          onClick={() => void onPickWorktreeBasePath()}
          aria-label="Pick worktree base path"
          title="Pick worktree base path"
        >
          <FolderOpen className="size-4" />
        </Button>
      </div>
      <p className="text-xs text-muted-foreground">
        Leave this blank to use the default worktree location for this repository.
      </p>
      <div className="rounded-md border border-border bg-well-50 p-3">
        <p className="text-xs font-medium text-foreground">Worktree location</p>
        <p className="mt-1 break-all font-mono text-xs text-muted-foreground">
          {selectedRepoEffectiveWorktreeBasePath ?? "Not available"}
        </p>
      </div>
    </div>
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
    <div className="grid gap-x-4 gap-y-2 md:grid-cols-2">
      <div className="grid content-start gap-2">
        <div className="flex min-h-6 items-center justify-between gap-2">
          <Label htmlFor="repo-branch-prefix">Branch prefix</Label>
          <SharingControl target={BRANCH_PREFIX} label="Branch prefix" />
        </div>
        <Input
          id="repo-branch-prefix"
          value={selectedRepoConfig.branchPrefix}
          disabled={isDisabled}
          onChange={(event) => {
            const nextBranchPrefix = event.currentTarget.value;
            onUpdateSelectedRepoConfig((repoConfig) => ({
              ...repoConfig,
              branchPrefix: nextBranchPrefix,
            }));
          }}
        />
        <SharingHint target={BRANCH_PREFIX} />
      </div>

      <DefaultTargetBranchField
        value={selectedRepoConfig.defaultTargetBranch}
        branches={branches}
        isLoading={isLoadingBranches}
        error={branchesError}
        disabled={isDisabled}
        labelAction={<SharingControl target={TARGET_BRANCH} label="Default target branch" />}
        hint={<SharingHint target={TARGET_BRANCH} />}
        onRetry={onRetryBranchesLoad}
        onChange={(defaultTargetBranch) =>
          onUpdateSelectedRepoConfig((repoConfig) => ({ ...repoConfig, defaultTargetBranch }))
        }
      />
    </div>
  );
}
