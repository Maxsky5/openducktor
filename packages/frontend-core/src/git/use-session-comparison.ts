import {
  type GitComparisonTarget,
  type GitTargetBranch,
  UPSTREAM_TARGET_BRANCH,
} from "@openducktor/contracts";
import {
  type QueryClient,
  useQuery,
  useQueryClient,
  type UseQueryResult,
} from "@tanstack/react-query";
import { useId, useMemo, useState } from "react";
import { connectionHost } from "../connection/client-connection";
import { errorMessage } from "../lib/errors";
import { targetBranchSelectionValue } from "../lib/target-branch";
import {
  continuedCheckoutRead,
  gitComparisonTargetQueryOptions,
  skippedGitComparisonTargetQueryOptions,
  gitQueryKeys,
  invalidateRepoBranchesQuery,
} from "../queries/git";
import { renewWorkspaceReadContext } from "../queries/workspace-refresh";
import type { GitRefreshComparison } from "./refresh/git-refresh-coordinator";
import type { WorkspaceCheckoutRef } from "../workspaces/workspace-runner";

export type SessionComparisonInput = {
  enabled: boolean;
  viewKey: string;
  /** The checkout, or null before it is known. The comparison waits for it. */
  repo: WorkspaceCheckoutRef | null;
  workingDirectory: string | null;
  /** True while the directory is read, so its absence is not a problem yet. */
  workingDirectoryPending?: boolean;
  /** Why the directory could not be read. */
  workingDirectoryError?: string | null;
  target: GitTargetBranch | null;
  targetError: string | null;
  /** True when the target error is a failed read. Otherwise it explains the settings. */
  targetReadFailed?: boolean;
  branchKey: string;
  /** The checkout of the branch key. A rebase step continues the shown comparison. */
  checkoutIdentity: string | null;
  branchReady: boolean;
  branchError?: string | null;
};

/** Cache Git data by branch and target; guard actions by the selected view. */
export function useSessionComparison(input: SessionComparisonInput) {
  const mountId = useId();
  const identity = JSON.stringify([
    input.viewKey,
    input.repo?.runnerId ?? null,
    input.repo?.workspaceId ?? null,
    input.repo?.repoPath ?? null,
    input.workingDirectory,
    input.branchKey,
    input.target,
    input.targetError,
    input.branchError,
    input.branchReady,
  ]);
  const [activation, setActivation] = useState({ identity, version: 0 });
  const version = activation.version + (activation.identity === identity ? 0 : 1);
  if (activation.identity !== identity) setActivation({ identity, version });
  const contextKey = JSON.stringify([mountId, version, identity]);
  const queryClient = useQueryClient();
  const comparisonOptions =
    input.repo === null || input.workingDirectory === null
      ? skippedGitComparisonTargetQueryOptions()
      : gitComparisonTargetQueryOptions(
          input.repo,
          input.workingDirectory,
          input.target ?? { branch: "HEAD" },
          input.branchKey,
        );
  const comparison = useQuery({
    ...comparisonOptions,
    ...continuedCheckoutRead(comparisonOptions.queryKey, input.checkoutIdentity),
    staleTime: Infinity,
    refetchOnMount: false,
    enabled: input.enabled && canCheck(input),
  });
  const state = comparisonState(input, comparison);
  const { failure, isPending, resolvedTarget, unavailableReason } = state;
  const { repo, workingDirectory, target, branchKey } = input;
  const checkable = canCheck(input);
  const refreshStep = useMemo(
    () =>
      comparisonRefreshStep(
        queryClient,
        {
          checkable,
          repo,
          workingDirectory,
          target,
          branchKey,
        },
        resolvedTarget,
      ),
    [branchKey, checkable, queryClient, repo, resolvedTarget, target, workingDirectory],
  );
  return useMemo(
    () => ({
      target,
      refreshStep,
      contextKey,
      cacheKey: branchKey,
      failure,
      isPending,
      resolvedTarget,
      unavailableReason,
    }),
    [
      branchKey,
      contextKey,
      failure,
      isPending,
      refreshStep,
      resolvedTarget,
      target,
      unavailableReason,
    ],
  );
}

const canCheck = (input: SessionComparisonInput): boolean =>
  input.branchReady &&
  input.repo !== null &&
  input.workingDirectory !== null &&
  input.target !== null &&
  input.targetError === null &&
  !input.branchError;

/** The fetch and target check of this render. Both use its keys, so a late step stays in it. */
function comparisonRefreshStep(
  queryClient: QueryClient,
  input: Pick<SessionComparisonInput, "repo" | "workingDirectory" | "target" | "branchKey"> & {
    checkable: boolean;
  },
  resolvedTarget: string | null,
): GitRefreshComparison | null {
  const { checkable, repo, workingDirectory, target, branchKey } = input;
  if (!checkable || repo === null || workingDirectory === null || target === null) {
    return null;
  }
  const targetBranch =
    target.branch === UPSTREAM_TARGET_BRANCH ? target.branch : targetBranchSelectionValue(target);
  return {
    // Fetch also updates the current branch's upstream when the comparison target is fixed.
    fetchKey: JSON.stringify([
      repo.runnerId,
      repo.workspaceId,
      workingDirectory,
      targetBranch,
      branchKey,
    ]),
    fetch: async (force) => {
      const result = await connectionHost(queryClient).gitFetchRemote(repo, targetBranch, {
        force,
        workingDir: workingDirectory,
      });
      renewWorkspaceReadContext(queryClient, repo.runnerId, workingDirectory);
      // A recent host fetch can be newer than the branch list, so only no remote skips the read.
      if (result.outcome === "skipped_no_remote") return;
      await invalidateRepoBranchesQuery(queryClient, repo);
      await queryClient.refetchQueries({
        queryKey: gitQueryKeys.branches(repo),
        exact: true,
        type: "active",
      });
    },
    check: async () => {
      const checked = await queryClient.fetchQuery({
        ...gitComparisonTargetQueryOptions(repo, workingDirectory, target, branchKey),
        staleTime: 0,
      });
      return (checked.kind === "available" ? checked.reference : null) !== resolvedTarget;
    },
  };
}

function comparisonState(
  input: SessionComparisonInput,
  comparison: UseQueryResult<GitComparisonTarget, Error>,
) {
  const failure = comparisonFailure(input, comparison);
  const unavailableReason = comparisonUnavailableReason(input, comparison, failure);
  return {
    failure,
    isPending:
      input.workingDirectory === null
        ? input.workingDirectoryPending === true
        : !input.branchError &&
          !input.targetError &&
          (!input.branchReady || !input.target || comparison.isPending),
    resolvedTarget:
      unavailableReason === null && comparison.data?.kind === "available"
        ? comparison.data.reference
        : null,
    unavailableReason,
  };
}

/** The failed read that blocks the comparison, or null when a known state blocks it. */
function comparisonFailure(
  input: SessionComparisonInput,
  comparison: UseQueryResult<GitComparisonTarget, Error>,
): string | null {
  if (!input.workingDirectory) return null;
  if (input.branchError) return input.branchError;
  if (input.targetError) return input.targetReadFailed ? input.targetError : null;
  const isChecked = input.branchReady && input.target !== null;
  return isChecked && comparison.isError ? errorMessage(comparison.error) : null;
}

function comparisonUnavailableReason(
  input: SessionComparisonInput,
  comparison: UseQueryResult<GitComparisonTarget, Error>,
  failure: string | null,
): string | null {
  if (!input.workingDirectory)
    return (
      input.workingDirectoryError ??
      "The selected working directory is unavailable. Restore the session worktree to use Git tools."
    );
  if (failure) return failure;
  if (input.targetError) return input.targetError;
  if (!input.branchReady || !input.target || comparison.isPending)
    return input.target
      ? `Checking comparison ${targetBranchSelectionValue(input.target)}...`
      : "Reading the default comparison target...";
  return comparison.data?.kind === "unavailable" ? comparison.data.reason : null;
}
