import type { GitBranch, SettingsRepoConfig, WorkspaceRecord } from "@openducktor/contracts";
import { FolderOpen } from "lucide-react";
import {
  type ComponentProps,
  type ReactElement,
  type ReactNode,
  useId,
  useLayoutEffect,
  useRef,
  useState,
} from "react";
import { DefaultTargetBranchField } from "@/components/features/repository/default-target-branch-field";
import { FolderPickerDialog } from "@/components/features/repository/folder-picker-dialog";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Tooltip, TooltipContent, TooltipProvider, TooltipTrigger } from "@/components/ui/tooltip";
import { CopyIconButton } from "@/components/ui/copy-icon-button";
import { useCopyToClipboard } from "@/lib/use-copy-to-clipboard";
import { SharingControl, SharingHint } from "./repository-sharing/sharing-control";
import { resolveFolderPickerInitialPath } from "./settings-repository-configuration-section-model";
import { WorkspaceTile } from "@/components/layout/workspace-tile";
import { WorkspaceTileFields } from "./settings-workspace-tile-fields";

const BRANCH_PREFIX = { name: "branchPrefix" } as const;
const TARGET_BRANCH = { name: "defaultTargetBranch" } as const;
/** A path field with its folder button. */
const PATH_ROW_CLASS_NAME = "grid grid-cols-[minmax(0,1fr)_auto] gap-2";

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
      <div className="grid gap-5 p-4">
        <ConfigurationGroup title="Workspace">
          <WorkspaceNameField
            isDisabled={isDisabled}
            selectedRepoConfig={selectedRepoConfig}
            iconDataUrl={selectedWorkspace?.iconDataUrl ?? null}
            onUpdateSelectedRepoConfig={onUpdateSelectedRepoConfig}
          />
          <WorkspaceTileFields
            selectedRepoConfig={selectedRepoConfig}
            hasImage={(selectedWorkspace?.iconDataUrl ?? null) !== null}
            isDisabled={isDisabled}
            onUpdateSelectedRepoConfig={onUpdateSelectedRepoConfig}
          />
          <WorkspaceIdField workspaceId={selectedRepoConfig.workspaceId} />
        </ConfigurationGroup>

        <ConfigurationGroup title="Folders">
          <div className="grid gap-2">
            <Label htmlFor="repo-path">Repository folder</Label>
            <div className={PATH_ROW_CLASS_NAME}>
              <PathInput id="repo-path" value={selectedRepoConfig.repoPath} readOnly />
              <FolderButton
                label="Change folder"
                isDisabled={isDisabled}
                onClick={() => setIsRepoPathPickerOpen(true)}
              />
            </div>
          </div>
          <RepositoryWorktreeBasePathSection
            isDisabled={isDisabled}
            selectedRepoConfig={selectedRepoConfig}
            selectedRepoEffectiveWorktreeBasePath={selectedRepoEffectiveWorktreeBasePath}
            onPickWorktreeBasePath={() => setIsFolderPickerOpen(true)}
            onUpdateSelectedRepoConfig={onUpdateSelectedRepoConfig}
          />
        </ConfigurationGroup>

        <ConfigurationGroup title="Branches">
          <RepositoryBranchSettingsSection
            selectedRepoConfig={selectedRepoConfig}
            branches={selectedRepoBranches}
            branchesError={selectedRepoBranchesError}
            isLoadingBranches={isLoadingSelectedRepoBranches}
            isDisabled={isDisabled}
            onRetryBranchesLoad={onRetrySelectedRepoBranchesLoad}
            onUpdateSelectedRepoConfig={onUpdateSelectedRepoConfig}
          />
        </ConfigurationGroup>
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

/** A titled group of fields. A line separates it from the group above it. */
function ConfigurationGroup({
  title,
  children,
}: {
  title: string;
  children: ReactNode;
}): ReactElement {
  const titleId = useId();
  return (
    <section
      aria-labelledby={titleId}
      className="grid min-w-0 gap-3 border-t border-border pt-5 first:border-t-0 first:pt-0"
    >
      <h3 id={titleId} className="text-sm font-semibold text-foreground">
        {title}
      </h3>
      {children}
    </section>
  );
}

/**
 * A path field that shows the end of a long path, where the folder name is. It scrolls to the end
 * when the path or the width changes, and when the field loses the focus.
 */
function PathInput({ value, onBlur, ...props }: ComponentProps<typeof Input>): ReactElement {
  const inputRef = useRef<HTMLInputElement>(null);
  useLayoutEffect(() => {
    const input = inputRef.current;
    if (!input || value === undefined) return;
    const scrollToEnd = (): void => {
      if (document.activeElement !== input) input.scrollLeft = input.scrollWidth;
    };
    scrollToEnd();
    // A new width, such as a narrower window, shows the start again, so the field scrolls back.
    const observer = new ResizeObserver(scrollToEnd);
    observer.observe(input);
    return () => observer.disconnect();
  }, [value]);

  return (
    <Input
      ref={inputRef}
      value={value}
      onBlur={(event) => {
        event.currentTarget.scrollLeft = event.currentTarget.scrollWidth;
        onBlur?.(event);
      }}
      {...props}
    />
  );
}

/** The folder button of a path field. A narrow window shows only its icon. */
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
    <TooltipProvider>
      <Tooltip>
        <TooltipTrigger asChild>
          <Button
            type="button"
            variant="outline"
            className="max-sm:size-9 max-sm:px-0 sm:w-40"
            disabled={isDisabled}
            onClick={onClick}
          >
            <FolderOpen className="size-4" />
            <span className="max-sm:sr-only">{label}</span>
          </Button>
        </TooltipTrigger>
        <TooltipContent side="top">{label}</TooltipContent>
      </Tooltip>
    </TooltipProvider>
  );
}

/** The workspace name, with the tile that marks the workspace in the app before it. */
function WorkspaceNameField({
  isDisabled,
  selectedRepoConfig,
  iconDataUrl,
  onUpdateSelectedRepoConfig,
}: {
  isDisabled: boolean;
  selectedRepoConfig: SettingsRepoConfig;
  iconDataUrl: string | null;
  onUpdateSelectedRepoConfig: UpdateSelectedRepoConfig;
}): ReactElement {
  return (
    <div className="grid gap-2">
      <Label htmlFor="repo-workspace-name">Name</Label>
      <div className="flex items-center gap-2">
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
    </div>
  );
}

function WorkspaceIdField({ workspaceId }: { workspaceId: string }): ReactElement {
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
          className="size-9"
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
      <Label htmlFor="repo-worktree-path">Worktree folder</Label>
      <div className={PATH_ROW_CLASS_NAME}>
        <PathInput
          id="repo-worktree-path"
          placeholder={selectedRepoEffectiveWorktreeBasePath ?? "/absolute/path/outside/repo"}
          value={selectedRepoConfig.worktreeBasePath ?? ""}
          disabled={isDisabled}
          aria-describedby="repo-worktree-path-hint"
          onChange={(event) => {
            const worktreeBasePath = event.currentTarget.value;
            onUpdateSelectedRepoConfig((repoConfig) => ({
              ...repoConfig,
              worktreeBasePath,
            }));
          }}
        />
        <FolderButton
          label="Choose folder"
          isDisabled={isDisabled}
          onClick={onPickWorktreeBasePath}
        />
      </div>
      <p id="repo-worktree-path-hint" className="text-xs text-muted-foreground">
        Leave it blank to use the default folder.
      </p>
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
    <div className="grid gap-3 md:grid-cols-2">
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
