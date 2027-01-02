import {
  type GitBranch,
  type GitTargetBranch,
  type SettingsRepoConfig,
  type WorkspaceRecord,
} from "@openducktor/contracts";
import { isEditableWorkspace } from "@openducktor/frontend-core/workspaces/workspace-functions";
import { memo, type ReactElement, type ReactNode, useId } from "react";
import { useRunnerIdentity } from "@openducktor/frontend-core/queries/runners";
import { DefaultTargetBranchField } from "@/components/features/repository/default-target-branch-field";
import { Input } from "@/components/ui/input";
import { RunnerIcon, RunnerLabel } from "@/components/features/runners/runner-owner";
import { Label } from "@/components/ui/label";
import { CopyIconButton } from "@/components/ui/copy-icon-button";
import { useCopyToClipboard } from "@/lib/use-copy-to-clipboard";
import { BranchAutoUpdateSettings } from "./settings-branch-auto-update";
import { SharingControl, SharingHint } from "./repository-sharing/sharing-control";
import { WorkspaceTile } from "@/components/layout/workspace-tile";
import { type RepositoryRunner, RepositoryRunnerFolders } from "./settings-repository-runner";
import { WorkspaceTileFields } from "./settings-workspace-tile-fields";

const BRANCH_PREFIX = { name: "branchPrefix" } as const;
const TARGET_BRANCH = { name: "defaultTargetBranch" } as const;
type RepositoryConfigurationSectionProps = {
  selectedRepoConfig: SettingsRepoConfig;
  /** The live workspace: its repository image shows in place of the tile letters. */
  selectedWorkspace: Pick<WorkspaceRecord, "iconDataUrl"> | null;
  /** The runner that keeps the folders. Null for a repository without a linked runner. */
  repositoryRunner?: RepositoryRunner | null;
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
  selectedWorkspace,
  repositoryRunner = null,
  selectedRepoBranches,
  selectedRepoBranchesError,
  loadingState,
  onRetrySelectedRepoBranchesLoad,
  onUpdateSelectedRepoConfig,
}: RepositoryConfigurationSectionProps): ReactElement {
  const { isLoadingSettings, isSaving, isLoadingSelectedRepoBranches } = loadingState;
  const isDisabled = isLoadingSettings || isSaving;

  const iconDataUrl = selectedWorkspace?.iconDataUrl ?? null;
  const { workspaceId } = selectedRepoConfig;
  // The name and the tile of No project are fixed, and it has no folders and no branches.
  if (!isEditableWorkspace(selectedRepoConfig))
    return (
      <div className="grid gap-5 p-4">
        <ConfigurationGroup title="Workspace">
          <WorkspaceIdField workspaceId={workspaceId} />
        </ConfigurationGroup>
      </div>
    );
  return (
    <div className="grid gap-5 p-4">
      <ConfigurationGroup title="Workspace">
        <WorkspaceNameField
          workspaceId={workspaceId}
          workspaceName={selectedRepoConfig.workspaceName}
          abbreviation={selectedRepoConfig.abbreviation ?? null}
          tileColor={selectedRepoConfig.tileColor ?? null}
          iconDataUrl={iconDataUrl}
          isDisabled={isDisabled}
          onUpdateSelectedRepoConfig={onUpdateSelectedRepoConfig}
        />
        <WorkspaceTileFields
          workspaceId={workspaceId}
          workspaceName={selectedRepoConfig.workspaceName}
          abbreviation={selectedRepoConfig.abbreviation ?? null}
          tileColor={selectedRepoConfig.tileColor ?? null}
          hasImage={iconDataUrl !== null}
          isDisabled={isDisabled}
          onUpdateSelectedRepoConfig={onUpdateSelectedRepoConfig}
        />
        <WorkspaceIdField workspaceId={workspaceId} />
      </ConfigurationGroup>

      {repositoryRunner && <FoldersGroup {...repositoryRunner} />}

      <ConfigurationGroup title="Branches">
        <BranchFields
          branchPrefix={selectedRepoConfig.branchPrefix}
          defaultTargetBranch={selectedRepoConfig.defaultTargetBranch}
          branches={selectedRepoBranches}
          branchesError={selectedRepoBranchesError}
          isLoadingBranches={isLoadingSelectedRepoBranches}
          isDisabled={isDisabled}
          onRetryBranchesLoad={onRetrySelectedRepoBranchesLoad}
          onUpdateSelectedRepoConfig={onUpdateSelectedRepoConfig}
        />
        <BranchAutoUpdateSettings
          value={selectedRepoConfig.branchAutoUpdate}
          disabled={isDisabled}
          onChange={(branchAutoUpdate) =>
            onUpdateSelectedRepoConfig((repoConfig) => ({ ...repoConfig, branchAutoUpdate }))
          }
        />
      </ConfigurationGroup>
    </div>
  );
}

/** A titled group of fields. A line separates it from the group above it. */
function ConfigurationGroup({
  title,
  children,
}: {
  title: ReactNode;
  children: ReactNode;
}): ReactElement {
  const titleId = useId();
  return (
    <section
      aria-labelledby={titleId}
      className="grid min-w-0 gap-3 border-t border-border pt-5 first:border-t-0 first:pt-0"
    >
      <h3 id={titleId} className="text-sm font-semibold text-foreground [overflow-wrap:anywhere]">
        {title}
      </h3>
      {children}
    </section>
  );
}

/** The folders of the repository. The title names the runner, unless it is the only one in use. */
function FoldersGroup(repositoryRunner: RepositoryRunner): ReactElement {
  const identity = useRunnerIdentity(repositoryRunner.runner.runnerId);
  return (
    <ConfigurationGroup
      title={
        identity ? (
          <>
            Folders on <RunnerLabel identity={identity} />
            {identity.status === "offline" ? (
              <RunnerIcon status="offline" className="ml-2 align-[-0.125em]" />
            ) : null}
          </>
        ) : (
          "Folders"
        )
      }
    >
      <RepositoryRunnerFolders {...repositoryRunner} />
    </ConfigurationGroup>
  );
}

/** The workspace name, with the tile that marks the workspace in the app before it. */
const WorkspaceNameField = memo(function WorkspaceNameField({
  workspaceId,
  workspaceName,
  abbreviation,
  tileColor,
  iconDataUrl,
  isDisabled,
  onUpdateSelectedRepoConfig,
}: {
  workspaceId: string;
  workspaceName: string;
  abbreviation: string | null;
  tileColor: string | null;
  iconDataUrl: string | null;
  isDisabled: boolean;
  onUpdateSelectedRepoConfig: UpdateSelectedRepoConfig;
}): ReactElement {
  return (
    <div className="grid gap-2">
      <Label htmlFor="repo-workspace-name">Name</Label>
      <div className="flex items-center gap-2">
        <WorkspaceTile
          size="md"
          workspace={{ workspaceId, workspaceName, abbreviation, tileColor, iconDataUrl }}
        />
        <Input
          id="repo-workspace-name"
          className="flex-1"
          value={workspaceName}
          disabled={isDisabled}
          onChange={(event) => {
            const nextWorkspaceName = event.currentTarget.value;
            onUpdateSelectedRepoConfig((repoConfig) => ({
              ...repoConfig,
              workspaceName: nextWorkspaceName,
            }));
          }}
        />
      </div>
    </div>
  );
});

const WorkspaceIdField = memo(function WorkspaceIdField({
  workspaceId,
}: {
  workspaceId: string;
}): ReactElement {
  const { copied, copyToClipboard } = useCopyToClipboard({
    getSuccessDescription: (copiedId) => copiedId,
    errorLogContext: "WorkspaceIdField",
  });

  return (
    <div className="grid gap-2">
      <Label htmlFor="repo-workspace-id">ID</Label>
      <div className="flex items-center gap-2">
        <Input
          id="repo-workspace-id"
          className="flex-1"
          value={workspaceId}
          readOnly
          aria-describedby="repo-workspace-id-hint"
        />
        <CopyIconButton
          className="size-9 border-0 bg-transparent shadow-none hover:bg-transparent"
          copied={copied}
          ariaLabel="Copy workspace ID"
          tooltipLabel="Copy workspace ID"
          tooltipSide="top"
          onClick={() => void copyToClipboard(workspaceId)}
        />
      </div>
      <p id="repo-workspace-id-hint" className="text-xs text-muted-foreground">
        Agents and MCP clients use this ID. You cannot change it.
      </p>
    </div>
  );
});

const BranchFields = memo(function BranchFields({
  branchPrefix,
  defaultTargetBranch,
  branches,
  branchesError,
  isLoadingBranches,
  isDisabled,
  onRetryBranchesLoad,
  onUpdateSelectedRepoConfig,
}: {
  branchPrefix: string;
  defaultTargetBranch: GitTargetBranch | null;
  branches: GitBranch[];
  branchesError: string | null;
  isLoadingBranches: boolean;
  isDisabled: boolean;
  onRetryBranchesLoad: () => void;
  onUpdateSelectedRepoConfig: UpdateSelectedRepoConfig;
}): ReactElement {
  return (
    <div className="grid gap-3 md:grid-cols-2">
      <div className="grid content-start gap-2">
        <div className="flex min-h-6 items-center justify-between gap-2">
          <Label htmlFor="repo-branch-prefix">Branch prefix</Label>
          <SharingControl target={BRANCH_PREFIX} label="Branch prefix" />
        </div>
        <Input
          id="repo-branch-prefix"
          value={branchPrefix}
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
        value={defaultTargetBranch}
        branches={branches}
        isLoading={isLoadingBranches}
        error={branchesError}
        disabled={isDisabled}
        labelAction={<SharingControl target={TARGET_BRANCH} label="Default target branch" />}
        hint={<SharingHint target={TARGET_BRANCH} />}
        onRetry={onRetryBranchesLoad}
        onChange={(nextTargetBranch) =>
          onUpdateSelectedRepoConfig((repoConfig) => ({
            ...repoConfig,
            defaultTargetBranch: nextTargetBranch,
          }))
        }
      />
    </div>
  );
});
