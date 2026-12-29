import { useSingleFlightMutation } from "../lib/use-single-flight";
import type {
  RepoSharedSettingsReview,
  SharedRepoSettingsSaveInput,
  SharedRepoSettingsTrustInput,
  WorkflowLibraryInputs,
  RunnerWorkspaceRef,
} from "@openducktor/contracts";
import { useMemo } from "react";
import {
  type QueryClient,
  type QueryObserverResult,
  queryOptions,
  useQueries,
  useQuery,
  useQueryClient,
} from "@tanstack/react-query";
import { connectionHost } from "../connection/client-connection";
import { useHostClient } from "../connection/client-connection-react";
import { workspaceQueryKeys } from "./workspace";
import { skippedQueryOptions } from "./skipped-query";
import { workspaceScopeValue } from "./workspace-scope";

/**
 * The shared files of a checkout. Teammates change the files through Git, and no event reports
 * that, so each read has a zero stale time and each view that opens reads the files again.
 */
export const sharedRepoFilesQueryKeys = {
  all: ["shared-repo-files"] as const,
  review: (scope: RunnerWorkspaceRef | null) =>
    [
      "shared-repo-files",
      "review",
      scope && workspaceScopeValue(scope),
      scope?.runnerId ?? null,
    ] as const,
};

const sharedRepoSettingsReviewQueryOptions = (scope: RunnerWorkspaceRef) =>
  queryOptions({
    queryKey: sharedRepoFilesQueryKeys.review(scope),
    queryFn: ({ client }) =>
      connectionHost(client).workspaceGetSharedRepoSettings({
        runnerId: scope.runnerId,
        workspaceId: scope.workspaceId,
      }),
    staleTime: 0,
  });

/**
 * Reads again what the shared files of a workspace change: the review and the effective
 * repository settings. A change of the workflow choices, by trust or a workflow save, arrives as
 * the library change event of the host.
 */
const invalidateSharedRepoFiles = (queryClient: QueryClient, scope: RunnerWorkspaceRef) =>
  Promise.all([
    queryClient.invalidateQueries({ queryKey: sharedRepoFilesQueryKeys.review(scope) }),
    queryClient.invalidateQueries({ queryKey: workspaceQueryKeys.repoConfig(scope.workspaceId) }),
  ]);

/**
 * The review of the shared files of a checkout. Each view that opens reads the files again. A null
 * scope reads nothing.
 */
export const useSharedRepoSettingsReview = (scope: RunnerWorkspaceRef | null, enabled = true) =>
  useQuery(
    scope === null
      ? skippedQueryOptions<
          RepoSharedSettingsReview,
          ReturnType<typeof sharedRepoFilesQueryKeys.review>
        >({
          queryKey: sharedRepoFilesQueryKeys.review(null),
          staleTime: 0,
        })
      : { ...sharedRepoSettingsReviewQueryOptions(scope), enabled },
  );

/** The read of the review of one checkout. */
export type SharedRepoSettingsReviewRead = {
  readonly data: RepoSharedSettingsReview | undefined;
  readonly error: Error | null;
  readonly refetch: () => Promise<QueryObserverResult<RepoSharedSettingsReview>>;
};

const combineReviewReads = (
  results: readonly SharedRepoSettingsReviewRead[],
): SharedRepoSettingsReviewRead[] =>
  results.map(({ data, error, refetch }) => ({ data, error, refetch }));

/**
 * The reviews of the shared files of several checkouts, in parallel and in the order of `scopes`.
 * Each view that opens reads the files again. The array keeps its identity until a read changes.
 */
export const useSharedRepoSettingsReviews = (scopes: readonly RunnerWorkspaceRef[]) =>
  useQueries({
    queries: scopes.map((scope) => sharedRepoSettingsReviewQueryOptions(scope)),
    combine: combineReviewReads,
  });

/**
 * The shared settings file writes of a save that can cover several checkouts. `save` writes a file
 * and then reads its review and the effective settings again. `readReview` reads the latest review
 * of a checkout now.
 */
export const useSharedRepoSettingsWrites = () => {
  const client = useHostClient();
  const queryClient = useQueryClient();
  return useMemo(
    () => ({
      save: async (input: SharedRepoSettingsSaveInput) => {
        try {
          return await client.workspaceSaveSharedRepoSettings(input);
        } finally {
          await invalidateSharedRepoFiles(queryClient, {
            workspaceId: input.scope.workspaceId,
            runnerId: input.runnerId,
          });
        }
      },
      readReview: (scope: RunnerWorkspaceRef) =>
        queryClient.fetchQuery(sharedRepoSettingsReviewQueryOptions(scope)),
    }),
    [client, queryClient],
  );
};

/** Grants or revokes trust in the shared files of a checkout. The host returns the new review. */
export const useSetSharedRepoTrust = (scope: RunnerWorkspaceRef & { repoPath: string }) => {
  const client = useHostClient();
  const queryClient = useQueryClient();
  return useSingleFlightMutation({
    mutationFn: (decision: SharedRepoSettingsTrustInput["decision"]) =>
      client.workspaceSetSharedRepoSettingsTrust({
        workspaceId: scope.workspaceId,
        runnerId: scope.runnerId,
        expectedRepoPath: scope.repoPath,
        decision,
      }),
    onSuccess: (review) => {
      queryClient.setQueryData(sharedRepoFilesQueryKeys.review(scope), review);
      return queryClient.invalidateQueries({
        queryKey: workspaceQueryKeys.repoConfig(scope.workspaceId),
      });
    },
    onError: () => invalidateSharedRepoFiles(queryClient, scope),
  });
};

/** The input of a workflow save, as the host command takes it. */
export type WorkflowRepositorySaveInput = WorkflowLibraryInputs["workflow_repository_save"];

/** The input of a workflow file removal, as the host command takes it. */
export type WorkflowRepositoryRemoveInput = WorkflowLibraryInputs["workflow_repository_remove"];

/**
 * The workflow file writes of a change that can cover several checkouts. `save` writes the latest
 * published version of a workflow to the shared workflow folder of a checkout. It names the version
 * and the file revision that the user saw, so it stops when either changed since. A new file names
 * `ABSENT_FILE_REVISION`. `remove` deletes a file of the folder, and stops when the file changed
 * since the review. Each write reads the review and the effective settings of its checkout again,
 * without a wait, so a view can show the result at once.
 */
export const useWorkflowRepositoryWrites = () => {
  const client = useHostClient();
  const queryClient = useQueryClient();
  return useMemo(
    () => ({
      save: async (input: WorkflowRepositorySaveInput) => {
        try {
          return await client.workflowRepositorySave(input);
        } finally {
          void invalidateSharedRepoFiles(queryClient, {
            workspaceId: input.scope.workspaceId,
            runnerId: input.runnerId,
          });
        }
      },
      remove: async (input: WorkflowRepositoryRemoveInput) => {
        try {
          await client.workflowRepositoryRemove(input);
        } finally {
          void invalidateSharedRepoFiles(queryClient, {
            workspaceId: input.scope.workspaceId,
            runnerId: input.runnerId,
          });
        }
      },
    }),
    [client, queryClient],
  );
};

/**
 * Deletes a file of the shared workflow folder of a checkout. The removal names the revision of
 * the review, so it stops when the file changed since.
 */
export const useRemoveWorkflowFromRepository = () => {
  const client = useHostClient();
  const queryClient = useQueryClient();
  return useSingleFlightMutation({
    mutationFn: (input: {
      readonly scope: RunnerWorkspaceRef;
      readonly path: string;
      readonly revision: string;
    }) =>
      client.workflowRepositoryRemove({
        runnerId: input.scope.runnerId,
        scope: { workspaceId: input.scope.workspaceId },
        path: input.path,
        expectedRevision: input.revision,
      }),
    onSettled: (_result, _error, input) => void invalidateSharedRepoFiles(queryClient, input.scope),
  });
};
