import { prepareManagedTaskCleanup } from "../support/managed-task-cleanup";
import { planBackgroundSteps } from "../../operation-progress/background-operation-progress";
import { Effect } from "effect";
import { TaskAssetError } from "../../../effect/task-asset-error";
import {
  appendTaskCleanupProgress,
  createTaskCleanupProgressState,
} from "../support/task-cleanup-progress";
import { runTaskCleanup } from "../support/task-cleanup-plan";
import { runTaskBrowserTabCleanup } from "../support/task-cleanup-support";
import { TaskMutationProgressFailure } from "../task-mutation-progress-failure";
import type { TaskServiceUseCaseInput, TaskServiceWithMutationProgress } from "../task-service";

export const createTaskDeleteUseCase = (
  services: TaskServiceUseCaseInput,
): Pick<TaskServiceWithMutationProgress, "deleteTask"> => ({
  deleteTask(input) {
    return Effect.gen(function* () {
      yield* planBackgroundSteps(
        { id: "terminals", label: "Stop task terminals" },
        { id: "browser-tabs", label: "Close task browser tabs" },
        { id: "task-delete", label: "Delete task" },
      );
      const { workspaceId, taskId } = input;
      const {
        taskSessionLifecycleCoordinator,
        taskStore,
        taskWorkflows,
        taskCleanup,
        terminalService,
        completionState,
        taskBranchClaims,
        browserTabs,
      } = services;
      yield* taskSessionLifecycleCoordinator.acquireLifecycle(
        workspaceId,
        [taskId],
        "delete tasks",
      );
      const task = yield* taskStore.getTask(input);
      const workflow = taskWorkflows.forTask(task);

      const targetTaskIds = [taskId];
      const cleanupProgress = createTaskCleanupProgressState();
      const { plan } = yield* prepareManagedTaskCleanup(services, {
        workspaceId,
        task,
        workflow,
        operation: "delete",
        progress: cleanupProgress,
      });
      let durableDeleteCommitted = false;
      return yield* Effect.gen(function* () {
        if (plan) {
          yield* runTaskCleanup(
            { taskCleanup, terminalService },
            { plan, progress: cleanupProgress, operation: "task_delete" },
          );
        }
        yield* runTaskBrowserTabCleanup({
          browserTabs,
          unassignedTargets: plan ? null : services.syncTargets,
          progress: cleanupProgress,
          taskId,
          workspaceId,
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
          plan
            ? taskBranchClaims.forgetTasks({ workspaceId, taskIds: targetTaskIds })
            : Effect.void,
        );
        const discarded = yield* Effect.result(plan ? completionState.discard(input) : Effect.void);
        if (deletion._tag === "Failure") return yield* Effect.fail(deletion.failure);
        if (forgotten._tag === "Failure") return yield* Effect.fail(forgotten.failure);
        if (discarded._tag === "Failure") return yield* Effect.fail(discarded.failure);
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
