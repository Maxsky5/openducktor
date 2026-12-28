import { workspaceScopeValue } from "./workspace-scope";
import type { PullRequest, PullRequestReviewContext, WorkspaceRef } from "@openducktor/contracts";
import { type QueryClient, queryOptions } from "@tanstack/react-query";
import { connectionHost } from "../connection/client-connection";

export type PullRequestReviewContextQueryInput = WorkspaceRef & {
  taskId?: string;
  pullRequest?: Pick<PullRequest, "providerId" | "number">;
};

/** The input of a disabled review read. No read writes data under its key. */
export const INACTIVE_PULL_REQUEST_REVIEW_INPUT: PullRequestReviewContextQueryInput = {
  workspaceId: "__inactive__",
  taskId: "__inactive__",
};

const PULL_REQUEST_REVIEW_STALE_TIME_MS = 30_000;
const EMPTY_VALUE = "__none__";

export const pullRequestReviewQueryKeys = {
  all: ["pull-request-review"] as const,
  context: (input: PullRequestReviewContextQueryInput) =>
    [
      ...pullRequestReviewQueryKeys.all,
      "context",
      workspaceScopeValue(input),
      input.taskId ?? EMPTY_VALUE,
      input.pullRequest?.providerId ?? EMPTY_VALUE,
      input.pullRequest?.number ?? EMPTY_VALUE,
    ] as const,
};

export const pullRequestReviewContextQueryOptions = (input: PullRequestReviewContextQueryInput) =>
  queryOptions({
    queryKey: pullRequestReviewQueryKeys.context(input),
    queryFn: ({ client }): Promise<PullRequestReviewContext> =>
      connectionHost(client).pullRequestReviewContextGet(input),
    staleTime: PULL_REQUEST_REVIEW_STALE_TIME_MS,
  });

export const prefetchPullRequestReviewContextFromQuery = (
  queryClient: QueryClient,
  input: PullRequestReviewContextQueryInput,
): Promise<void> => queryClient.prefetchQuery(pullRequestReviewContextQueryOptions(input));

export const invalidatePullRequestReviewContextQueries = (
  queryClient: QueryClient,
): Promise<void> =>
  queryClient.invalidateQueries({
    queryKey: pullRequestReviewQueryKeys.all,
  });
