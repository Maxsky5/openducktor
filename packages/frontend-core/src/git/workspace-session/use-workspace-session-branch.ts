import type { GitCurrentBranch } from "@openducktor/contracts";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useCallback, useEffect, useEffectEvent, useRef } from "react";
import type { AppVisibility } from "../../platform/app-visibility";
import { refreshWorkspaceFileQueries } from "../../queries/filesystem";
import {
  checkoutReadIdentity,
  currentBranchQueryOptions,
  gitQueryKeys,
  invalidateCurrentBranchQuery,
  loadCurrentBranchFromQuery,
  worktreeBranchQueryOptions,
} from "../../queries/git";
import { hasRepository } from "../../workspaces/workspace-functions";
import type { WorkspaceCheckoutRef } from "../../workspaces/workspace-runner";

/** No project reads no branch, so its file views start at once. */
const NO_BRANCH = {
  currentBranch: null,
  previewBranch: null,
  branchKey: "unknown",
  branchReady: true,
} satisfies ReturnType<typeof branchState>;

/**
 * The checkout of a workspace session directory. A worktree reads its own branch. The repository
 * root uses the workspace branch that `activeBranch` gives. A return to the app reads a worktree
 * branch again.
 */
export function useWorkspaceSessionBranch({
  repo,
  enabled: isEnabled = true,
  workingDirectory,
  isWorktree,
  isSwitchingBranch,
  activeBranch,
  visibility,
}: {
  repo: WorkspaceCheckoutRef;
  enabled?: boolean;
  workingDirectory: string | null;
  isWorktree: boolean;
  isSwitchingBranch: boolean;
  activeBranch: GitCurrentBranch | null;
  visibility: AppVisibility;
}) {
  const queryClient = useQueryClient();
  const readsGit = hasRepository(repo);
  const enabled = isEnabled && readsGit;
  const rootBranch = useQuery({ ...currentBranchQueryOptions(repo), enabled: false });
  const worktreeBranch = useQuery({
    ...worktreeBranchQueryOptions(repo, workingDirectory),
    enabled: enabled && isWorktree && workingDirectory !== null,
    staleTime: Infinity,
    refetchOnMount: false,
  });
  const { currentBranch, previewBranch, branchKey, branchReady } = readsGit
    ? branchState(isWorktree, rootBranch, worktreeBranch, activeBranch)
    : NO_BRANCH;
  const lastBranch = useRef<string | null>(
    previewBranch && workingDirectory ? JSON.stringify([workingDirectory, previewBranch]) : null,
  );
  useEffect(() => {
    if (!enabled || !previewBranch || !workingDirectory) return;
    const key = JSON.stringify([workingDirectory, previewBranch]);
    if (!isWorktree && isSwitchingBranch) return;
    if (lastBranch.current === key) return;
    lastBranch.current = key;
    // File queries render their own refresh errors.
    void refreshWorkspaceFileQueries(queryClient, repo.runnerId, workingDirectory, "full").catch(
      () => {},
    );
  }, [
    enabled,
    isSwitchingBranch,
    isWorktree,
    previewBranch,
    queryClient,
    repo.runnerId,
    workingDirectory,
  ]);

  const refreshBranch = useCallback(() => {
    if (!readsGit) return;
    if (isWorktree) {
      if (!workingDirectory) return;
      void queryClient.invalidateQueries({
        queryKey: gitQueryKeys.worktreeBranch(repo, workingDirectory),
        exact: true,
      });
      return;
    }
    void invalidateCurrentBranchQuery(queryClient, repo);
    // The query holds the error so the preview can show a retry action.
    void loadCurrentBranchFromQuery(queryClient, repo).catch(() => {});
  }, [isWorktree, queryClient, readsGit, repo, workingDirectory]);
  const readBranch = useCallback(async (): Promise<string> => {
    if (!readsGit) return NO_BRANCH.branchKey;
    if (isWorktree) {
      if (!workingDirectory) return "unknown";
      const next = await queryClient.fetchQuery(worktreeBranchQueryOptions(repo, workingDirectory));
      return branchKeyFor(next, true);
    }
    await invalidateCurrentBranchQuery(queryClient, repo);
    return branchKeyFor(await loadCurrentBranchFromQuery(queryClient, repo), false);
  }, [isWorktree, queryClient, readsGit, repo, workingDirectory]);
  const refreshOnFocus = useEffectEvent(() => {
    if (!visibility.isHidden()) refreshBranch();
  });
  useEffect(() => {
    if (!enabled || !isWorktree || !workingDirectory) return;
    return visibility.subscribe(() => refreshOnFocus());
  }, [enabled, isWorktree, visibility, workingDirectory]);

  return {
    currentBranch,
    rootBranch,
    worktreeBranch,
    previewBranch,
    branchKey,
    branchReady,
    refreshBranch,
    readBranch,
  };
}

type BranchRead = {
  data: GitCurrentBranch | undefined;
  isError: boolean;
  isFetching: boolean;
};

function branchState(
  isWorktree: boolean,
  root: BranchRead,
  worktree: BranchRead,
  active: GitCurrentBranch | null,
) {
  const read = isWorktree ? worktree : root;
  const cached = isWorktree ? (worktree.data ?? null) : (root.data ?? active);
  const cachedKey = branchIdentity(cached);
  return {
    currentBranch: read.isError ? null : cached,
    previewBranch: read.isError || read.isFetching ? null : cachedKey,
    branchKey: read.isError ? "unknown" : branchKeyFor(cached, isWorktree),
    branchReady: cachedKey !== null || read.isError,
  };
}

/** The checkout part of the Git read keys. A commit or a rebase step keeps it. */
function branchKeyFor(branch: GitCurrentBranch | null, isWorktree: boolean): string {
  if (isWorktree || branch?.detached) return checkoutReadIdentity(branch) ?? "unknown";
  return branch?.name ?? "unknown";
}

function branchIdentity(branch: GitCurrentBranch | null): string | null {
  if (!branch) return null;
  if (branch.detached) return `detached:${branch.revision ?? "unknown"}`;
  return branch.name != null ? `branch:${branch.name}` : null;
}
