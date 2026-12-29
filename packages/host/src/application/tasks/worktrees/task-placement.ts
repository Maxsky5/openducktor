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
import type { TaskIdInput } from "../task-inputs";

export const placementGuardKey = ({ workspaceId, taskId }: TaskIdInput) => [
  "placement",
  workspaceId,
  taskId,
];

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
  const acquire = (target: TaskPlacement) => tryGuard(placementGuardKey(target));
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
  const release = (target: TaskPlacement) =>
    store
      .releaseTaskRunner(target)
      .pipe(Effect.flatMap((released) => (released ? changed(target) : Effect.void)));
  const reconcile = (target: TaskPlacement) =>
    Effect.gen(function* () {
      const { state } = yield* inspect(target).pipe(
        Effect.mapError((cause) => toHostOperationError(cause, "placement.inspect")),
      );
      if (state === "unsettled")
        return yield* new HostValidationError({
          field: "runnerId",
          message: "The runner is still preparing this task. Wait for the preparation to finish.",
        });
      return yield* store.settleTaskRunner(target, state);
    });
  return {
    publish,
    reconcileForReset: (target) =>
      requireGuard(target).pipe(
        Effect.andThen(reconcile(target)),
        Effect.flatMap((updated) => (updated ? changed(target, publishInMutation) : Effect.void)),
      ),
    // Publish after the guard closes so a failed check leaves a visible unconfirmed start.
    reconcile: (target) =>
      Effect.scoped(
        Effect.gen(function* () {
          if (!(yield* acquire(target))) return false;
          return yield* reconcile(target);
        }),
      ).pipe(
        Effect.onExit((exit) =>
          Exit.isFailure(exit) || exit.value ? changed(target) : Effect.void,
        ),
        Effect.asVoid,
      ),
    prepare: (target, work) =>
      Effect.uninterruptibleMask((restore) => {
        let reserved = false;
        return Effect.scoped(
          Effect.gen(function* () {
            yield* requireGuard(target);
            if ((yield* store.reserveTaskRunner(target)) === "owned")
              return { value: yield* restore(work), release: Effect.void };
            reserved = true;
            const announced = yield* Effect.exit(changed(target));
            if (Exit.isFailure(announced)) {
              yield* store.settleTaskRunner(target, "absent");
              return yield* Effect.failCause(announced.cause);
            }
            const result = yield* Effect.exit(restore(work));
            if (Exit.isSuccess(result)) {
              yield* store.settleTaskRunner(target, "prepared");
              return { value: result.value, release: release(target) };
            }
            // A disconnect does not prove that the runner rolled back. Only that runner can release the reservation.
            const failure = Cause.findErrorOption(result.cause);
            const reason = failure._tag === "Some" ? readRunnerFailure(failure.value) : undefined;
            if (!reason) yield* reconcile(target);
            else if (reason.kind !== "outcome_unknown")
              yield* store.settleTaskRunner(target, "absent");
            return yield* Effect.failCause(result.cause);
          }),
        ).pipe(Effect.onExit(() => (reserved ? changed(target) : Effect.void)));
      }),
  };
};
