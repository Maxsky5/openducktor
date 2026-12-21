import { pullRequestRecordsMatch } from "../support/pull-request-records-match";
import { Effect } from "effect";
import { requirePullRequestProviderMatch } from "../../pull-requests/pull-request-provider-match";
import {
  requireDependencies,
  requireMergedTaskCleanupDependencies,
  requirePullRequestSyncDependencies,
} from "../support/required-task-dependencies";
import {
  syncedMergedTaskFailure,
  syncMergedPullRequest,
} from "../support/close-synced-merged-task";
import { TaskMutationProgressFailure } from "../task-mutation-progress-failure";
import type {
  AutoCloseFailure,
  TaskPullRequestSyncResult,
  TaskService,
  TaskServiceError,
  TaskServiceUseCaseInput,
} from "../task-service";
import { openWorkspacePullRequestPass } from "../../pull-requests/workspace-pull-request-pass";
import { createTaskPullRequestLinks } from "./link-task-pull-requests";

export const createTaskPullRequestSyncUseCases = ({
  gitPort,
  gitProviderResolver,
  taskStore,
  taskCleanup,
  taskWorkflows,
  settingsConfig,
  taskActivityGuard,
  taskSessionLifecycleCoordinator,
  taskWorktreeService,
  terminalService,
  worktreeFiles,
  workspaceSettingsService,
  worktreeOwners,
  taskMergeGit,
}: TaskServiceUseCaseInput): Pick<
  TaskService,
  "repoPullRequestSync" | "repoPullRequestSyncDetailed" | "openPullRequestPass"
> => {
  const openPullRequestPass: TaskService["openPullRequestPass"] = (input) =>
    requireDependencies(() =>
      requirePullRequestSyncDependencies({ gitProviderResolver, workspaceSettingsService }),
    ).pipe(
      Effect.flatMap((dependencies) =>
        openWorkspacePullRequestPass(dependencies, input.workspaceId),
      ),
    );
  const linkTaskPullRequests = createTaskPullRequestLinks({ taskStore, taskMergeGit });

  const repoPullRequestSyncDetailed: TaskService["repoPullRequestSyncDetailed"] = (input) => {
    const changedTaskIds = new Set<string>();
    const sync: Effect.Effect<TaskPullRequestSyncResult, TaskServiceError> = Effect.gen(
      function* () {
        const { pass } = input;
        const { repoSettings, repoConfig, pullRequests, providerId } = pass;
        const effectiveRepoPath = repoConfig.repoPath;

        const tasks = yield* taskStore.listPullRequestSyncCandidates({
          workspaceId: input.workspaceId,
        });
        const closureFailures: AutoCloseFailure[] = [];
        for (const task of tasks) {
          const pullRequest = task.pullRequest;
          if (!pullRequest) {
            continue;
          }

          yield* requirePullRequestProviderMatch({
            configuredProviderId: providerId,
            linkedProviderId: pullRequest.providerId,
          });
          const updated = yield* pullRequests.refresh({
            repoConfig,
            linkedPullRequest: pullRequest,
          });
          yield* requirePullRequestProviderMatch({
            configuredProviderId: providerId,
            linkedProviderId: updated.record.providerId,
          });

          // Sync candidates exclude closed tasks.
          if (updated.record.state === "merged") {
            const cleanupDependencies = yield* requireDependencies(() =>
              requireMergedTaskCleanupDependencies(
                {
                  gitPort,
                  settingsConfig,
                  taskWorktreeService,
                  terminalService,
                  workspaceSettingsService,
                  worktreeFiles,
                },
                "repo_pull_request_sync",
              ),
            );
            // A task that cannot close does not stop the sync of the other tasks.
            const closure = yield* Effect.result(
              syncMergedPullRequest(
                {
                  ...cleanupDependencies,
                  taskCleanup,
                  taskStore,
                  taskWorkflows,
                  taskActivityGuard,
                  taskSessionLifecycleCoordinator,
                  worktreeOwners,
                },
                {
                  workspaceId: input.workspaceId,
                  repoPath: effectiveRepoPath,
                  taskId: task.id,
                  sourceBranch: updated.sourceBranch,
                  targetBranch: updated.targetBranch,
                  removeWorktreeOnClose: task.removeWorktreeOnClose,
                  pullRequest: updated.record,
                  repoSettings,
                },
                () => changedTaskIds.add(task.id),
              ),
            );
            if (closure._tag === "Failure")
              closureFailures.push({ taskId: task.id, failure: closure.failure });
          } else if (!pullRequestRecordsMatch(updated.record, pullRequest)) {
            yield* taskStore.setPullRequest({
              workspaceId: input.workspaceId,
              taskId: task.id,
              pullRequest: updated.record,
            });
            changedTaskIds.add(task.id);
          }
        }

        yield* linkTaskPullRequests(pass, (taskId) => changedTaskIds.add(taskId));

        return {
          changedTaskIds: [...changedTaskIds],
          autoCloseFailures: closureFailures,
        };
      },
    );
    return Effect.gen(function* () {
      const result = yield* Effect.result(sync);
      if (result._tag === "Success") {
        return result.success;
      }
      const failure = result.failure;
      if (changedTaskIds.size === 0) {
        return yield* Effect.fail(failure);
      }
      return yield* Effect.fail(
        new TaskMutationProgressFailure({
          operation: "repo-pull-request-sync",
          changes: { taskIds: [...changedTaskIds], removedTaskIds: [] },
          failure,
        }),
      );
    });
  };

  return {
    repoPullRequestSync(input) {
      return Effect.gen(function* () {
        const opening = yield* openPullRequestPass(input);
        if (!opening.ran) return { ok: false, reason: opening.reason, message: opening.message };
        const result = yield* repoPullRequestSyncDetailed({
          workspaceId: input.workspaceId,
          pass: opening.pass,
        }).pipe(
          Effect.catchTag("TaskMutationProgressFailure", (partialFailure) =>
            Effect.fail(partialFailure.failure),
          ),
        );
        const failure = syncedMergedTaskFailure(result.autoCloseFailures);
        if (failure) return yield* Effect.fail(failure);
        return { ok: true };
      });
    },
    repoPullRequestSyncDetailed,
    openPullRequestPass,
  };
};
