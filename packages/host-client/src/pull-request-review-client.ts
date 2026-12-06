import {
  type PullRequestReviewContext,
  type PullRequestsSearchInput,
  type PullRequestsSearchResult,
  pullRequestsSearchInputSchema,
  type WorkspaceRef,
} from "@openducktor/contracts";
import type { HostCommandInvoke } from "./invoke-utils";

export class HostPullRequestReviewClient {
  constructor(private readonly invokeFn: HostCommandInvoke) {}

  async pullRequestReviewContextGet(
    input: WorkspaceRef & {
      taskId?: string;
    },
  ): Promise<PullRequestReviewContext> {
    const request: WorkspaceRef & { taskId?: string } = {
      workspaceId: input.workspaceId,
      repoPath: input.repoPath,
    };
    if (input.taskId !== undefined) request.taskId = input.taskId;
    return this.invokeFn("pull_request_review_context_get", request);
  }

  /** Finds pull requests of the repository. Check `git.pull_request_search.v1` on a remote host first. */
  async repoPullRequestsSearch(
    input: PullRequestsSearchInput,
    signal?: AbortSignal,
  ): Promise<PullRequestsSearchResult> {
    return this.invokeFn(
      "repo_pull_requests_search",
      pullRequestsSearchInputSchema.parse(input),
      signal ? { signal } : undefined,
    );
  }
}
