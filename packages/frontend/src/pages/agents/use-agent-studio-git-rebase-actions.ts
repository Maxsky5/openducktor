import type { SetGitActionError } from "./use-agent-studio-git-action-errors";
import type { WorkspaceCheckoutRef } from "@openducktor/frontend-core/workspaces/workspace-runner";
import type { CommitsAheadBehind } from "@openducktor/contracts";
import { useCallback, useState } from "react";
import { toast } from "sonner";
import type {
  AgentStudioPendingPullRebase,
  GitConflict,
} from "@openducktor/frontend-core/git/contracts";
import {
  type GitActionKind,
  type RefreshGitDiffData,
  refreshAfterGitAction,
  toConflictMessage,
  toErrorMessage,
} from "./use-agent-studio-git-action-utils";
import { useHostClient } from "@openducktor/frontend-core/connection/client-connection-react";

type UseAgentStudioGitRebaseActionsArgs = {
  isCurrentContext: () => boolean;
  /** The key of the Git folder of the actions: its runner, workspace, and folder. */
  directoryKey: string;
  checkout: WorkspaceCheckoutRef | null;
  workingDir: string | null;
  branch: string | null;
  branchIdentityKey: string | null;
  targetBranch: string;
  upstreamAheadBehind: CommitsAheadBehind | null;
  refreshDiffData: RefreshGitDiffData;
  clearActionErrors: () => void;
  ensureGitActionsUnlocked: (kind: GitActionKind) => boolean;
  setActionError: SetGitActionError;
  captureFreshConflict: (conflict: GitConflict) => void;
};

export function useAgentStudioGitRebaseActions({
  directoryKey,
  isCurrentContext,
  checkout,
  workingDir,
  branch,
  branchIdentityKey,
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
  const scopeKey = JSON.stringify([directoryKey, branchIdentityKey]);
  const [pending, setPending] = useState<{
    scopeKey: string;
    confirmation: AgentStudioPendingPullRebase;
  } | null>(null);
  const pendingPullRebase = pending?.scopeKey === scopeKey ? pending.confirmation : null;

  const pullFromUpstreamInternal = useCallback(
    async (options?: {
      skipRebaseConfirmation?: boolean;
      localAhead?: number;
      upstreamBehind?: number;
    }): Promise<void> => {
      if (isRebasing) {
        return;
      }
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

      const localAhead = options?.localAhead ?? upstreamAheadBehind?.ahead ?? 0;
      const upstreamBehindCount = options?.upstreamBehind ?? upstreamAheadBehind?.behind ?? 0;
      const willRebaseLocalCommits = localAhead > 0 && upstreamBehindCount > 0;
      const isConfirmedPullRebase =
        options?.skipRebaseConfirmation === true && willRebaseLocalCommits;

      if (willRebaseLocalCommits && !options?.skipRebaseConfirmation) {
        setPending({
          scopeKey,
          confirmation: { branch, localAhead, upstreamBehind: upstreamBehindCount },
        });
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
          if (isConfirmedPullRebase) {
            setPending(null);
          }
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
        if (isConfirmedPullRebase) {
          setPending(null);
        }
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
        setPending(null);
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
      isRebasing,
      refreshDiffData,
      checkout,
      scopeKey,
      setActionError,
      upstreamAheadBehind?.ahead,
      upstreamAheadBehind?.behind,
      workingDir,
    ],
  );

  const runRebase = useCallback(
    async (target: string, missingTargetError: string, fallbackError: string): Promise<void> => {
      if (isRebasing) {
        return;
      }
      if (!ensureGitActionsUnlocked("rebase")) {
        return;
      }

      if (!checkout) {
        setActionError("rebase", "Cannot rebase because no repository is selected.");
        return;
      }

      const trimmedTarget = target.trim();
      if (trimmedTarget.length === 0) {
        setActionError("rebase", missingTargetError);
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
        if (isCurrentContext()) setActionError("rebase", toErrorMessage(error, fallbackError));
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
      isRebasing,
      refreshDiffData,
      checkout,
      setActionError,
      workingDir,
    ],
  );

  const pullFromUpstream = useCallback(async (): Promise<void> => {
    await pullFromUpstreamInternal();
  }, [pullFromUpstreamInternal]);

  const confirmPullRebase = useCallback(async (): Promise<void> => {
    if (!pendingPullRebase) {
      return;
    }

    await pullFromUpstreamInternal({
      skipRebaseConfirmation: true,
      localAhead: pendingPullRebase.localAhead,
      upstreamBehind: pendingPullRebase.upstreamBehind,
    });
  }, [pendingPullRebase, pullFromUpstreamInternal]);

  const cancelPullRebase = useCallback((): void => {
    setPending(null);
    setActionError("rebase", null);
  }, [setActionError]);

  const rebaseOntoTarget = useCallback(async (): Promise<void> => {
    await runRebase(
      targetBranch,
      "Cannot rebase because target branch is not configured.",
      "Rebase failed.",
    );
  }, [runRebase, targetBranch]);

  return {
    isRebasing,
    pendingPullRebase,
    pullFromUpstream,
    confirmPullRebase,
    cancelPullRebase,
    rebaseOntoTarget,
  };
}
