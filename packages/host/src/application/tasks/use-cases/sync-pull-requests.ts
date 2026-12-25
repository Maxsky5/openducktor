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
import { createTaskPullRequestMatcher } from "./link-task-pull-requests";
import { createTaskPullRequestReader } from "./read-task-pull-requests";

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
  "repoPullRequestSync" | "readTaskPullRequests" | "repoPullRequestSyncDetailed"
> => {
  const matchTaskPullRequests = createTaskPullRequestMatcher(taskMergeGit);

  const readTaskPullRequests = createTaskPullRequestReader({ taskStore, matchTaskPullRequests });

  const repoPullRequestSyncDetailed: TaskService["repoPullRequestSyncDetailed"] = (pass, reads) => {
    const changedTaskIds = new Set<string>();
    const sync: Effect.Effect<TaskPullRequestSyncResult, TaskServiceError> = Effect.gen(
      function* () {
        const { workspaceId, repoSettings, repoConfig } = pass;
        const { updates, linkableTaskIds } = reads;

        const tasks =
          updates.length > 0 ? yield* taskStore.listPullRequestSyncCandidates({ workspaceId }) : [];
        const tasksById = new Map(tasks.map((task) => [task.id, task]));
        const closureFailures: AutoCloseFailure[] = [];
        for (const { taskId, linked, current: updated } of updates) {
          const task = tasksById.get(taskId);
          // The task closed, or its link changed, after the read. The next sync reads it again.
          if (!task || !pullRequestRecordsMatch(task.pullRequest, linked)) continue;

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
          } else {
            yield* taskStore.setPullRequest({
              workspaceId,
              taskId: task.id,
              pullRequest: updated.record,
            });
            changedTaskIds.add(task.id);
          }
        }

        if (linkableTaskIds.size > 0) {
          const candidates = yield* taskStore.listPullRequestLinkCandidates({ workspaceId });
          yield* matchTaskPullRequests(
            pass,
            candidates.filter(({ id }) => linkableTaskIds.has(id)),
            (taskId, pullRequest) =>
              taskStore
                .setPullRequest({ workspaceId, taskId, pullRequest })
                .pipe(Effect.andThen(Effect.sync(() => changedTaskIds.add(taskId)))),
          );
        }
        if (reads.failure) return yield* Effect.fail(reads.failure);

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
        const dependencies = yield* requireDependencies(() =>
          requirePullRequestSyncDependencies({ gitProviderResolver, workspaceSettingsService }),
        );
        const opening = yield* openWorkspacePullRequestPass(dependencies, input.workspaceId);
        if (!opening.ran) return { ok: false, reason: opening.reason, message: opening.message };
        const reads = yield* readTaskPullRequests(opening.pass);
        const result = yield* repoPullRequestSyncDetailed(opening.pass, reads).pipe(
          Effect.catchTag("TaskMutationProgressFailure", (partialFailure) =>
            Effect.fail(partialFailure.failure),
          ),
        );
        const failure = syncedMergedTaskFailure(result.autoCloseFailures);
        if (failure) return yield* Effect.fail(failure);
        return { ok: true };
      });
    },
    readTaskPullRequests,
    repoPullRequestSyncDetailed,
  };
};
