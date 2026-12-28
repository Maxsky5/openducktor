import { backgroundStep } from "../../operation-progress/background-operation-progress";
import { Effect, type Scope } from "effect";
import {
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
  taskActivityGuard: TaskActivityGuardPort;
  taskSessionLifecycleCoordinator: TaskSessionLifecycleCoordinator;
  taskStore: TaskClosureStore;
}): Effect.Effect<
  TaskRecord,
  CleanupError | DecideError | HostOperationError | HostValidationErrorAggregate | TaskStoreError
> =>
  Effect.scoped(
    Effect.gen(function* () {
      yield* taskSessionLifecycleCoordinator.acquireLifecycle(workspaceId, [taskId], operation);
      yield* taskActivityGuard.ensureNoUnresolvedHandoff({ workspaceId, taskId });
      yield* cleanup;
      return yield* backgroundStep(
        { id: "task-close", label: "Close task" },
        Effect.suspend(() => taskStore.transitionTask({ taskId, workspaceId, decide })),
      );
    }),
  );
