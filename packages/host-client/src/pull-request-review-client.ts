import { type PullRequestReviewContext, type WorkspaceRef } from "@openducktor/contracts";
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
}
