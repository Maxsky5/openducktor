import {
  checkoutForRunner,
  type GitBranch,
  type GitTargetBranch,
  type SettingsRepoConfig,
  type WorkspaceRecord,
} from "@openducktor/contracts";
import { FolderOpen } from "lucide-react";
import {
  type ComponentProps,
  memo,
  type ReactElement,
  type ReactNode,
  useCallback,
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
  runnerId?: string | null;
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
type RepoCheckoutEdit = Partial<NonNullable<SettingsRepoConfig["checkouts"][number]["checkout"]>>;

const updateCheckout =
  (runnerId: string | undefined, edit: RepoCheckoutEdit) =>
  (config: SettingsRepoConfig): SettingsRepoConfig => ({
    ...config,
    checkouts: config.checkouts.map((binding) =>
      binding.runnerId === runnerId && binding.checkout
        ? { ...binding, checkout: { ...binding.checkout, ...edit } }
        : binding,
    ),
  });

function CheckoutFolderPicker({
  kind,
  checkout,
  config,
  effectiveBase,
  onClose,
  onUpdate,
}: {
  kind: "worktree" | "repository";
  checkout: NonNullable<SettingsRepoConfig["checkouts"][number]["checkout"]> & { runnerId: string };
  config: SettingsRepoConfig;
  effectiveBase: string | null;
  onClose(): void;
  onUpdate: UpdateSelectedRepoConfig;
}) {
  const repository = kind === "repository";
  return (
    <FolderPickerDialog
      runnerId={checkout.runnerId}
      open
      onOpenChange={(open) => {
        if (!open) onClose();
      }}
      title={repository ? "Change repository folder" : "Choose a worktree folder"}
      description={
        repository
          ? "Changing the folder clears trust on this runner. Review the shared files when you open the new folder."
          : "OpenDucktor creates the worktrees of this repository in this folder."
      }
      confirmLabel={repository ? "Use this repository" : "Use this folder"}
      initialPath={
        repository
          ? checkout.repoPath
          : resolveFolderPickerInitialPath(config, effectiveBase, checkout.runnerId)
      }
      requireGitRepo={repository}
      onConfirm={(path) =>
        onUpdate(
          updateCheckout(
            checkout.runnerId,
            repository ? { repoPath: path } : { worktreeBasePath: path },
          ),
        )
      }
    />
  );
}

export function RepositoryConfigurationSection({
  selectedRepoConfig,
  runnerId,
  selectedRepoEffectiveWorktreeBasePath,
  selectedWorkspace,
  selectedRepoBranches,
  selectedRepoBranchesError,
  loadingState,
  onRetrySelectedRepoBranchesLoad,
  onUpdateSelectedRepoConfig,
}: RepositoryConfigurationSectionProps): ReactElement {
  const [picker, setPicker] = useState<"worktree" | "repository" | null>(null);
  const { isLoadingSettings, isSaving, isLoadingSelectedRepoBranches } = loadingState;
  const isDisabled = isLoadingSettings || isSaving;
  // Stable, so the memoized fields below skip the renders of the edits of other fields.
  const openWorktreePicker = useCallback(() => setPicker("worktree"), []);
  const openRepoPathPicker = useCallback(() => setPicker("repository"), []);

  if (!selectedRepoConfig) {
    return (
      <div className="rounded-md border border-warning-border bg-warning-surface p-3 text-sm text-warning-surface-foreground">
        Select a repository to edit repository settings.
      </div>
    );
  }

  const iconDataUrl = selectedWorkspace?.iconDataUrl ?? null;
  const checkout = runnerId === null ? null : checkoutForRunner(selectedRepoConfig, runnerId);
  const isFolderDisabled = isDisabled || checkout === null;
  return (
    <>
      <div className="grid gap-5 p-4">
        <ConfigurationGroup title="Workspace">
          <WorkspaceNameField
            workspaceName={selectedRepoConfig.workspaceName}
            abbreviation={selectedRepoConfig.abbreviation ?? null}
            tileColor={selectedRepoConfig.tileColor ?? null}
            iconDataUrl={iconDataUrl}
            isDisabled={isDisabled}
            onUpdateSelectedRepoConfig={onUpdateSelectedRepoConfig}
          />
          <WorkspaceTileFields
            workspaceName={selectedRepoConfig.workspaceName}
            abbreviation={selectedRepoConfig.abbreviation ?? null}
            tileColor={selectedRepoConfig.tileColor ?? null}
            hasImage={iconDataUrl !== null}
            isDisabled={isDisabled}
            onUpdateSelectedRepoConfig={onUpdateSelectedRepoConfig}
          />
          <WorkspaceIdField workspaceId={selectedRepoConfig.workspaceId} />
        </ConfigurationGroup>

        <ConfigurationGroup title="Folders">
          <RepositoryFolderField
            repoPath={checkout?.repoPath ?? ""}
            isDisabled={isFolderDisabled}
            onPick={openRepoPathPicker}
          />
          <WorktreeFolderField
            runnerId={checkout?.runnerId}
            worktreeBasePath={checkout?.worktreeBasePath ?? ""}
            effectiveWorktreeBasePath={selectedRepoEffectiveWorktreeBasePath}
            isDisabled={isFolderDisabled}
            onPick={openWorktreePicker}
            onUpdateSelectedRepoConfig={onUpdateSelectedRepoConfig}
          />
        </ConfigurationGroup>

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
        </ConfigurationGroup>
      </div>

      {picker && checkout ? (
        <CheckoutFolderPicker
          kind={picker}
          checkout={checkout}
          config={selectedRepoConfig}
          effectiveBase={selectedRepoEffectiveWorktreeBasePath}
          onClose={() => setPicker(null)}
          onUpdate={onUpdateSelectedRepoConfig}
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

const scrollToEndUnlessFocused = (input: HTMLInputElement): void => {
  if (document.activeElement !== input) input.scrollLeft = input.scrollWidth;
};

/**
 * A path field that shows the end of a long path, where the folder name is. It scrolls to the end
 * when the path or the width changes, and when the field loses the focus.
 */
function PathInput({ value, onBlur, ...props }: ComponentProps<typeof Input>): ReactElement {
  const inputRef = useRef<HTMLInputElement>(null);
  // A new width, such as a narrower window, shows the start again, so the field scrolls back.
  useLayoutEffect(() => {
    const input = inputRef.current;
    if (!input) return;
    const observer = new ResizeObserver(() => scrollToEndUnlessFocused(input));
    observer.observe(input);
    return () => observer.disconnect();
  }, []);
  useLayoutEffect(() => {
    if (inputRef.current) scrollToEndUnlessFocused(inputRef.current);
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
const WorkspaceNameField = memo(function WorkspaceNameField({
  workspaceName,
  abbreviation,
  tileColor,
  iconDataUrl,
  isDisabled,
  onUpdateSelectedRepoConfig,
}: {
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
          workspace={{ workspaceName, abbreviation, tileColor, iconDataUrl }}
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
});

const RepositoryFolderField = memo(function RepositoryFolderField({
  repoPath,
  isDisabled,
  onPick,
}: {
  repoPath: string;
  isDisabled: boolean;
  onPick: () => void;
}): ReactElement {
  return (
    <div className="grid gap-2">
      <Label htmlFor="repo-path">Repository folder</Label>
      <div className={PATH_ROW_CLASS_NAME}>
        <PathInput id="repo-path" value={repoPath} readOnly />
        <FolderButton label="Change folder" isDisabled={isDisabled} onClick={onPick} />
      </div>
    </div>
  );
});

const WorktreeFolderField = memo(function WorktreeFolderField({
  runnerId,
  worktreeBasePath,
  effectiveWorktreeBasePath,
  isDisabled,
  onPick,
  onUpdateSelectedRepoConfig,
}: {
  runnerId: string | undefined;
  worktreeBasePath: string;
  /** The folder in use, which the empty field shows as its placeholder. */
  effectiveWorktreeBasePath: string | null;
  isDisabled: boolean;
  onPick: () => void;
  onUpdateSelectedRepoConfig: UpdateSelectedRepoConfig;
}): ReactElement {
  return (
    <div className="grid gap-2">
      <Label htmlFor="repo-worktree-path">Worktree folder</Label>
      <div className={PATH_ROW_CLASS_NAME}>
        <PathInput
          id="repo-worktree-path"
          placeholder={effectiveWorktreeBasePath ?? "/absolute/path/outside/repo"}
          value={worktreeBasePath}
          disabled={isDisabled}
          aria-describedby="repo-worktree-path-hint"
          onChange={(event) => {
            onUpdateSelectedRepoConfig(
              updateCheckout(runnerId, { worktreeBasePath: event.currentTarget.value }),
            );
          }}
        />
        <FolderButton label="Choose folder" isDisabled={isDisabled} onClick={onPick} />
      </div>
      <p id="repo-worktree-path-hint" className="text-xs text-muted-foreground">
        Leave it blank to use the default folder.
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
