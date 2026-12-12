import { Deferred, Effect, Exit, Fiber } from "effect";
import { HostInvariantError } from "../../effect/host-errors";

/** A call of the runner link that holds something on the other end while it runs. */
export type LinkHold<Held, E> = {
  /** The value of the event that told the caller that the other end holds it. */
  readonly held: Held;
  /** Fails when the call ends before its release, for example when the link closes. */
  readonly lost: Effect.Effect<never, E | HostInvariantError>;
  /** Cancels the call. The other end then releases what the call holds. */
  readonly release: Effect.Effect<void>;
};

/**
 * Starts a cancellable call that holds something on the other end of the link, such as a gate of
 * the runner or a process start of the server, for the life of the call. It waits until the other
 * end holds it. `call` runs the call and calls `held` at the event that tells that the other end
 * holds it. The other end also releases it when the link closes, so the caller keeps no handle of
 * it. `holder` is the end that holds it.
 */
export const holdOverLink = <Held, E>(
  holder: "runner" | "server",
  operation: string,
  call: (held: (value: Held) => void) => Effect.Effect<unknown, E>,
): Effect.Effect<LinkHold<Held, E>, E | HostInvariantError> =>
  Effect.gen(function* () {
    const ready = Deferred.makeUnsafe<Held, E | HostInvariantError>();
    const ended = Deferred.makeUnsafe<never, E | HostInvariantError>();
    const end = (failure: E | HostInvariantError) =>
      Deferred.fail(ready, failure).pipe(Effect.andThen(Deferred.fail(ended, failure)));
    // The call runs on its own fiber, because it lasts until the release.
    const fiber = yield* Effect.forkDetach(
      call((value) => Deferred.doneUnsafe(ready, Exit.succeed(value))).pipe(
        Effect.matchEffect({
          onFailure: end,
          onSuccess: () =>
            end(
              new HostInvariantError({
                invariant: `${holder}_hold_end`,
                message: `The ${holder} ended ${operation} before the ${holder === "runner" ? "server" : "runner"} released it.`,
              }),
            ),
        }),
      ),
    );
    const held = yield* Deferred.await(ready).pipe(
      Effect.onInterrupt(() => Fiber.interrupt(fiber)),
    );
    return { held, lost: Deferred.await(ended), release: Fiber.interrupt(fiber) };
  });
