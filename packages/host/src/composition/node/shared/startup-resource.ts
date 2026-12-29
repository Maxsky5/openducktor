import { Effect, Exit } from "effect";
/**
 * Opens one startup resource in the startup scope. A failed host start closes the open resources
 * from the last to the first. After a start, the host shutdown closes them, so the scope does not.
 * With `interruptible`, an interrupt can stop the open, as before the scope.
 */
export const acquireForStartup = <A, E, R>(
  acquire: Effect.Effect<A, E, R>,
  release: (resource: A) => Effect.Effect<unknown>,
  options?: { readonly interruptible: true },
) =>
  Effect.acquireRelease(
    acquire,
    (resource, exit) => (Exit.isFailure(exit) ? release(resource) : Effect.void),
    options,
  );
