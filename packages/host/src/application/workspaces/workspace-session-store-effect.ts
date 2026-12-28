import { Effect } from "effect";
import { type HostError, isHostError, toHostOperationError } from "../../effect/host-errors";
import type { TaskStoreError } from "../../ports/task-repository-ports";

/** Runs a Workspace Session store write and reports a store failure as a host error. */
export const storeEffect = <A>(
  effect: Effect.Effect<A, TaskStoreError>,
): Effect.Effect<A, HostError> =>
  effect.pipe(
    Effect.mapError((cause) =>
      isHostError(cause) ? cause : toHostOperationError(cause, "workspaceSession.persist"),
    ),
  );
