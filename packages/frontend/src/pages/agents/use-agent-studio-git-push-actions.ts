import type { SetGitActionError } from "./use-agent-studio-git-action-errors";
import type { RunnerWorkspaceRef } from "@openducktor/contracts";
import { useCallback, useState } from "react";
import { toast } from "sonner";
import type {
  AgentStudioPendingForcePush,
  GitDiffRefresh,
} from "@openducktor/frontend-core/git/contracts";
import {
  type GitActionKind,
  refreshAfterGitAction,
  toErrorMessage,
} from "./use-agent-studio-git-action-utils";
import { useHostClient } from "@openducktor/frontend-core/connection/client-connection-react";

type UseAgentStudioGitPushActionsArgs = {
  isCurrentContext: () => boolean;
  checkout: RunnerWorkspaceRef | null;
  workingDir: string | null;
  branch: string | null;
  refreshDiffData: GitDiffRefresh;
  clearActionErrors: () => void;
  ensureGitActionsUnlocked: (kind: GitActionKind) => boolean;
  setActionError: SetGitActionError;
};

export function useAgentStudioGitPushActions({
  isCurrentContext,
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
  const [pendingForcePush, setPendingForcePush] = useState<AgentStudioPendingForcePush | null>(
    null,
  );

  /** Pushes the current branch, or force pushes the target of a confirmation. */
  const pushBranch = useCallback(
    async (confirmed?: AgentStudioPendingForcePush): Promise<void> => {
      if (!ensureGitActionsUnlocked("push")) {
        return;
      }

      const resolvedRepo = confirmed?.repo ?? checkout;
      const resolvedBranch = confirmed?.branch ?? branch;
      const resolvedWorkingDir = confirmed?.workingDir ?? workingDir;

      if (!resolvedRepo) {
        setActionError("push", "Cannot push because no repository is selected.");
        return;
      }

      if (!resolvedBranch) {
        setActionError("push", "Cannot push because current branch is unavailable.");
        return;
      }

      const forceWithLease = confirmed !== undefined;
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

          setPendingForcePush({
            remote: pushResult.remote,
            branch: pushResult.branch,
            output: pushResult.output,
            repo: resolvedRepo,
            workingDir: resolvedWorkingDir,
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
      refreshDiffData,
      checkout,
      setActionError,
      workingDir,
    ],
  );

  const confirmForcePush = useCallback(async (): Promise<void> => {
    if (!pendingForcePush) {
      return;
    }

    setPendingForcePush(null);
    await pushBranch(pendingForcePush);
  }, [pendingForcePush, pushBranch]);

  const cancelForcePush = useCallback((): void => {
    setPendingForcePush(null);
    setActionError("push", null);
  }, [setActionError]);

  return {
    isPushing,
    pendingForcePush,
    pushBranch,
    confirmForcePush,
    cancelForcePush,
  };
}
