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
  scope: { workspaceId: string; targetRunnerId: string } | null,
  read: Pick<UseQueryResult<unknown, Error>, "error" | "isPending">,
): Error | null {
  const [last, setLast] = useState<{ scope: typeof scope; error: Error } | null>(null);
  const isRetry = read.isPending && last?.scope === scope;
  const error = scope === null ? null : (read.error ?? (isRetry ? last.error : null));
  if (error !== (last?.error ?? null)) {
    setLast(error === null ? null : { scope, error });
  }
  return error;
}

export function useWorkspaceRepositorySettings(args: {
  activeWorkspaceId: string | null;
  runnerId: string | null | undefined;
}) {
  const { activeWorkspaceId, runnerId } = args;
  const queryClient = useQueryClient();
  const repoConfigQuery = useQuery(
    repoConfigQueryOptionsOrSkip(runnerId ? activeWorkspaceId : null, runnerId),
  );
  const repoConfig = repoConfigQuery.data;
  const loadRepoSettings = useCallback(async (): Promise<RepoSettingsInput> => {
    if (activeWorkspaceId === null || !runnerId)
      throw new Error("Select a runner with a checkout before loading repository settings.");
    const config = await queryClient.fetchQuery({
      ...repoConfigQueryOptions(activeWorkspaceId, runnerId),
      staleTime: 0,
    });
    return toRepoSettingsInput(config);
  }, [activeWorkspaceId, runnerId, queryClient]);
  const activeScope = useMemo(
    () =>
      activeWorkspaceId && runnerId
        ? { workspaceId: activeWorkspaceId, targetRunnerId: runnerId }
        : null,
    [activeWorkspaceId, runnerId],
  );
  const providerContextQuery = useQuery(
    repositoryGitProviderContextQueryOptionsOrSkip(activeScope),
  );
  const repoSettings = useMemo(
    () => (activeWorkspaceId !== null && repoConfig ? toRepoSettingsInput(repoConfig) : null),
    [activeWorkspaceId, repoConfig],
  );
  const gitProviderContext = activeScope !== null ? providerContextQuery.data : undefined;
  const gitProviderContextError = useLastReadError(activeScope, providerContextQuery);
  // This hook follows the provider on each page that can show its failure.
  useEndReadFailureDismissal({
    scope: activeWorkspaceId ?? "",
    read: GIT_PROVIDER_READ,
    text:
      gitProviderReadError(gitProviderContextError) ?? pullRequestHealthError(gitProviderContext),
    isReading: providerContextQuery.isPending,
  });
  const refetchGitProviderContext = providerContextQuery.refetch;
  const loadGitProviderContext = useCallback(
    (owner?: string): Promise<RepositoryGitProviderContext> => {
      const scope =
        owner && activeWorkspaceId
          ? { workspaceId: activeWorkspaceId, targetRunnerId: owner }
          : activeScope;
      if (scope === null) {
        return Promise.reject(
          new Error("Select a repository before loading Git provider context."),
        );
      }
      return queryClient.fetchQuery({
        ...repositoryGitProviderContextQueryOptions(scope),
        staleTime: 0,
      });
    },
    [activeScope, activeWorkspaceId, queryClient],
  );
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
      load: (owner?: string) => Promise<RepositoryGitProviderContext>;
      retry: () => void;
    };
    isLoadingRepoSettings: boolean;
  };
}
