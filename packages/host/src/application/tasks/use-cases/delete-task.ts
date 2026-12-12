import { planBackgroundSteps } from "../../operation-progress/background-operation-progress";
import { requireShared } from "../../workspaces/shared-repo-settings-reads";
import { cleanupSettings } from "../../workspaces/shared-setting-needs";
import { Effect } from "effect";
import { requireCheckout } from "../../../domain/workspace-checkout";
import { HostDependencyError } from "../../../effect/host-errors";
import { TaskAssetError } from "../../../effect/task-asset-error";
import { requireDependencies } from "../support/required-task-dependencies";
import { requireTaskDeleteDependencies } from "../support/task-cleanup-dependencies";
import {
  appendTaskCleanupProgress,
  createTaskCleanupProgressState,
  stopTaskSessionsWithProgress,
} from "../support/task-cleanup-progress";
import { cleanupSessionDirectories, taskCleanupRoles } from "../support/task-cleanup-roles";
import { planTaskCleanup, runTaskCleanup } from "../support/task-cleanup-plan";
import { readTaskSessionRecords, runTaskBrowserTabCleanup } from "../support/task-cleanup-support";
import { TaskMutationProgressFailure } from "../task-mutation-progress-failure";
import type { TaskServiceUseCaseInput, TaskServiceWithMutationProgress } from "../task-service";

export const createTaskDeleteUseCase = ({
  gitPort,
  taskStore,
  taskBranchClaims,
  taskCleanup,
  taskWorkflows,
  taskActivityGuard,
  settingsConfig,
  terminalService,
  browserTabs,
  workspaceSettingsService,
  worktreeOwners,
  taskSessionLifecycleCoordinator,
  completionState,
}: TaskServiceUseCaseInput): Pick<TaskServiceWithMutationProgress, "deleteTask"> => ({
  deleteTask(input) {
    return Effect.gen(function* () {
      yield* planBackgroundSteps(
        { id: "terminals", label: "Stop task terminals" },
        { id: "browser-tabs", label: "Close task browser tabs" },
        { id: "task-delete", label: "Delete task" },
      );
      const { workspaceId, taskId } = input;
      const dependencies = yield* requireDependencies(() =>
        requireTaskDeleteDependencies(gitPort, settingsConfig, workspaceSettingsService),
      );
      yield* taskSessionLifecycleCoordinator.acquireLifecycle(
        workspaceId,
        [taskId],
        "delete tasks",
      );
      const task = yield* taskStore.getTask(input);
      const workflow = taskWorkflows.forTask(task);

      const targetTaskIds = [taskId];
      const repoConfig = yield* requireShared(
        yield* dependencies.workspaceSettingsService.readRepoSettings(input),
        cleanupSettings([task]),
      );
      const { repoPath: checkoutRepoPath } = yield* requireCheckout(repoConfig);
      const targetTaskSessions = yield* readTaskSessionRecords(
        taskStore,
        targetTaskIds,
        input.workspaceId,
      );
      const hasWorkflowSessions = targetTaskSessions.some(({ sessions }) => sessions.length > 0);
      const activityGuard = taskActivityGuard;
      if (hasWorkflowSessions && !activityGuard) {
        return yield* Effect.fail(
          new HostDependencyError({
            dependency: "taskActivityGuard",
            operation: "task_delete",
            message:
              "task_delete requires runtime session activity checks for tasks with workflow sessions.",
            details: { workspaceId, taskId },
          }),
        );
      }
      const plan = yield* planTaskCleanup(
        {
          taskCleanup,
          lifecycle: taskSessionLifecycleCoordinator,
          worktreeOwners,
        },
        {
          repoConfig,
          checkoutRepoPath,
          task,
          worktrees: {
            kind: "managed",
            operationLabel: "delete",
            sessionDirectories: targetTaskSessions.flatMap(({ sessions }) =>
              cleanupSessionDirectories(sessions, taskCleanupRoles(workflow, sessions)),
            ),
          },
          operationLabel: "delete",
        },
      );
      const cleanupProgress = createTaskCleanupProgressState();
      if (hasWorkflowSessions && activityGuard) {
        yield* stopTaskSessionsWithProgress(
          cleanupProgress,
          activityGuard.cleanupTaskSessions({
            workspaceId: input.workspaceId,
            taskSessions: targetTaskSessions,
          }),
        );
      }
      let durableDeleteCommitted = false;
      return yield* Effect.gen(function* () {
        yield* runTaskCleanup(
          { taskCleanup, terminalService },
          { plan, progress: cleanupProgress, operation: "task_delete" },
        );
        yield* runTaskBrowserTabCleanup({
          browserTabs,
          progress: cleanupProgress,
          taskIds: targetTaskIds,
          workspaceId: repoConfig.workspaceId,
        });
        const deletion = yield* Effect.result(
          taskStore.deleteTask({ workspaceId: input.workspaceId, taskId }),
        );
        durableDeleteCommitted =
          deletion._tag === "Success" ||
          (deletion.failure instanceof TaskAssetError &&
            deletion.failure.durableState === "committed_cleanup_pending");
        if (!durableDeleteCommitted && deletion._tag === "Failure")
          return yield* Effect.fail(deletion.failure);
        // The runner store keeps no claims of a deleted task.
        const forgotten = yield* Effect.result(
          taskBranchClaims.forgetTasks({ workspaceId: input.workspaceId, taskIds: targetTaskIds }),
        );
        const discarded = yield* Effect.forEach(targetTaskIds, (id) =>
          Effect.result(completionState.discard({ workspaceId: input.workspaceId, taskId: id })),
        );
        if (deletion._tag === "Failure") return yield* Effect.fail(deletion.failure);
        if (forgotten._tag === "Failure") return yield* Effect.fail(forgotten.failure);
        for (const result of discarded)
          if (result._tag === "Failure") return yield* Effect.fail(result.failure);
        return {
          ok: true,
          changes: { taskIds: targetTaskIds, removedTaskIds: targetTaskIds },
        };
      }).pipe(
        Effect.mapError((error) =>
          durableDeleteCommitted
            ? new TaskMutationProgressFailure({
                operation: "delete-task",
                changes: { taskIds: targetTaskIds, removedTaskIds: targetTaskIds },
                failure: error,
              })
            : appendTaskCleanupProgress(error, {
                operation: "task_delete",
                removedWorktrees: cleanupProgress.removedWorktrees,
                deletedBranches: cleanupProgress.deletedBranches,
                completedSteps: cleanupProgress.completedSteps,
              }),
        ),
      );
    }).pipe(Effect.scoped);
  },
});
