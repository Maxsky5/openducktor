import { workspaceScopeValue } from "./workspace-scope";
import {
  checkoutForRunner,
  type RepositoryGitProviderContext,
  type WorkspaceProviderScope,
  type WorkspaceRecord,
  type WorkspaceRef,
} from "@openducktor/contracts";
import { type QueryClient, type QueryKey, queryOptions } from "@tanstack/react-query";
import { scheduleTask, type ScheduleTask } from "../lib/scheduling";
import { connectionHost } from "../connection/client-connection";
import { embeddedRunner } from "../connection/runner-selection";
import { hasRepository } from "../workspaces/workspace-functions";
import { withDiagnosticsQueryTimeout } from "./checks";
import { useRunners } from "./runners";
import { skippedQueryOptions } from "./skipped-query";

export const REPOSITORY_GIT_PROVIDER_CONTEXT_STALE_TIME_MS = 30_000;

export const repositoryGitProviderContextQueryKeys = {
  all: ["repository-git-provider-context"] as const,
  repo: (scope: WorkspaceProviderScope | null) =>
    [
      ...repositoryGitProviderContextQueryKeys.all,
      scope ? workspaceScopeValue(scope) : null,
      ...(scope?.targetRunnerId ? [scope.targetRunnerId] : []),
    ] as const,
};

export const repositoryGitProviderContextQueryOptions = (
  scope: WorkspaceProviderScope,
  scheduler: ScheduleTask = scheduleTask,
) =>
  queryOptions<RepositoryGitProviderContext, Error, RepositoryGitProviderContext, QueryKey>({
    queryKey: repositoryGitProviderContextQueryKeys.repo(scope),
    queryFn: ({ client, signal }): Promise<RepositoryGitProviderContext> =>
      withDiagnosticsQueryTimeout(
        (timeoutSignal) =>
          connectionHost(client).workspaceGetGitProviderContext(scope, { signal: timeoutSignal }),
        scheduler,
        signal,
      ),
    staleTime: REPOSITORY_GIT_PROVIDER_CONTEXT_STALE_TIME_MS,
  });

/** Skips the read without a scope, and for No project, which has no repository. */
export const repositoryGitProviderContextQueryOptionsOrSkip = (
  scope: WorkspaceProviderScope | null,
) =>
  scope === null || !hasRepository(scope)
    ? skippedQueryOptions<RepositoryGitProviderContext, QueryKey>({
        queryKey: repositoryGitProviderContextQueryKeys.repo(null),
        staleTime: REPOSITORY_GIT_PROVIDER_CONTEXT_STALE_TIME_MS,
      })
    : repositoryGitProviderContextQueryOptions(scope);

/**
 * The scope of a command that the server runs, such as an issue import. The server runs on the
 * computer of its embedded runner, so a checkout there shares the provider check of the sessions.
 * Null until the runner list is known, so a load starts only one check, and for No project.
 */
export const useServerProviderScope = (
  workspace: Pick<WorkspaceRecord, "workspaceId" | "checkouts"> | null,
): WorkspaceProviderScope | null => {
  const { data, isPending } = useRunners();
  if (!workspace || !hasRepository(workspace) || isPending) return null;
  const { workspaceId } = workspace;
  const targetRunnerId = embeddedRunner(data)?.runnerId;
  return targetRunnerId && checkoutForRunner(workspace, targetRunnerId)
    ? { workspaceId, targetRunnerId }
    : { workspaceId };
};

/**
 * Reads the provider contexts again after a change of a credential, for one workspace or for all.
 * An invalidation joins a running read that has no data yet, and that read can hold the old
 * credential. So the change cancels it first.
 */
export const invalidateGitProviderContexts = async (
  queryClient: QueryClient,
  scope?: WorkspaceRef,
): Promise<void> => {
  const queryKey = scope
    ? repositoryGitProviderContextQueryKeys.repo(scope)
    : repositoryGitProviderContextQueryKeys.all;
  await queryClient.cancelQueries({ queryKey });
  await queryClient.invalidateQueries({ queryKey });
};

/**
 * Reads the shown provider contexts again when their read failed or their provider is unavailable.
 * The host sends no event when a provider works again, for example after the network returns.
 */
export const refetchUnavailableGitProviders = (queryClient: QueryClient): Promise<void> =>
  queryClient.refetchQueries(
    {
      queryKey: repositoryGitProviderContextQueryKeys.all,
      type: "active",
      predicate: ({ queryKey, state }) => {
        if (state.status === "error") return true;
        const context = queryClient.getQueryData<RepositoryGitProviderContext>(queryKey);
        return context != null && context.health.enabled && !context.health.available;
      },
    },
    // One return to the app can report a focus and a visibility change, so they share one read.
    { cancelRefetch: false },
  );
