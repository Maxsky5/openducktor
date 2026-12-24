import type { SetGitActionError } from "./use-agent-studio-git-action-errors";
import type { RunnerWorkspaceRef } from "@openducktor/contracts";
import { useCallback, useState } from "react";
import { toast } from "sonner";
import type { AgentStudioPendingForcePush } from "@openducktor/frontend-core/git/contracts";
import {
  type GitActionKind,
  type RefreshGitDiffData,
  refreshAfterGitAction,
  toErrorMessage,
} from "./use-agent-studio-git-action-utils";
import { useHostClient } from "@openducktor/frontend-core/connection/client-connection-react";

type UseAgentStudioGitPushActionsArgs = {
  isCurrentContext: () => boolean;
  /** The key of the Git folder of the actions: its runner, workspace, and folder. */
  directoryKey: string;
  checkout: RunnerWorkspaceRef | null;
  workingDir: string | null;
  branch: string | null;
  refreshDiffData: RefreshGitDiffData;
  clearActionErrors: () => void;
  ensureGitActionsUnlocked: (kind: GitActionKind) => boolean;
  setActionError: SetGitActionError;
};

type GitPushTarget = {
  repo: RunnerWorkspaceRef;
  branch: string;
  workingDir: string | null;
};

export function useAgentStudioGitPushActions({
  isCurrentContext,
  directoryKey,
  checkout,
  workingDir,
  branch,
  refreshDiffData,
  clearActionErrors,
  ensureGitActionsUnlocked,
  setActionError,
}: UseAgentStudioGitPushActionsArgs) {
  const host = useHostClient();
  const [isPushing, setIsPushing] = useState(false);
  const [pendingForcePush, setPendingForcePush] = useState<{
    directoryKey: string;
    confirmation: AgentStudioPendingForcePush;
  } | null>(null);

  const pushBranchInternal = useCallback(
    async (options?: { forceWithLease?: boolean; target?: GitPushTarget }): Promise<void> => {
      if (isPushing) {
        return;
      }
      if (!ensureGitActionsUnlocked("push")) {
        return;
      }

      const resolvedRepo = options?.target?.repo ?? checkout;
      const resolvedBranch = options?.target?.branch ?? branch;
      const resolvedWorkingDir = options?.target?.workingDir ?? workingDir;

      if (!resolvedRepo) {
        setActionError("push", "Cannot push because no repository is selected.");
        return;
      }

      if (!resolvedBranch) {
        setActionError("push", "Cannot push because current branch is unavailable.");
        return;
      }

      const forceWithLease = options?.forceWithLease ?? false;
      setIsPushing(true);
      setActionError("push", null);
      try {
        const pushOptions: Parameters<typeof host.gitPushBranch>[2] = {
          setUpstream: true,
          forceWithLease,
        };
        if (resolvedWorkingDir != null) {
          pushOptions.workingDir = resolvedWorkingDir;
        }
        const pushResult = await host.gitPushBranch(resolvedRepo, resolvedBranch, pushOptions);

        if (!isCurrentContext()) {
          await refreshDiffData("soft");
          return;
        }
        if (pushResult.outcome === "rejected_non_fast_forward") {
          if (forceWithLease) {
            const message = pushResult.output.trim() || "Force push was rejected.";
            setActionError("push", message);
            toast.error("Force push rejected", { description: message });
            return;
          }

          // Only a push of this folder asks for a force push, so the key of this folder names it.
          setPendingForcePush({
            directoryKey,
            confirmation: {
              remote: pushResult.remote,
              branch: pushResult.branch,
              output: pushResult.output,
              repo: resolvedRepo,
              workingDir: resolvedWorkingDir,
            },
          });
          return;
        }

        clearActionErrors();
        setPendingForcePush(null);
        toast.success(`Pushed ${pushResult.branch}`, {
          description: `Remote: ${pushResult.remote}`,
        });
        const updateFailure = await refreshAfterGitAction(
          refreshDiffData,
          `Pushed ${pushResult.branch}`,
        );
        if (updateFailure && isCurrentContext()) setActionError("push", updateFailure);
      } catch (error) {
        if (!isCurrentContext()) return;
        const message = toErrorMessage(
          error,
          forceWithLease ? "Force push failed." : "Push failed.",
        );
        setActionError("push", message);
        toast.error(forceWithLease ? "Force push failed" : "Push failed", {
          description: message,
        });
      } finally {
        setIsPushing(false);
      }
    },
    [
      host,
      isCurrentContext,
      branch,
      clearActionErrors,
      ensureGitActionsUnlocked,
      isPushing,
      refreshDiffData,
      checkout,
      directoryKey,
      setActionError,
      workingDir,
    ],
  );

  const pushBranch = useCallback(async (): Promise<void> => {
    await pushBranchInternal();
  }, [pushBranchInternal]);

  // A push can finish after the user selects another worktree, so its confirmation shows only in its own worktree.
  const worktreePendingForcePush =
    pendingForcePush?.directoryKey === directoryKey ? pendingForcePush.confirmation : null;

  const confirmForcePush = useCallback(async (): Promise<void> => {
    if (!worktreePendingForcePush) {
      return;
    }

    const confirmedTarget = {
      repo: worktreePendingForcePush.repo,
      branch: worktreePendingForcePush.branch,
      workingDir: worktreePendingForcePush.workingDir,
    } satisfies GitPushTarget;

    setPendingForcePush(null);
    await pushBranchInternal({ forceWithLease: true, target: confirmedTarget });
  }, [pushBranchInternal, worktreePendingForcePush]);

  const cancelForcePush = useCallback((): void => {
    setPendingForcePush(null);
    setActionError("push", null);
  }, [setActionError]);

  return {
    isPushing,
    pendingForcePush: worktreePendingForcePush,
    pushBranch,
    confirmForcePush,
    cancelForcePush,
  };
}
