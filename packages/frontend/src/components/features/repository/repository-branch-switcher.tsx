import { useWorkspaceCheckout } from "@openducktor/frontend-core/workspaces/use-workspace-checkout";
import { ChevronDown, GitBranch } from "lucide-react";
import { memo, type ReactElement, type ReactNode, useId, useMemo, useState } from "react";
import { toast } from "sonner";
import {
  BRANCH_CHIP_BUTTON_CLASS_NAME,
  BRANCH_CHIP_CLASS_NAME,
} from "@/components/features/repository/branch-chip-classnames";
import { BranchAutoUpdateMark } from "@/components/features/repository/branch-auto-update-mark";
import { BranchSelector } from "@/components/features/repository/branch-selector";
import { toBranchSelectorOptions } from "@openducktor/frontend-core/lib/branch-selector-model";
import { useWorkspacePreviewTransitionGuard } from "@/components/layout/workspace-preview-transition-guard";
import { errorMessage } from "@openducktor/frontend-core/lib/errors";
import { useOnSessionViewHide } from "@openducktor/frontend-core/sessions/navigation/session-view-context";
import { cn } from "@/lib/utils";
import { useWorkspaceBranchState } from "@/state/app-state-provider";
import { useWorkspaceBranchOperations } from "@/state/operations/workspace/use-workspace-branch-operations";
import type { ActiveWorkspace, WorkspaceBranchStateContextValue } from "@/types/state-slices";
import type { WorkspaceCheckoutRef } from "@openducktor/frontend-core/workspaces/workspace-runner";

type RepositoryBranchSwitcherLayout = "stacked" | "inline";

const LAYOUT_CLASSES = {
  stacked: {
    root: "space-y-2",
    row: "space-y-2",
    header: "flex items-center justify-between",
    label: "px-1 text-[11px] font-semibold uppercase tracking-wide text-muted-foreground",
    selector: "",
    trigger: "",
    // The button is taller than the label, so it must not move the selector down. The details open
    // upward, because the user can need the selector to follow them, and line up with its edges.
    mark: { className: "-my-1.5 -mr-0.5", side: "top", align: "end", alignOffset: 2 },
  },
  inline: {
    root: "flex min-w-0 flex-col gap-0.5",
    row: "flex h-7 min-w-0 items-center gap-1",
    header: "contents",
    label: "sr-only",
    selector: "min-w-0 max-w-full",
    trigger: "h-7 text-xs",
    mark: { className: "", side: "bottom", align: "start", alignOffset: 0 },
  },
} as const;

type PendingBranchSelection = {
  workspaceId: string;
  value: string;
};

/**
 * Switch the branch of the active workspace's repository root.
 * Worktree branches keep their own operations in the Git panel.
 */
export const RepositoryBranchSwitcher = memo(function RepositoryBranchSwitcher({
  layout = "stacked",
  runnerId,
}: {
  /** `inline` fits a one-line branch row, such as the Git panel header. */
  layout?: RepositoryBranchSwitcherLayout;
  /** The runner of the shown session. Without it, the runner that the workspace selects. */
  runnerId?: string | null | undefined;
}): ReactElement | null {
  const { activeWorkspace, ...state } = useWorkspaceBranchState();
  const selected = useWorkspaceCheckout(activeWorkspace);
  if (!activeWorkspace) return null;
  if (runnerId && runnerId !== selected?.runnerId)
    return (
      <OtherRunnerBranchSwitcher
        key={`${activeWorkspace.workspaceId}:${runnerId}`}
        layout={layout}
        workspace={activeWorkspace}
        runnerId={runnerId}
      />
    );
  return selected && <CheckoutBranchSwitcher layout={layout} checkout={selected} state={state} />;
});

const ignoreBranchSync = (): void => {};

/** The switcher of a session on another runner than the one that the workspace selects. */
function OtherRunnerBranchSwitcher({
  layout,
  workspace,
  runnerId,
}: {
  layout: RepositoryBranchSwitcherLayout;
  workspace: ActiveWorkspace;
  runnerId: string;
}): ReactElement | null {
  const checkout = useWorkspaceCheckout(workspace, runnerId);
  const { isBranchReadFailed, ...operations } = useWorkspaceBranchOperations({
    activeWorkspace: workspace,
    runnerId,
    updateBranchSyncDegradedForWorkspace: ignoreBranchSync,
  });
  return (
    checkout && (
      <CheckoutBranchSwitcher
        layout={layout}
        checkout={checkout}
        state={{ ...operations, branchSyncDegraded: isBranchReadFailed }}
      />
    )
  );
}

function CheckoutBranchSwitcher({
  layout,
  checkout,
  state: {
    branches,
    activeBranch,
    isLoadingBranches,
    isSwitchingBranch,
    branchSyncDegraded,
    switchBranch,
  },
}: {
  layout: RepositoryBranchSwitcherLayout;
  checkout: WorkspaceCheckoutRef;
  state: Omit<WorkspaceBranchStateContextValue, "activeWorkspace">;
}): ReactElement {
  const { run: guardBranchSwitch } = useWorkspacePreviewTransitionGuard();
  const { workspaceId } = checkout;
  const [pendingBranchSelection, setPendingBranchSelection] =
    useState<PendingBranchSelection | null>(null);
  const activeBranchValue = activeBranch?.name ?? "";

  const branchOptions = useMemo(() => toBranchSelectorOptions(branches), [branches]);
  const activePendingBranchValue =
    pendingBranchSelection?.workspaceId === workspaceId ? pendingBranchSelection.value : null;
  const selectedBranchValue = isSwitchingBranch
    ? (activePendingBranchValue ?? activeBranchValue)
    : activeBranchValue;

  const isBranchPickerDisabled =
    isLoadingBranches || isSwitchingBranch || branchOptions.length === 0;
  const defaultBranchPlaceholder = isLoadingBranches ? "Loading branches..." : "Select branch...";
  const branchPlaceholder = activeBranch?.detached ? "Detached HEAD" : defaultBranchPlaceholder;

  const classes = LAYOUT_CLASSES[layout];

  return (
    <div className={classes.root}>
      <RepositoryBranchRow
        layout={layout}
        repoPath={checkout.repoPath}
        mark={
          <BranchAutoUpdateMark
            workspaceId={workspaceId}
            runnerId={checkout.runnerId}
            {...classes.mark}
          />
        }
        value={selectedBranchValue}
        options={branchOptions}
        disabled={isBranchPickerDisabled}
        placeholder={branchPlaceholder}
        onValueChange={(nextBranch) => {
          const previousBranch = activeBranchValue;

          if (!nextBranch || nextBranch === previousBranch) {
            return;
          }

          guardBranchSwitch(
            () => {
              setPendingBranchSelection({ workspaceId, value: nextBranch });
              return new Promise<boolean>((resolve) => {
                let switched = false;
                void switchBranch(nextBranch, () => {
                  switched = true;
                  resolve(true);
                })
                  .catch((error) => {
                    if (!switched) {
                      toast.error("Failed to switch branch", {
                        description: errorMessage(error),
                      });
                    }
                  })
                  .finally(() => {
                    resolve(false);
                    setPendingBranchSelection((currentSelection) =>
                      currentSelection?.workspaceId === workspaceId ? null : currentSelection,
                    );
                  });
              });
            },
            undefined,
            { waitForSuccess: true, kind: "root_branch_switch" },
          );
        }}
      />
      {branchSyncDegraded ? (
        <p className="px-1 text-[11px] text-amber-700 dark:text-amber-400">
          Branch sync degraded. Auto-refresh may be stale.
        </p>
      ) : null}
      {activeBranch?.detached ? (
        <p className="px-1 text-[11px] text-muted-foreground">Detached HEAD</p>
      ) : null}
    </div>
  );
}

function RepositoryBranchRow({
  layout,
  repoPath,
  mark,
  value,
  options,
  disabled,
  placeholder,
  onValueChange,
}: Pick<Parameters<typeof BranchSelector>[0], "value" | "options" | "onValueChange"> & {
  layout: RepositoryBranchSwitcherLayout;
  repoPath: string;
  /** The state of the automatic branch update. The stacked selector keeps its width. */
  mark: ReactNode;
  disabled: boolean;
  placeholder: string;
}): ReactElement {
  const labelId = `${useId()}-repository-branch`;
  const classes = LAYOUT_CLASSES[layout];
  // The picker stays mounted with the hidden view, so a switch closes it.
  const [isPickerOpen, setPickerOpen] = useState(false);
  useOnSessionViewHide(() => setPickerOpen(false));
  return (
    <div className={classes.row}>
      <div className={classes.header}>
        <p id={labelId} className={classes.label} title={repoPath}>
          Repository branch
        </p>
        {layout === "stacked" ? mark : null}
      </div>
      <BranchSelector
        value={value}
        options={options}
        disabled={disabled}
        placeholder={placeholder}
        className={classes.selector}
        triggerClassName={classes.trigger}
        triggerAriaLabelledBy={labelId}
        open={isPickerOpen}
        onOpenChange={setPickerOpen}
        {...(layout === "inline"
          ? {
              trigger: (
                <button
                  type="button"
                  className={cn(BRANCH_CHIP_CLASS_NAME, BRANCH_CHIP_BUTTON_CLASS_NAME)}
                  aria-label={`Current branch: ${value || placeholder}. Switch repository branch.`}
                  title={`Current branch: ${value || placeholder}. Switch repository branch.`}
                  disabled={disabled}
                  data-testid="repository-branch-switcher-trigger"
                >
                  <GitBranch
                    className="size-3.5 shrink-0 text-muted-foreground"
                    aria-hidden="true"
                  />
                  <span className="min-w-0 truncate">{value || placeholder}</span>
                  <ChevronDown className="size-3 shrink-0 opacity-faint-60" aria-hidden="true" />
                </button>
              ),
            }
          : {})}
        popoverClassName={
          layout === "inline"
            ? "w-[min(20rem,calc(100vw-1rem))] p-0 [&_[data-slot=command-list]]:max-h-48"
            : "w-[min(28rem,calc(100vw-2rem))] p-0"
        }
        onValueChange={onValueChange}
      />
      {layout === "inline" ? mark : null}
    </div>
  );
}
