import {
  effectiveWorkspaceSessionTargetBranch,
  type GitCurrentBranch,
  type GitTargetBranch,
  type RepoConfig,
  type WorkspaceSessionExecutionTarget,
  type WorkspaceSessionLocation,
} from "@openducktor/contracts";
import { useQuery, type UseQueryResult } from "@tanstack/react-query";
import { useCallback } from "react";
import { useClientConnection } from "../../connection/client-connection-react";
import { errorMessage } from "../../lib/errors";
import type { AppVisibility } from "../../platform/app-visibility";
import { repoConfigQueryOptions } from "../../queries/workspace";
import { updateWorkspaceSessionQueries } from "../../queries/workspace-sessions";
import { useWorkspaceSessionBranch } from "./use-workspace-session-branch";
import { hasRepository } from "../../workspaces/workspace-functions";
import type { WorkspaceCheckoutRef } from "../../workspaces/workspace-runner";
import {
  sessionDraftLocation,
  sessionSubjectId,
  type SessionSubject,
  type SessionWorkFolder,
  workFolderDirectory,
} from "../../workspace-sessions/session-work-folder";

/** The comparison target of a session or of its draft, and how to change it. */
export type SessionTargetSource = {
  /** The work location, which decides whether the session can follow its upstream. */
  location: WorkspaceSessionLocation | WorkspaceSessionExecutionTarget["kind"];
  /** The chosen target, or null when the session follows the repository default. */
  savedTarget: GitTargetBranch | null;
  applyTarget: (target: GitTargetBranch) => Promise<void>;
};

/** The target that a session or its draft saves. */
export function useSessionTarget(
  workspaceId: string,
  subject: SessionSubject,
): SessionTargetSource {
  const { host, queryClient, drafts } = useClientConnection();
  const sessionId = sessionSubjectId(subject);
  const isDraft = subject.kind === "draft";
  const applyTarget = useCallback(
    async (targetBranch: GitTargetBranch) => {
      if (isDraft) {
        drafts.newWorkspaceSessions.updateOptions(sessionId, { targetBranch });
        return;
      }
      const session = await host.client.workspaceSessionSetTargetBranch({
        workspaceId,
        sessionId,
        targetBranch,
      });
      updateWorkspaceSessionQueries(queryClient, workspaceId, session);
    },
    [drafts, host, isDraft, queryClient, sessionId, workspaceId],
  );
  return subject.kind === "draft"
    ? {
        location: sessionDraftLocation(subject.draft),
        savedTarget: subject.draft.options.targetBranch,
        applyTarget,
      }
    : {
        location: subject.record.executionTarget.kind,
        savedTarget: subject.record.targetBranch,
        applyTarget,
      };
}

/**
 * Compare with the target of a session or a session draft, and keep refreshes tied to its folder.
 * `activeBranch` is the checkout of the workspace repository root, and `isSwitchingBranch` is true
 * while a checkout of the root runs. No project reads no Git, also when its folder has a repository.
 */
export function useWorkspaceSessionGit({
  repo,
  isReadable = true,
  folder,
  target: { location, savedTarget },
  activeBranch,
  isSwitchingBranch,
  visibility,
}: {
  /** The checkout of the workspace on the runner of the session, a stable object. */
  repo: WorkspaceCheckoutRef;
  /** False while the runner is offline or the chat is inactive, including during archive. */
  isReadable?: boolean;
  folder: SessionWorkFolder;
  target: Pick<SessionTargetSource, "location" | "savedTarget">;
  activeBranch: GitCurrentBranch | null;
  isSwitchingBranch: boolean;
  visibility: AppVisibility;
}) {
  const readsGit = isReadable && hasRepository(repo);
  const repoConfig = useQuery({
    ...repoConfigQueryOptions(repo.workspaceId, repo.runnerId),
    enabled: readsGit,
  });
  const workingDirectory = workFolderDirectory(folder);
  const isWorktree = folder.kind === "available" && folder.checkout === "worktree";
  const branch = useWorkspaceSessionBranch({
    repo,
    enabled: isReadable,
    workingDirectory,
    isWorktree,
    isSwitchingBranch,
    activeBranch,
    visibility,
  });
  const target = effectiveWorkspaceSessionTargetBranch(
    location,
    savedTarget,
    repoConfig.data?.defaultTargetBranch ?? null,
  );
  const targetError = hasRepository(repo)
    ? defaultTargetError(savedTarget, repoConfig, target)
    : null;
  const { refetch: refetchConfig } = repoConfig;
  const retryTarget = useCallback(async () => {
    const result = await refetchConfig();
    if (result.isError) throw result.error;
  }, [refetchConfig]);
  const branchRead = isWorktree ? branch.worktreeBranch : branch.rootBranch;
  return {
    branch,
    workingDirectory,
    branchError: branchRead.isError ? errorMessage(branchRead.error) : null,
    target,
    savedTarget,
    targetError,
    /** The default target did not load. Another target error explains the settings. */
    targetReadFailed: savedTarget === null && repoConfig.isError,
    retryTarget,
  };
}

/** A chat without a saved target needs a usable repository default. */
function defaultTargetError(
  savedTarget: GitTargetBranch | null,
  repoConfig: UseQueryResult<RepoConfig>,
  target: GitTargetBranch | null,
): string | null {
  if (savedTarget) return null;
  if (repoConfig.isError)
    return `Could not read the default target branch: ${errorMessage(repoConfig.error)}`;
  if (repoConfig.isSuccess && !target)
    return "The repository default target branch is Tracked upstream, which a worktree session cannot use. Choose a target branch.";
  return null;
}
