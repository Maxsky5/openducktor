import { Effect } from "effect";
import { errorMessage, HostOperationError } from "../../../effect/host-errors";

// The failure of a start whose rollback ran. The server and the runner both build it.

/**
 * Rolls back a failed start, then fails with `failure`. When the rollback also fails, it fails with
 * the error that `withRollbackFailure` builds, so the user learns what to clean up.
 */
export const failAfterRollback = <E, F, R extends Error>(
  rollback: Effect.Effect<void, R>,
  failure: E,
  withRollbackFailure: (rollbackFailure: R) => F,
): Effect.Effect<never, E | F> =>
  rollback.pipe(Effect.mapError(withRollbackFailure), Effect.andThen(Effect.fail(failure)));

/** Fails with a `HostOperationError` after the rollback. A rollback failure adds to its message. */
export const failOperationAfterRollback = <Failure, Details extends object>(
  rollback: Effect.Effect<void, Error>,
  failure: Failure,
  error: { operation: string; details: Details },
): Effect.Effect<never, HostOperationError<Details>> =>
  failAfterRollback(
    rollback,
    new HostOperationError<Details>({ ...error, message: errorMessage(failure), cause: failure }),
    rollbackFailureError(failure, error),
  );

/** Builds the error of a failed start whose rollback also failed. */
export const rollbackFailureError =
  <Failure, Details extends object>(
    failure: Failure,
    error: { operation: string; details: Details },
  ) =>
  (rollbackFailure: Error): HostOperationError<Details> =>
    new HostOperationError<Details>({
      ...error,
      message: `${errorMessage(failure)}\n${rollbackFailure.message}`,
      cause: { failure, rollbackFailure },
    });
