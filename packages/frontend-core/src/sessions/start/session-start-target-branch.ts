import {
  type GitBranch,
  type GitTargetBranch,
  UPSTREAM_TARGET_BRANCH,
} from "@openducktor/contracts";
import { targetBranchOptions, toBranchSelectorOptions } from "../../lib/branch-selector-model";
import type { SelectOption } from "../../lib/select-option";
import { canonicalTargetBranch, targetBranchSelectionValue } from "../../lib/target-branch";

/** The target branch choices of a session start. */
export type SessionStartTargetBranchChoices = {
  options: SelectOption[];
  /** The choice value of a configured target that the repository does not have, or null. */
  missingValue: string | null;
  /** Why the start cannot use the configured target, or null. */
  missingMessage: string | null;
};

/**
 * The choices are the branches of the repository. A configured local target is a choice only when
 * the repository has it, because the host refuses a missing local target without fetching. A
 * configured remote target stays selectable even before the runner has fetched it locally, so the
 * runner can fetch and verify it on start or retry. An empty list is not loaded yet, so the
 * configured target is then the only choice. Without a configured target, only the branches are
 * choices. `@{upstream}` names no branch, so it stays a choice.
 */
export const resolveSessionStartTargetBranchChoices = (
  branches: GitBranch[],
  configured: GitTargetBranch | null,
): SessionStartTargetBranchChoices => {
  const branchOptions = toBranchSelectorOptions(branches, { valueFormat: "full_ref" });
  if (!configured) return { options: branchOptions, missingValue: null, missingMessage: null };
  const value = targetBranchSelectionValue(configured);
  const label = canonicalTargetBranch(configured);
  const isRemoteTarget = Boolean(configured.remote?.trim());
  const missing =
    branches.length > 0 &&
    !isRemoteTarget &&
    value !== UPSTREAM_TARGET_BRANCH &&
    !branchOptions.some((option) => option.value === value);
  if (missing) {
    return {
      options: branchOptions,
      missingValue: value,
      missingMessage: `Target branch ${label} does not exist in this repository. Choose another target branch.`,
    };
  }
  return {
    options: targetBranchOptions(branches, configured),
    missingValue: null,
    missingMessage: null,
  };
};
