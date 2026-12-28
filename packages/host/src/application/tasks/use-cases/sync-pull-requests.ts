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
import { openPullRequestSync } from "../sync/pull-request-sync-target";
import { runnerSyncFailure } from "../sync/runner-sync-failure";
import { groupSyncCandidates } from "../sync/task-sync-targets";
import { createTaskPullRequestLinks } from "./link-task-pull-requests";
import { readLinkedPullRequests } from "./read-linked-pull-requests";

export const createTaskPullRequestSyncUseCases = ({
  gitPort,
  syncTargets,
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
        const { workspaceId, checkouts } = pass;
        const tasks = yield* taskStore.listPullRequestSyncCandidates({ workspaceId });
        const { groups, waiting } = groupSyncCandidates(checkouts, tasks);
        const closureFailures: AutoCloseFailure[] = [];
        const runnerFailures: TaskServiceError[] = [];
        const deferredTaskIds = waiting.map((task) => task.id);
        for (const { target, tasks: owned } of groups.values()) {
          const unchecked = new Set(owned.map((task) => task.id));
          const work = target.run(
            Effect.gen(function* () {
              const pass = yield* target.read;
              const { repoSettings, repoConfig } = pass;
              const readLink = readLinkedPullRequests(
                pass,
                owned.map((task) => task.pullRequest),
              );
              for (const [index, task] of owned.entries()) {
                const { pullRequest } = task;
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
                unchecked.delete(task.id);
              }
            }).pipe(Effect.scoped),
          );
          // A broken checkout must not stop the sync of the other runners.
          const outcome = yield* Effect.result(work);
          if (outcome._tag === "Success") continue;
          runnerFailures.push(outcome.failure);
          deferredTaskIds.push(...unchecked);
        }
        runnerFailures.push(
          ...(yield* linkTaskPullRequests(pass, (taskId) => changedTaskIds.add(taskId))),
        );

        const result: TaskPullRequestSyncResult = {
          changedTaskIds: [...changedTaskIds],
          autoCloseFailures: closureFailures,
        };
        if (deferredTaskIds.length) result.deferredTaskIds = deferredTaskIds;
        if (runnerFailures.length) result.runnerFailures = runnerFailures;
        return result;
      },
    );
    return sync.pipe(
      Effect.mapError((failure) =>
        changedTaskIds.size === 0
          ? failure
          : new TaskMutationProgressFailure({
              operation: "repo-pull-request-sync",
              changes: { taskIds: [...changedTaskIds], removedTaskIds: [] },
              failure,
            }),
      ),
    );
  };

  return {
    repoPullRequestSync(input) {
      return Effect.gen(function* () {
        const dependencies = yield* requireDependencies(() =>
          requirePullRequestSyncDependencies({ gitProviderResolver, workspaceSettingsService }),
        );
        const opening = yield* openPullRequestSync(input, { ...dependencies, syncTargets });
        if (!opening.ran) return { ok: false, reason: opening.reason, message: opening.message };
        const result = yield* repoPullRequestSyncDetailed(opening.pass).pipe(
          Effect.catchTag("TaskMutationProgressFailure", (partialFailure) =>
            Effect.fail(partialFailure.failure),
          ),
        );
        const failure =
          runnerSyncFailure("repo_pull_request_sync", result.runnerFailures ?? []) ??
          syncedMergedTaskFailure(result.autoCloseFailures);
        if (failure) return yield* Effect.fail(failure);
        return { ok: true };
      });
    },
    repoPullRequestSyncDetailed,
  };
};
