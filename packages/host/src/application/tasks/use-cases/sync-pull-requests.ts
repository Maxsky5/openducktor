import { pullRequestRecordsMatch } from "../../pull-requests/pull-request-records";
import { Effect } from "effect";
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
import { readLinkedPullRequests } from "./read-linked-pull-requests";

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
  "repoPullRequestSync" | "repoPullRequestSyncDetailed"
> => {
  const linkTaskPullRequests = createTaskPullRequestLinks({ taskStore, taskMergeGit });

  const repoPullRequestSyncDetailed: TaskService["repoPullRequestSyncDetailed"] = (pass) => {
    const changedTaskIds = new Set<string>();
    const sync: Effect.Effect<TaskPullRequestSyncResult, TaskServiceError> = Effect.gen(
      function* () {
        const { workspaceId, repoSettings, repoConfig } = pass;

        const tasks = yield* taskStore.listPullRequestSyncCandidates({ workspaceId });
        const closureFailures: AutoCloseFailure[] = [];
        const readLink = readLinkedPullRequests(
          pass,
          tasks.map((task) => task.pullRequest),
        );
        for (const [index, task] of tasks.entries()) {
          const pullRequest = task.pullRequest;
          const updated = yield* readLink(index);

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
                  workspaceId,
                  repoPath: repoConfig.repoPath,
                  taskId: task.id,
                  sourceBranch: updated.sourceBranch,
                  targetBranch: updated.targetBranch,
                  mergedHeadOid: updated.headOid ?? null,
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
              workspaceId,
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
    ).pipe(Effect.scoped);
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
        const dependencies = yield* requireDependencies(() =>
          requirePullRequestSyncDependencies({ gitProviderResolver, workspaceSettingsService }),
        );
        const opening = yield* openWorkspacePullRequestPass(dependencies, input.workspaceId);
        if (!opening.ran) return { ok: false, reason: opening.reason, message: opening.message };
        const result = yield* repoPullRequestSyncDetailed(opening.pass).pipe(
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
  };
};
