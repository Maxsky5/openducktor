import { Effect } from "effect";
import { ensureCleanTaskWorktree } from "../../../domain/task";
import { errorMessage, HostValidationError } from "../../../effect/host-errors";
import { requirePullRequestProviderMatch } from "../../pull-requests/pull-request-provider-match";
import { loadOpenApprovalContext } from "../support/approval-readiness";
import { requireShared } from "../../workspaces/shared-repo-settings-reads";
import { targetBranchSettings } from "../../workspaces/shared-setting-needs";
import {
  pullRequestLinkFailure,
  pullRequestWriteFailure,
} from "../support/pull-request-publication-errors";
import {
  requireDependencies,
  requirePullRequestLinkDependencies,
  requirePullRequestUpsertDependencies,
} from "../support/required-task-dependencies";
import { ensureNoDirectMergeEffect } from "../support/direct-merge-block";
import { requirePullRequestManagement } from "../support/task-workflow-events";
import type { CreateTaskServiceInput, TaskService } from "../task-service";
import { gitProviderWorkspaceOf } from "../../git/git-provider-workspace";

type Cases = Pick<TaskService, "linkPullRequest" | "upsertPullRequest" | "unlinkPullRequest">;
export const createTaskPullRequestManagementUseCases = ({
  taskWorkflows,
  gitPort,
  taskGit,
  gitProviderResolver,
  taskStore,
  settingsConfig,
  taskWorktreeService,
  workspaceSettingsService,
}: CreateTaskServiceInput): Cases => ({
  linkPullRequest(input) {
    return Effect.gen(function* () {
      const { workspaceId, taskId, number } = input;
      const dependencies = yield* requireDependencies(() =>
        requirePullRequestLinkDependencies({
          gitProviderResolver,
          workspaceSettingsService,
        }),
      );
      const current = yield* taskStore.getTask(input);
      yield* requirePullRequestManagement(current);
      const metadata = yield* taskStore.getTaskMetadata(input);
      const linked = metadata.pullRequest;
      // An agent that updates its pull request saves it again. The pull request sync refreshes open records.
      if (linked?.number === number) return linked;
      if (linked !== undefined) {
        return yield* new HostValidationError({
          field: "number",
          message: `Task ${taskId} already has pull request #${linked.number}. Unlink it in the task details before you link #${number}.`,
          details: { workspaceId, taskId, linkedNumber: linked.number, number },
        });
      }
      yield* ensureNoDirectMergeEffect({
        operation: "link_pull_request",
        workspaceId,
        taskId,
        directMerge: metadata.directMerge,
      });
      const repoConfig = yield* gitProviderWorkspaceOf(
        yield* dependencies.workspaceSettingsService.getLocalRepoConfig(input),
      );
      const provider = yield* dependencies.gitProviderResolver.resolve(repoConfig);
      const selectedProviderId = provider.getDescriptor().id;
      const pullRequests = yield* provider.pullRequests();
      const pullRequest = yield* pullRequests.getByNumber({ repoConfig, number });
      yield* requirePullRequestProviderMatch({
        configuredProviderId: selectedProviderId,
        linkedProviderId: pullRequest.record.providerId,
      });
      yield* taskStore.setPullRequest({
        workspaceId: input.workspaceId,
        taskId,
        pullRequest: pullRequest.record,
      });
      return pullRequest.record;
    });
  },
  upsertPullRequest(input) {
    return Effect.gen(function* () {
      const { taskId, content } = input;
      const dependencies = yield* requireDependencies(() =>
        requirePullRequestUpsertDependencies({
          gitPort,
          taskGit,
          gitProviderResolver,
          settingsConfig,
          taskWorktreeService,
          workspaceSettingsService,
        }),
      );
      const current = yield* taskStore.getTask(input);
      const repoSettings = yield* dependencies.workspaceSettingsService.readRepoSettings(input);
      const repoConfig = yield* requireShared(repoSettings, targetBranchSettings([current]));
      const providerWorkspace = yield* gitProviderWorkspaceOf(repoConfig);
      const effectiveRepoPath = providerWorkspace.repoPath;
      const metadata = yield* taskStore.getTaskMetadata(input);
      yield* ensureNoDirectMergeEffect({
        operation: "upsert_pull_request",
        workspaceId: input.workspaceId,
        taskId,
        directMerge: metadata.directMerge,
      });
      const approval = yield* loadOpenApprovalContext(
        dependencies,
        taskWorkflows.forTask(current),
        taskId,
        current,
        metadata,
        repoConfig,
      );
      yield* Effect.try({
        try: () => ensureCleanTaskWorktree(approval),
        catch: (cause) =>
          new HostValidationError({
            message: errorMessage(cause),
            cause,
          }),
      });
      const provider = yield* dependencies.gitProviderResolver.resolve(repoConfig);
      const pullRequests = yield* provider.pullRequests();
      // A REST provider write can fail after the push, so its errors name the pushed branch.
      const reportsPublishedBranch = ["azure_devops", "gitlab"].includes(
        provider.getDescriptor().id,
      );
      if (approval.pullRequest !== undefined) {
        yield* requirePullRequestProviderMatch({
          configuredProviderId: provider.getDescriptor().id,
          linkedProviderId: approval.pullRequest.providerId,
        });
      }
      const remote = yield* pullRequests.resolvePublishRemote({ repoConfig: providerWorkspace });
      const pushResult = yield* dependencies.gitPort.pushBranch(
        approval.workingDirectory,
        approval.sourceBranch,
        {
          remote,
          setUpstream: true,
          forceWithLease: false,
        },
      );
      if (pushResult.outcome === "rejected_non_fast_forward") {
        return yield* new HostValidationError({
          field: "taskId",
          message: `Failed to push the task branch before creating the pull request: ${pushResult.output}`,
          details: { repoPath: effectiveRepoPath, taskId },
        });
      }
      const pushDetails = {
        repoPath: effectiveRepoPath,
        taskId,
        remote,
        branch: approval.sourceBranch,
      };
      const writeFailure = pullRequestWriteFailure(pushDetails);
      const pullRequest = yield* pullRequests
        .upsert({
          repoConfig: providerWorkspace,
          approval,
          title: content.title,
          body: content.body,
        })
        .pipe(Effect.mapError((cause) => (reportsPublishedBranch ? writeFailure(cause) : cause)));
      const linkFailure = pullRequestLinkFailure(pushDetails, pullRequest);
      yield* requirePullRequestProviderMatch({
        configuredProviderId: provider.getDescriptor().id,
        linkedProviderId: pullRequest.providerId,
      }).pipe(Effect.mapError((cause) => (reportsPublishedBranch ? linkFailure(cause) : cause)));
      yield* taskStore
        .setPullRequest({
          workspaceId: input.workspaceId,
          taskId,
          pullRequest,
        })
        .pipe(Effect.mapError((cause) => (reportsPublishedBranch ? linkFailure(cause) : cause)));
      return pullRequest;
    });
  },
  unlinkPullRequest(input) {
    return Effect.gen(function* () {
      const { workspaceId, taskId } = input;
      const current = yield* taskStore.getTask(input);
      yield* requirePullRequestManagement(current);
      if (current.pullRequest === undefined) {
        return yield* new HostValidationError({
          field: "taskId",
          message: `Task ${taskId} does not have a linked pull request.`,
          details: { workspaceId, taskId },
        });
      }
      return yield* taskStore.setPullRequest({
        workspaceId,
        taskId,
        pullRequest: null,
      });
    });
  },
});
