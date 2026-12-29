import type { SetGitActionError } from "./use-agent-studio-git-action-errors";
import type { WorkspaceCheckoutRef } from "@openducktor/frontend-core/workspaces/workspace-runner";
import type { CommitsAheadBehind } from "@openducktor/contracts";
import { useCallback, useState } from "react";
import { toast } from "sonner";
import type {
  AgentStudioPendingPullRebase,
  GitConflict,
  GitDiffRefresh,
} from "@openducktor/frontend-core/git/contracts";
import {
  type GitActionKind,
  refreshAfterGitAction,
  toConflictMessage,
  toErrorMessage,
} from "./use-agent-studio-git-action-utils";
import { useHostClient } from "@openducktor/frontend-core/connection/client-connection-react";

type UseAgentStudioGitRebaseActionsArgs = {
  isCurrentContext: () => boolean;
  checkout: WorkspaceCheckoutRef | null;
  workingDir: string | null;
  branch: string | null;
  targetBranch: string;
  upstreamAheadBehind: CommitsAheadBehind | null;
  refreshDiffData: GitDiffRefresh;
  clearActionErrors: () => void;
  ensureGitActionsUnlocked: (kind: GitActionKind) => boolean;
  setActionError: SetGitActionError;
  captureFreshConflict: (conflict: GitConflict) => void;
};

export function useAgentStudioGitRebaseActions({
  isCurrentContext,
  checkout,
  workingDir,
  branch,
  targetBranch,
  upstreamAheadBehind,
  refreshDiffData,
  clearActionErrors,
  ensureGitActionsUnlocked,
  setActionError,
  captureFreshConflict,
}: UseAgentStudioGitRebaseActionsArgs) {
  const host = useHostClient();
  const [isRebasing, setIsRebasing] = useState(false);
  const [pendingPullRebase, setPendingPullRebase] = useState<AgentStudioPendingPullRebase | null>(
    null,
  );

  /** Pulls at once, or asks for a confirmation when the pull rebases local commits. */
  const pullFromUpstream = useCallback(
    async (confirmed?: AgentStudioPendingPullRebase): Promise<void> => {
      if (!ensureGitActionsUnlocked("rebase")) {
        return;
      }

      if (!checkout) {
        setActionError("rebase", "Cannot pull because no repository is selected.");
        return;
      }

      if (!branch || branch.trim().length === 0) {
        setActionError("rebase", "Cannot pull because current branch is unavailable.");
        return;
      }

      const localAhead = confirmed?.localAhead ?? upstreamAheadBehind?.ahead ?? 0;
      const upstreamBehind = confirmed?.upstreamBehind ?? upstreamAheadBehind?.behind ?? 0;
      const willRebaseLocalCommits = localAhead > 0 && upstreamBehind > 0;

      if (willRebaseLocalCommits && !confirmed) {
        setPendingPullRebase({ branch, localAhead, upstreamBehind });
        return;
      }

      setIsRebasing(true);
      setActionError("rebase", null);
      try {
        const result = await host.gitPullBranch(checkout, workingDir ?? undefined);

        if (!isCurrentContext()) {
          await refreshDiffData("soft");
          return;
        }
        if (result.outcome === "conflicts") {
          setPendingPullRebase(null);
          const conflict: GitConflict = {
            operation: "pull_rebase",
            currentBranch: branch,
            targetBranch: "tracked upstream branch",
            conflictedFiles: result.conflictedFiles,
            output: result.output,
            workingDir: workingDir ?? checkout.repoPath,
          };
          const message = toConflictMessage(result.conflictedFiles, "pull_rebase");
          captureFreshConflict(conflict);
          toast.error("Pull requires conflict resolution", { description: message });
          const updateFailure = await refreshAfterGitAction(
            refreshDiffData,
            "Git stopped the pull at conflicts",
          );
          if (updateFailure && isCurrentContext()) setActionError("rebase", updateFailure);
          return;
        }

        clearActionErrors();
        setPendingPullRebase(null);
        if (result.outcome === "up_to_date") {
          toast.success("Already up to date");
        } else if (willRebaseLocalCommits) {
          toast.success("Rebased local commits onto upstream", {
            description: `Reapplied ${localAhead} local commit${localAhead === 1 ? "" : "s"}.`,
          });
        } else {
          toast.success("Pulled from upstream");
        }
        const updateFailure = await refreshAfterGitAction(refreshDiffData, "The pull succeeded");
        if (updateFailure && isCurrentContext()) setActionError("rebase", updateFailure);
      } catch (error) {
        const message = toErrorMessage(error, "Pull failed.");
        if (!isCurrentContext()) return;
        setActionError("rebase", message);
        setPendingPullRebase(null);
        toast.error("Pull failed", { description: message });
      } finally {
        setIsRebasing(false);
      }
    },
    [
      host,
      isCurrentContext,
      branch,
      captureFreshConflict,
      clearActionErrors,
      ensureGitActionsUnlocked,
      refreshDiffData,
      checkout,
      setActionError,
      upstreamAheadBehind?.ahead,
      upstreamAheadBehind?.behind,
      workingDir,
    ],
  );

  const rebaseOntoTarget = useCallback(async (): Promise<void> => {
    if (!ensureGitActionsUnlocked("rebase")) {
      return;
    }

    if (!checkout) {
      setActionError("rebase", "Cannot rebase because no repository is selected.");
      return;
    }

    const trimmedTarget = targetBranch.trim();
    if (trimmedTarget.length === 0) {
      setActionError("rebase", "Cannot rebase because target branch is not configured.");
      return;
    }

    setIsRebasing(true);
    setActionError("rebase", null);
    try {
      const result = await host.gitRebaseBranch(checkout, trimmedTarget, workingDir ?? undefined);
      if (!isCurrentContext()) {
        await refreshDiffData("soft");
        return;
      }
      if (result.outcome === "conflicts") {
        const conflict: GitConflict = {
          operation: "rebase",
          currentBranch: branch,
          targetBranch: trimmedTarget,
          conflictedFiles: result.conflictedFiles,
          output: result.output,
          workingDir: workingDir ?? checkout.repoPath,
        };
        const message = toConflictMessage(result.conflictedFiles, "rebase");
        captureFreshConflict(conflict);
        toast.error("Rebase requires conflict resolution", { description: message });
        const updateFailure = await refreshAfterGitAction(
          refreshDiffData,
          "Git stopped the rebase at conflicts",
        );
        if (updateFailure && isCurrentContext()) setActionError("rebase", updateFailure);
        return;
      }

      clearActionErrors();
      const updateFailure = await refreshAfterGitAction(refreshDiffData, "The rebase succeeded");
      if (updateFailure && isCurrentContext()) setActionError("rebase", updateFailure);
    } catch (error) {
      if (isCurrentContext()) setActionError("rebase", toErrorMessage(error, "Rebase failed."));
    } finally {
      setIsRebasing(false);
    }
  }, [
    host,
    isCurrentContext,
    branch,
    captureFreshConflict,
    clearActionErrors,
    ensureGitActionsUnlocked,
    refreshDiffData,
    checkout,
    setActionError,
    targetBranch,
    workingDir,
  ]);

  const confirmPullRebase = useCallback(async (): Promise<void> => {
    if (!pendingPullRebase) {
      return;
    }

    await pullFromUpstream(pendingPullRebase);
  }, [pendingPullRebase, pullFromUpstream]);

  const cancelPullRebase = useCallback((): void => {
    setPendingPullRebase(null);
    setActionError("rebase", null);
  }, [setActionError]);

  return {
    isRebasing,
    pendingPullRebase,
    pullFromUpstream,
    confirmPullRebase,
    cancelPullRebase,
    rebaseOntoTarget,
  };
}
