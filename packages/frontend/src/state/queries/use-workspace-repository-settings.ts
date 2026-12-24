import { useQuery, useQueryClient, type UseQueryResult } from "@tanstack/react-query";
import type { RepositoryGitProviderContext } from "@openducktor/contracts";
import { useCallback, useMemo, useState } from "react";
import {
  gitProviderReadError,
  pullRequestHealthError,
} from "@openducktor/frontend-core/review/git-provider-health";
import {
  GIT_PROVIDER_READ,
  useEndReadFailureDismissal,
} from "@/features/git-notices/read-failure-dismissals";
import {
  repositoryGitProviderContextQueryOptions,
  repositoryGitProviderContextQueryOptionsOrSkip,
} from "@openducktor/frontend-core/queries/git-provider-context";
import {
  repoConfigQueryOptions,
  repoConfigQueryOptionsOrSkip,
  toRepoSettingsInput,
} from "@openducktor/frontend-core/queries/workspace";
import type { RepoSettingsInput } from "@/types/state-slices";

/**
 * The error of a read, also while the read runs again. Query clears the error of a read without
 * data when it starts again, so its notices would close and open on each return to the app.
 */
function useLastReadError(
  workspaceId: string | null,
  read: Pick<UseQueryResult<unknown, Error>, "error" | "isPending">,
): Error | null {
  const [last, setLast] = useState<{ workspaceId: string | null; error: Error } | null>(null);
  const isRetry = read.isPending && last?.workspaceId === workspaceId;
  const error = workspaceId === null ? null : (read.error ?? (isRetry ? last.error : null));
  if (error !== (last?.error ?? null)) {
    setLast(error === null ? null : { workspaceId, error });
  }
  return error;
}

export function useWorkspaceRepositorySettings(args: { activeWorkspaceId: string | null }) {
  const { activeWorkspaceId } = args;
  const queryClient = useQueryClient();
  const repoConfigQuery = useQuery(repoConfigQueryOptionsOrSkip(activeWorkspaceId));
  const repoConfig = repoConfigQuery.data;
  const loadRepoSettings = useCallback(async (): Promise<RepoSettingsInput> => {
    if (activeWorkspaceId === null)
      throw new Error("Select a workspace before loading repository settings.");
    const config = await queryClient.fetchQuery({
      ...repoConfigQueryOptions(activeWorkspaceId),
      staleTime: 0,
    });
    return toRepoSettingsInput(config);
  }, [activeWorkspaceId, queryClient]);
  const activeScope = useMemo(
    () => (activeWorkspaceId ? { workspaceId: activeWorkspaceId } : null),
    [activeWorkspaceId],
  );
  const providerContextQuery = useQuery(
    repositoryGitProviderContextQueryOptionsOrSkip(activeScope),
  );
  const repoSettings = useMemo(
    () => (activeWorkspaceId !== null && repoConfig ? toRepoSettingsInput(repoConfig) : null),
    [activeWorkspaceId, repoConfig],
  );
  const gitProviderContext = activeScope !== null ? providerContextQuery.data : undefined;
  const gitProviderContextError = useLastReadError(activeWorkspaceId, providerContextQuery);
  // This hook follows the provider on each page that can show its failure.
  useEndReadFailureDismissal({
    scope: activeWorkspaceId ?? "",
    read: GIT_PROVIDER_READ,
    text:
      gitProviderReadError(gitProviderContextError) ?? pullRequestHealthError(gitProviderContext),
    isReading: providerContextQuery.isPending,
  });
  const refetchGitProviderContext = providerContextQuery.refetch;
  const loadGitProviderContext = useCallback((): Promise<RepositoryGitProviderContext> => {
    if (activeScope === null) {
      return Promise.reject(new Error("Select a repository before loading Git provider context."));
    }
    return queryClient.fetchQuery({
      ...repositoryGitProviderContextQueryOptions(activeScope),
      staleTime: 0,
    });
  }, [activeScope, queryClient]);
  const retryGitProviderContext = useCallback((): void => {
    void refetchGitProviderContext();
  }, [refetchGitProviderContext]);

  return {
    repoSettings,
    repoSettingsError:
      activeWorkspaceId !== null && repoConfigQuery.isError ? repoConfigQuery.error : null,
    loadRepoSettings,
    gitProvider: {
      context: gitProviderContext,
      error: gitProviderContextError,
      load: loadGitProviderContext,
      retry: retryGitProviderContext,
    },
    isLoadingRepoSettings: activeWorkspaceId !== null && repoConfigQuery.isLoading,
  } satisfies {
    repoSettings: RepoSettingsInput | null;
    repoSettingsError: Error | null;
    loadRepoSettings: () => Promise<RepoSettingsInput>;
    gitProvider: {
      context: RepositoryGitProviderContext | undefined;
      error: Error | null;
      load: () => Promise<RepositoryGitProviderContext>;
      retry: () => void;
    };
    isLoadingRepoSettings: boolean;
  };
}
