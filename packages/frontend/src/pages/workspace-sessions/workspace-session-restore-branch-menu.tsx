import type { GitBranch, GitTargetBranch } from "@openducktor/contracts";
import { sessionComparisonOptions } from "@openducktor/frontend-core/git/session-comparison-options";
import {
  targetBranchFromSelection,
  targetBranchSelectionValueOrEmpty,
} from "@openducktor/frontend-core/lib/target-branch";
import { type ReactElement, useState } from "react";
import { SessionActionMenuTrigger } from "@/components/features/agents/session-action-button";
import { Combobox } from "@/components/ui/combobox";

/**
 * The menu half of the Restore button of a session whose worktree is gone. A pick restores the
 * session in a new worktree from that branch, for example when the saved branch no longer exists.
 */
export function RestoreBranchMenu({
  title,
  target,
  defaultTarget,
  branches,
  disabled,
  onRestore,
}: {
  title: string;
  target: GitTargetBranch | null;
  defaultTarget: GitTargetBranch | null;
  branches: GitBranch[];
  disabled: boolean;
  onRestore: (targetBranch: GitTargetBranch) => void;
}): ReactElement {
  const [open, setOpen] = useState(false);
  // A repository can have hundreds of branches, so only an open menu builds the list.
  const options = open ? sessionComparisonOptions(branches, target, { defaultTarget }) : [];
  return (
    <Combobox
      open={open}
      onOpenChange={setOpen}
      className="w-[min(20rem,calc(100vw-1rem))]"
      popoverAlign="end"
      value={targetBranchSelectionValueOrEmpty(target)}
      options={options}
      searchPlaceholder="Restore from another branch…"
      emptyText="No branch found."
      listLabel="Branches"
      wrapOptionLabels
      onValueChange={(selection) => onRestore(targetBranchFromSelection(selection))}
      trigger={
        <SessionActionMenuTrigger
          variant="outline"
          aria-label={`Restore ${title} from another branch`}
          title="Restore from another branch"
          disabled={disabled}
        />
      }
    />
  );
}
