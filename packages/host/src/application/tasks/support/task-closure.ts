import { backgroundStep } from "../../operation-progress/background-operation-progress";
import { Effect, type Scope } from "effect";
import {
  HostDependencyError,
  type HostOperationError,
  type HostValidationErrorAggregate,
} from "../../../effect/host-errors";
import type { TaskActivityGuardPort } from "../../../ports/task-activity-guard-port";
import type {
  DecideTaskTransition,
  TaskRecord,
  TaskStoreError,
  TaskStorePort,
} from "../../../ports/task-repository-ports";
import type { TaskSessionLifecycleCoordinator } from "../worktrees/task-session-lifecycle-coordinator";

type TaskClosureStore = Pick<TaskStorePort, "transitionTask">;

/** Runs the cleanup of a closure under the task lifecycle lock, then commits the decided state. */
export const completeTaskClosure = <CleanupError, DecideError>({
  cleanup,
  decide,
  operation,
  taskId,
  workspaceId,
  taskActivityGuard,
  taskSessionLifecycleCoordinator,
  taskStore,
}: {
  cleanup: Effect.Effect<void, CleanupError, Scope.Scope>;
  decide: DecideTaskTransition<DecideError>;
  operation: string;
  taskId: string;
  workspaceId: string;
  taskActivityGuard: TaskActivityGuardPort | undefined;
  taskSessionLifecycleCoordinator: TaskSessionLifecycleCoordinator | undefined;
  taskStore: TaskClosureStore;
}): Effect.Effect<
  TaskRecord,
  | CleanupError
  | DecideError
  | HostDependencyError
  | HostOperationError
  | HostValidationErrorAggregate
  | TaskStoreError
> =>
  Effect.scoped(
    Effect.gen(function* () {
      if (!taskSessionLifecycleCoordinator) {
        return yield* Effect.fail(
          new HostDependencyError({
            dependency: "taskSessionLifecycleCoordinator",
            operation,
            message: `Task session lifecycle coordinator is required to ${operation}.`,
          }),
        );
      }
      yield* taskSessionLifecycleCoordinator.acquireLifecycle(workspaceId, [taskId], operation);
      if (taskActivityGuard) {
        yield* taskActivityGuard.ensureNoUnresolvedHandoff({ workspaceId, taskId });
      }
      yield* cleanup;
      return yield* backgroundStep(
        { id: "task-close", label: "Close task" },
        Effect.suspend(() => taskStore.transitionTask({ taskId, workspaceId, decide })),
      );
    }),
  );
