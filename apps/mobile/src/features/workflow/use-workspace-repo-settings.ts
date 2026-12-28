import { useRunnerSelection } from "@openducktor/frontend-core/queries/runners";
import type { TaskPlacement } from "@openducktor/frontend-core/connection/runner-selection";
import type {
  GitBranch,
  RepositoryGitProviderContext,
  WorkspaceRecord,
} from "@openducktor/contracts";
import { useWorkspaceCheckout } from "@openducktor/frontend-core/workspaces/use-workspace-checkout";
import { errorMessage } from "@openducktor/frontend-core/lib/errors";
import {
  repositoryGitProviderContextQueryOptions,
  repositoryGitProviderContextQueryOptionsOrSkip,
} from "@openducktor/frontend-core/queries/git-provider-context";
import { repoBranchesQueryOptions } from "@openducktor/frontend-core/queries/git";
import {
  repoConfigQueryOptions,
  toRepoSettingsInput,
} from "@openducktor/frontend-core/queries/workspace";
import type { RepoSettingsInput } from "@openducktor/frontend-core/types/session-slices";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useCallback, useMemo } from "react";

/** The branch list read failed, so a start cannot offer every target branch. */
export type BranchesFailure = { message: string; retry: () => void };

/**
 * The repository settings, branches, and Git provider of a workspace for its task workflows. The
 * host sends no event when its settings change, so each workflow sheet reads the repository
 * settings again when it opens. Cached settings let the form open at once while the read checks
 * for changes in another client.
 */
export function useWorkspaceRepoSettings(workspace: WorkspaceRecord, task?: TaskPlacement) {
  const queryClient = useQueryClient();
  const { workspaceId } = workspace;
  const choice = useRunnerSelection(workspace, task);
  const checkout = useWorkspaceCheckout(workspace, choice.runnerId);
  const config = useQuery({
    ...repoConfigQueryOptions(workspaceId, checkout?.runnerId),
    refetchOnMount: "always",
  });
  const branches = useQuery(repoBranchesQueryOptions(checkout));
  const provider = useQuery(
    repositoryGitProviderContextQueryOptionsOrSkip(
      checkout ? { workspaceId, targetRunnerId: checkout.runnerId } : null,
    ),
  );
  const repoSettings = useMemo<RepoSettingsInput | null>(
    () => (config.data ? toRepoSettingsInput(config.data) : null),
    [config.data],
  );
  const loadGitProviderContext = useCallback(
    (targetRunnerId?: string): Promise<RepositoryGitProviderContext> => {
      const id = targetRunnerId ?? checkout?.runnerId;
      if (!id) return Promise.reject(new Error(choice.reason ?? "Select a runner."));
      return queryClient.fetchQuery({
        ...repositoryGitProviderContextQueryOptions({ workspaceId, targetRunnerId: id }),
        staleTime: 0,
      });
    },
    [queryClient, workspaceId, checkout, choice.reason],
  );
  const { refetch } = config;
  const retryRepoSettings = useCallback(async () => {
    await refetch();
  }, [refetch]);
  const { refetch: refetchBranches } = branches;
  const retryBranches = useCallback(() => {
    void refetchBranches();
  }, [refetchBranches]);
  const branchesFailure = useMemo<BranchesFailure | null>(
    () =>
      checkout && branches.error
        ? { message: errorMessage(branches.error), retry: retryBranches }
        : null,
    [branches.error, checkout, retryBranches],
  );
  return {
    repoSettings,
    repoSettingsReady: config.data !== undefined,
    repoSettingsError: config.data === undefined ? config.error : null,
    repoSettingsRefreshError: config.data !== undefined ? config.error : null,
    retryRepoSettings,
    branches: branches.data ?? EMPTY_BRANCHES,
    branchesFailure,
    gitProvider: { context: provider.data, error: provider.error, load: loadGitProviderContext },
  };
}

const EMPTY_BRANCHES: GitBranch[] = [];
