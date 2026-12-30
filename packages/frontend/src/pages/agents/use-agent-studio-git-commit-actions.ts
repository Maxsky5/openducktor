import type { SetGitActionError } from "./use-agent-studio-git-action-errors";
import type { WorkspaceCheckoutRef } from "@openducktor/frontend-core/workspaces/workspace-runner";
import type {
  GitCommitAllResult,
  GitCommitStagedRequest,
  GitLocalChanges,
} from "@openducktor/contracts";
import { useCallback, useState } from "react";
import type { GitCommitMode, GitDiffRefresh } from "@openducktor/frontend-core/git/contracts";
import {
  type GitActionKind,
  refreshAfterGitAction,
  toErrorMessage,
} from "./use-agent-studio-git-action-utils";
import { useHostClient } from "@openducktor/frontend-core/connection/client-connection-react";

type UseAgentStudioGitCommitActionsArgs = {
  isCurrentContext: () => boolean;
  checkout: WorkspaceCheckoutRef | null;
  workingDir: string | null;
  localChanges: GitLocalChanges | null;
  refreshDiffData: GitDiffRefresh;
  clearActionErrors: () => void;
  ensureGitActionsUnlocked: (kind: GitActionKind) => boolean;
  setActionError: SetGitActionError;
};

const NO_CHANGES_MESSAGE = {
  staged: "Git found no staged changes to commit. Stage files or chunks first.",
  all: "Git found no changes to commit.",
} satisfies Record<GitCommitMode, string>;

export function useAgentStudioGitCommitActions({
  isCurrentContext,
  checkout,
  workingDir,
  localChanges,
  refreshDiffData,
  clearActionErrors,
  ensureGitActionsUnlocked,
  setActionError,
}: UseAgentStudioGitCommitActionsArgs) {
  const host = useHostClient();
  const [committingMode, setCommittingMode] = useState<GitCommitMode | null>(null);

  /** Resolves true only after Git confirms a new commit. */
  const commit = useCallback(
    async (mode: GitCommitMode, message: string): Promise<boolean> => {
      if (!ensureGitActionsUnlocked("commit")) return false;
      if (!checkout || !localChanges) {
        setActionError(
          "commit",
          "Cannot commit because the changes are unavailable. Refresh and try again.",
        );
        return false;
      }
      const trimmedMessage = message.trim();
      if (trimmedMessage.length === 0) {
        setActionError("commit", "Commit message cannot be empty.");
        return false;
      }

      const expectedBranch = localChanges.currentBranch;
      setCommittingMode(mode);
      setActionError("commit", null);
      const stagedRequest: GitCommitStagedRequest & Pick<WorkspaceCheckoutRef, "gitChatOwner"> = {
        ...(checkout.gitChatOwner && { gitChatOwner: checkout.gitChatOwner }),
        runnerId: checkout.runnerId,
        workspaceId: checkout.workspaceId,
        message: trimmedMessage,
        expectedBranch,
        stagedSnapshot: localChanges.staged.snapshot,
      };
      if (workingDir) stagedRequest.workingDir = workingDir;
      // The composer stays busy until the panel reads the result, so no action uses old data.
      try {
        let result: GitCommitAllResult;
        try {
          result =
            mode === "staged"
              ? await host.gitCommitStaged(stagedRequest)
              : await host.gitCommitAll(
                  checkout,
                  trimmedMessage,
                  workingDir ?? undefined,
                  expectedBranch,
                );
        } catch (error) {
          if (isCurrentContext()) setActionError("commit", toErrorMessage(error, "Commit failed."));
          // Commit all can stage content, and a commit hook can change files, before a commit
          // fails. Show the actual state. The refresh path reports its own failure.
          await refreshDiffData("soft").catch(() => undefined);
          return false;
        }
        if (result.outcome === "no_changes") {
          if (isCurrentContext()) setActionError("commit", NO_CHANGES_MESSAGE[mode]);
          await refreshDiffData("soft").catch(() => undefined);
          return false;
        }
        if (isCurrentContext()) clearActionErrors();
        const updateFailure = await refreshAfterGitAction(
          refreshDiffData,
          `Commit ${result.commitHash.slice(0, 7)} succeeded`,
        );
        if (updateFailure && isCurrentContext()) setActionError("commit", updateFailure);
        return true;
      } finally {
        setCommittingMode(null);
      }
    },
    [
      host,
      clearActionErrors,
      ensureGitActionsUnlocked,
      isCurrentContext,
      localChanges,
      refreshDiffData,
      checkout,
      setActionError,
      workingDir,
    ],
  );

  return { committingMode, commit };
}
