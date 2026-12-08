import { requireShared } from "../../workspaces/shared-repo-settings-reads";
import { targetBranchSettings } from "../../workspaces/shared-setting-needs";
import { Effect } from "effect";
import { HostValidationError } from "../../../effect/host-errors";
import { requirePullRequestProviderMatch } from "../../pull-requests/pull-request-provider-match";
import {
  requireDependencies,
  requirePullRequestDetectionDependencies,
} from "../support/required-task-dependencies";
import { ensureNoDirectMergeEffect } from "../support/direct-merge-block";
import { requirePullRequestManagement } from "../support/task-workflow-events";
import { requireTaskBranches } from "../support/task-branches";
import type { CreateTaskServiceInput, TaskService } from "../task-service";

export const createTaskPullRequestDetectionUseCase = ({
  gitPort,
  gitProviderResolver,
  taskStore,
  taskWorktreeService,
  workspaceSettingsService,
}: CreateTaskServiceInput): Pick<TaskService, "detectPullRequest"> => ({
  detectPullRequest(input) {
    return Effect.gen(function* () {
      const { repoPath, taskId } = input;
      const dependencies = yield* requireDependencies(() =>
        requirePullRequestDetectionDependencies({
          gitPort,
          gitProviderResolver,
          taskWorktreeService,
          workspaceSettingsService,
        }),
      );
      const current = yield* taskStore.getTask(input);
      yield* requirePullRequestManagement(current);
      const metadata = yield* taskStore.getTaskDelivery(input);
      if (metadata.pullRequest !== undefined) {
        return yield* Effect.fail(
          new HostValidationError({
            field: "taskId",
            message: `Task ${taskId} already has a linked pull request.`,
            details: { repoPath, taskId },
          }),
        );
      }
      yield* ensureNoDirectMergeEffect({
        operation: "detect_pull_request",
        repoPath,
        taskId,
        directMerge: metadata.directMerge,
      });

      const repoConfig = yield* requireShared(
        yield* dependencies.workspaceSettingsService.readRepoSettings(input),
        targetBranchSettings([current]),
      );
      const effectiveRepoPath = repoConfig.repoPath;
      const taskContext = yield* requireTaskBranches(dependencies, {
        workspaceId: input.workspaceId,
        repoPath: effectiveRepoPath,
        task: current,
        operationLabel: "Pull request detection",
        config: repoConfig,
      });
      const provider = yield* dependencies.gitProviderResolver.resolve(repoConfig);
      const pullRequests = yield* provider.pullRequests();
      const openPullRequest = yield* pullRequests.findOpenForSourceBranch({
        repoConfig,
        sourceBranch: taskContext.sourceBranch,
      });
      if (openPullRequest !== undefined) {
        yield* requirePullRequestProviderMatch({
          configuredProviderId: provider.getDescriptor().id,
          linkedProviderId: openPullRequest.record.providerId,
        });
        yield* taskStore.setPullRequest({
          workspaceId: input.workspaceId,
          repoPath: effectiveRepoPath,
          taskId,
          pullRequest: openPullRequest.record,
        });
        return {
          outcome: "linked",
          pullRequest: openPullRequest.record,
        };
      }

      const pullRequest = yield* pullRequests.findLatestMergedForSourceBranch({
        repoConfig,
        sourceBranch: taskContext.sourceBranch,
      });
      if (pullRequest !== undefined) {
        yield* requirePullRequestProviderMatch({
          configuredProviderId: provider.getDescriptor().id,
          linkedProviderId: pullRequest.record.providerId,
        });
        return {
          outcome: "merged",
          pullRequest: pullRequest.record,
        };
      }

      return {
        outcome: "not_found",
        sourceBranch: taskContext.sourceBranch,
        targetBranch: taskContext.targetBranch,
      };
    });
  },
});
