import {
  effectiveWorkspaceSessionTargetBranch,
  type GitBranch,
  type GitTargetBranch,
  type WorkspaceSession,
} from "@openducktor/contracts";
import { useMutation, useQueryClient, type UseQueryResult } from "@tanstack/react-query";
import { ChevronDown, LoaderCircle } from "lucide-react";
import { type ReactElement, useId } from "react";
import {
  BRANCH_CHIP_BUTTON_CLASS_NAME,
  BRANCH_CHIP_CLASS_NAME,
} from "@/components/features/repository/branch-chip-classnames";
import { BranchSelector } from "@/components/features/repository/branch-selector";
import { sessionComparisonOptions } from "@openducktor/frontend-core/git/session-comparison-options";
import { useHostClient } from "@openducktor/frontend-core/connection/client-connection-react";
import { errorMessage } from "@openducktor/frontend-core/lib/errors";
import {
  canonicalTargetBranch,
  targetBranchFromSelection,
  targetBranchSelectionValue,
} from "@openducktor/frontend-core/lib/target-branch";
import { updateWorkspaceSessionQueries } from "@openducktor/frontend-core/queries/workspace-sessions";
import { cn } from "@/lib/utils";

type Props = {
  workspaceId: string;
  record: WorkspaceSession;
  defaultTarget: GitTargetBranch | null;
  branches: UseQueryResult<GitBranch[]>;
  disabled: boolean;
  onSaved: () => void;
};

/**
 * Restore recreates a removed worktree from the chat target. The archived chat can change that
 * target here, for example when the saved branch no longer exists.
 */
export function WorkspaceSessionRemovedWorktreeTarget({
  workspaceId,
  record,
  defaultTarget,
  branches,
  disabled,
  onSaved,
}: Props): ReactElement {
  const host = useHostClient();
  const queryClient = useQueryClient();
  const labelId = useId();
  const valueId = useId();
  const target = effectiveWorkspaceSessionTargetBranch(
    record.executionTarget.kind,
    record.targetBranch,
    defaultTarget,
  );
  const save = useMutation({
    mutationFn: (targetBranch: GitTargetBranch) =>
      host.workspaceSessionSetTargetBranch({ workspaceId, sessionId: record.id, targetBranch }),
    onSuccess: (session) => {
      updateWorkspaceSessionQueries(queryClient, workspaceId, session);
      onSaved();
    },
  });
  const valueLabel = target
    ? canonicalTargetBranch(target)
    : branches.isPending
      ? "Loading branches…"
      : "Choose a branch";
  const Indicator = save.isPending ? LoaderCircle : ChevronDown;
  return (
    <>
      <span className="flex min-w-0 items-center text-xs text-muted-foreground">
        <span id={labelId} className="shrink-0">
          Recreates worktree from
        </span>
        <BranchSelector
          className="min-w-0"
          popoverClassName="w-[min(20rem,calc(100vw-1rem))]"
          value={target ? targetBranchSelectionValue(target) : ""}
          options={sessionComparisonOptions(branches.data ?? [], target, { defaultTarget })}
          onValueChange={(selection) => save.mutate(targetBranchFromSelection(selection))}
          trigger={
            <button
              type="button"
              aria-labelledby={`${labelId} ${valueId}`}
              title="The archive removed the worktree. Restore recreates it from this branch."
              disabled={disabled || save.isPending}
              className={cn(BRANCH_CHIP_CLASS_NAME, BRANCH_CHIP_BUTTON_CLASS_NAME, "h-6")}
            >
              <span id={valueId} className="min-w-0 truncate">
                {valueLabel}
              </span>
              <Indicator
                className={cn(
                  "size-3 shrink-0",
                  save.isPending ? "animate-spin" : "opacity-faint-60",
                )}
                aria-hidden="true"
              />
            </button>
          }
        />
      </span>
      {save.error && (
        <p role="alert" className="text-xs text-destructive">
          {errorMessage(save.error)}
        </p>
      )}
    </>
  );
}
