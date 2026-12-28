import { prepareManagedTaskCleanup } from "../support/managed-task-cleanup";
import { backgroundStep } from "../../operation-progress/background-operation-progress";
import { Effect } from "effect";
import { removedArtifactChanges } from "../artifact-changes";
import {
  appendTaskCleanupProgress,
  clearTaskResetDelivery,
  createTaskCleanupProgressState,
  planTaskResetSteps,
} from "../support/task-cleanup-progress";
import { runTaskCleanup } from "../support/task-cleanup-plan";
import { enrichTask } from "../support/task-workflow-helpers";
import { taskCleanupRunner } from "../worktrees/task-placement";
import { requireNoUnpublishedDirectMerge } from "../support/direct-merge-block";
import { coreTaskTransition, decideCoreTaskAction } from "../support/task-workflow-events";
import { createTaskMutationProgressFailure } from "../task-mutation-progress-failure";
import type { TaskService, TaskServiceUseCaseInput } from "../task-service";

export const createTaskFullResetUseCase = (services: TaskServiceUseCaseInput) => ({
  resetTask(input: Parameters<TaskService["resetTask"]>[0]) {
    return Effect.gen(function* () {
      const { workspaceId, taskId } = input;
      const {
        taskSessionLifecycleCoordinator,
        taskStore,
        taskWorkflows,
        taskCleanup,
        terminalService,
        completionState,
      } = services;
      yield* taskSessionLifecycleCoordinator.acquireLifecycle(workspaceId, [taskId], "reset task");
      const current = yield* taskStore.getTask(input);
      const workflow = taskWorkflows.forTask(current);
      // A reset of an open task keeps the status and still clears the task.
      yield* Effect.fromResult(decideCoreTaskAction("reset", current));
      yield* requireNoUnpublishedDirectMerge(taskStore, input, current.status);
      const taskRef = { workspaceId, taskId };
      // Confirm ownership while the runner can still inspect the worktree that reset will remove.
      if (current.pendingRunnerId)
        yield* services.reconcileForReset({ ...taskRef, runnerId: current.pendingRunnerId });
      const cleanupProgress = createTaskCleanupProgressState();
      const { plan, workflowRoles, hasWorkflowSessions } = yield* prepareManagedTaskCleanup(
        services,
        {
          workspaceId,
          task: current,
          workflow,
          operation: "reset",
          progress: cleanupProgress,
        },
      );
      let taskStoreWriteCompleted = false;
      const artifactIds = (yield* taskStore.listArtifacts(input)).map(
        (artifact) => artifact.artifactId,
      );
      yield* planTaskResetSteps(current, [
        artifactIds.length > 0 && { id: "artifacts", label: "Clear task artifacts" },
        hasWorkflowSessions && { id: "session-records", label: "Remove task session links" },
      ]);
      return yield* Effect.gen(function* () {
        if (plan) {
          yield* runTaskCleanup(
            { taskCleanup, terminalService },
            { plan, progress: cleanupProgress, operation: "task_reset" },
          );
        }
        yield* backgroundStep(
          { id: "artifacts", label: "Clear task artifacts" },
          taskStore.clearTaskArtifacts(taskRef),
          () => artifactIds.length > 0 && {},
        );
        taskStoreWriteCompleted = true;
        if (artifactIds.length > 0) cleanupProgress.completedSteps.push("cleared task artifacts");
        yield* backgroundStep(
          { id: "session-records", label: "Remove task session links" },
          taskStore.clearAgentSessionsByRoles({ ...taskRef, roles: [...workflowRoles] }),
          () => hasWorkflowSessions && {},
        );
        if (hasWorkflowSessions) cleanupProgress.completedSteps.push("removed task session links");
        yield* clearTaskResetDelivery(
          taskStore,
          completionState,
          taskRef,
          current,
          cleanupProgress,
        );
        // Nothing of the task stays on its runner, so the next start can use another one.
        const runnerId = taskCleanupRunner(current);
        if (runnerId) yield* taskStore.releaseTaskRunner({ ...taskRef, runnerId });
        const updated = yield* backgroundStep(
          { id: "task-reset", label: "Reset task status" },
          taskStore.transitionTask({
            ...taskRef,
            decide: coreTaskTransition(taskWorkflows, "reset"),
          }),
          (updated) => updated.status !== current.status && {},
        );
        return { task: enrichTask(workflow, updated), removedArtifactIds: artifactIds };
      }).pipe(
        Effect.catch((error) => {
          const decoratedFailure = appendTaskCleanupProgress(error, {
            operation: "task_reset",
            removedWorktrees: cleanupProgress.removedWorktrees,
            deletedBranches: cleanupProgress.deletedBranches,
            completedSteps: cleanupProgress.completedSteps,
          });
          const failure = taskStoreWriteCompleted
            ? createTaskMutationProgressFailure(
                "reset-task",
                taskId,
                decoratedFailure,
                removedArtifactChanges(taskId, artifactIds),
              )
            : decoratedFailure;
          return Effect.fail(failure);
        }),
      );
    }).pipe(Effect.scoped);
  },
});
