import {
  type GitProviderId,
  type WorkspaceRef,
  type PullRequest,
  type PullRequestReviewContext,
} from "@openducktor/contracts";
import { readGitProviderScope, type ProviderSettings } from "../git/git-provider-workspace";
import { Effect } from "effect";
import { errorMessage } from "../../effect/host-errors";
import type { TaskReader } from "../../ports/task-repository-ports";
import type { GitProviderResolver } from "../git/git-provider-resolver";
import type { WorkspaceSettingsError } from "../workspaces/workspace-settings-service";

type PullRequestReviewContextInput = WorkspaceRef & {
  taskId?: string;
};

export type PullRequestReviewService = {
  getContext(
    input: PullRequestReviewContextInput,
  ): Effect.Effect<PullRequestReviewContext, WorkspaceSettingsError>;
};

export const createPullRequestReviewService = ({
  resolver,
  taskReader,
  workspaceSettingsService,
}: {
  resolver: GitProviderResolver;
  taskReader: Pick<TaskReader, "getTask">;
  workspaceSettingsService: ProviderSettings;
}): PullRequestReviewService => ({
  getContext(input) {
    return Effect.gen(function* () {
      const repoConfig = yield* readGitProviderScope(workspaceSettingsService, input);
      let pullRequest: PullRequest | null = null;
      if (input.taskId) {
        const taskResult = yield* Effect.result(
          taskReader.getTask({ workspaceId: input.workspaceId, taskId: input.taskId }),
        );
        if (taskResult._tag === "Failure") {
          return providerError("unknown", errorMessage(taskResult.failure));
        }
        pullRequest = taskResult.success.pullRequest ?? null;
      }

      if (!pullRequest) {
        return noPullRequest(input.taskId);
      }

      const providerId = pullRequest.providerId;
      const providerResult = yield* Effect.result(resolver.resolve(repoConfig));
      if (providerResult._tag === "Failure") {
        return unavailable(providerId, errorMessage(providerResult.failure));
      }

      const provider = providerResult.success;
      if (provider.getDescriptor().id !== providerId) {
        return unavailable(
          providerId,
          `Pull request review provider '${providerId}' is not supported.`,
        );
      }

      const reviewPortResult = yield* Effect.result(provider.pullRequestReview());
      if (reviewPortResult._tag === "Failure") {
        return unavailable(providerId, errorMessage(reviewPortResult.failure));
      }
      const reviewPort = reviewPortResult.success;
      const contextResult = yield* Effect.result(
        reviewPort.readContext({
          repoConfig,
          linkedPullRequest: pullRequest,
        }),
      );
      if (contextResult._tag === "Failure") {
        return providerError(providerId, errorMessage(contextResult.failure));
      }
      return contextResult.success;
    });
  },
});

const unavailable = (providerId: GitProviderId, reason: string): PullRequestReviewContext => ({
  status: "unavailable",
  providerId,
  reason,
});

const providerError = (providerId: GitProviderId, reason: string): PullRequestReviewContext => ({
  status: "error",
  providerId,
  reason,
});

const noPullRequest = (taskId: string | undefined): PullRequestReviewContext => ({
  status: "no_pull_request",
  providerId: "unknown",
  reason: taskId ? `Task ${taskId} has no linked pull request.` : "No linked pull request.",
});
