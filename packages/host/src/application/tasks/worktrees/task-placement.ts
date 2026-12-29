import type {
  TaskRecord,
  TaskPlacement,
  TaskStorePort,
} from "../../../ports/task-repository-ports";
import { readRunnerFailure, runnerFailure } from "../../runners/runner-failure";
import { Cause, Effect, Exit, type Scope } from "effect";
import {
  HostValidationError,
  toHostOperationError,
  type HostOperationErrorAggregate,
} from "../../../effect/host-errors";
import type { TryGuard } from "../../../ports/operation-guard-port";
import type { TaskSyncService } from "../sync/task-sync-service";
import type { TaskServiceError } from "../task-service";

/** An unassigned task has no prepared worktree or saved session on any runner. */
export const taskCleanupRunner = (task: Pick<TaskRecord, "runnerId" | "pendingRunnerId">) =>
  task.runnerId ?? task.pendingRunnerId;

export const checkTaskPlacement = (
  task: Pick<TaskRecord, "runnerId" | "pendingRunnerId">,
  runnerId: string,
) => {
  if (task.pendingRunnerId)
    return Effect.fail(
      new HostValidationError({
        field: "runnerId",
        message:
          "A previous start is waiting for its runner. Reconnect that runner before starting again.",
      }),
    );
  if (task.runnerId && task.runnerId !== runnerId)
    return Effect.fail(runnerFailure(task.runnerId, "runner_mismatch"));
  return Effect.void;
};

type PlacedWork<A> = {
  value: A;
  /** Undoes the assignment that this work made, after its worktree is gone. */
  release: Effect.Effect<void, TaskServiceError>;
};

export type TaskPlacementCoordinator = {
  prepare<A>(
    target: TaskPlacement,
    work: Effect.Effect<A, TaskServiceError>,
  ): Effect.Effect<PlacedWork<A>, TaskServiceError>;
  /** A reset already holds the workspace mutation gate. Keep the start guard until cleanup ends. */
  reconcileForReset(target: TaskPlacement): Effect.Effect<void, TaskServiceError, Scope.Scope>;
  reconcile(target: TaskPlacement): Effect.Effect<void, TaskServiceError>;
  publish(target: TaskPlacement): Effect.Effect<void, HostOperationErrorAggregate>;
};

export const createTaskPlacement = ({
  store,
  tryGuard,
  sync,
  inspect,
  notify,
}: {
  store: Pick<TaskStorePort, "reserveTaskRunner" | "settleTaskRunner" | "releaseTaskRunner">;
  tryGuard: TryGuard;
  sync: Pick<TaskSyncService, "runMutation" | "publishTasksUpdated">;
  inspect(
    target: TaskPlacement,
  ): Effect.Effect<{ state: "prepared" | "absent" | "unsettled" }, Error>;
  notify(target: TaskPlacement): Effect.Effect<void>;
}): TaskPlacementCoordinator => {
  const acquire = ({ workspaceId, taskId }: TaskPlacement) =>
    tryGuard(["placement", workspaceId, taskId]);
  const requireGuard = (target: TaskPlacement) =>
    Effect.gen(function* () {
      if (!(yield* acquire(target)))
        return yield* new HostValidationError({
          field: "runnerId",
          message: "Another host is starting this task. Wait for that start to finish.",
        });
    });
  const publishInMutation = ({ workspaceId, taskId }: TaskPlacement) =>
    sync
      .publishTasksUpdated(
        { workspaceId },
        { taskIds: [taskId], removedTaskIds: [] },
        "task-placement",
        [],
      )
      .pipe(Effect.asVoid);
  const publish = (target: TaskPlacement) =>
    sync.runMutation({ workspaceId: target.workspaceId }, publishInMutation(target));
  const changed = (target: TaskPlacement, publishUpdate = publish) =>
    notify(target).pipe(Effect.andThen(publishUpdate(target)));
  const settle = (target: TaskPlacement, state: "absent" | "prepared", publishUpdate = publish) =>
    store
      .settleTaskRunner(target, state)
      .pipe(Effect.flatMap((updated) => (updated ? changed(target, publishUpdate) : Effect.void)));
  const release = (target: TaskPlacement) =>
    store
      .releaseTaskRunner(target)
      .pipe(Effect.flatMap((released) => (released ? changed(target) : Effect.void)));
  const reconcile = (target: TaskPlacement, publishUpdate = publish) =>
    Effect.gen(function* () {
      const { state } = yield* inspect(target).pipe(
        Effect.mapError((cause) => toHostOperationError(cause, "placement.inspect")),
      );
      if (state === "unsettled")
        return yield* new HostValidationError({
          field: "runnerId",
          message: "The runner is still preparing this task. Wait for the preparation to finish.",
        });
      yield* settle(target, state, publishUpdate);
    });
  return {
    publish,
    reconcileForReset: (target) =>
      requireGuard(target).pipe(Effect.andThen(reconcile(target, publishInMutation))),
    reconcile: (target) =>
      Effect.scoped(
        Effect.gen(function* () {
          if (yield* acquire(target)) yield* reconcile(target);
        }),
      ),
    prepare: (target, work) =>
      Effect.scoped(
        Effect.uninterruptibleMask((restore) =>
          Effect.gen(function* () {
            yield* requireGuard(target);
            if ((yield* store.reserveTaskRunner(target)) === "owned")
              return { value: yield* restore(work), release: Effect.void };
            const announced = yield* Effect.exit(changed(target));
            if (Exit.isFailure(announced)) {
              yield* settle(target, "absent");
              return yield* Effect.failCause(announced.cause);
            }
            const result = yield* Effect.exit(restore(work));
            if (Exit.isSuccess(result)) {
              yield* settle(target, "prepared");
              return { value: result.value, release: release(target) };
            }
            // A disconnect does not prove that the runner rolled back. Only that runner can release the reservation.
            const failure = Cause.findErrorOption(result.cause);
            const reason = failure._tag === "Some" ? readRunnerFailure(failure.value) : undefined;
            if (!reason) yield* reconcile(target);
            else if (reason.kind !== "outcome_unknown") yield* settle(target, "absent");
            return yield* Effect.failCause(result.cause);
          }),
        ),
      ),
  };
};
