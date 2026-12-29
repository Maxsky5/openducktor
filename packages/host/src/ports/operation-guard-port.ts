import type { Effect, Scope } from "effect";
import type { HostOperationError } from "../effect/host-errors";

/** A nonblocking process guard. The enclosing scope owns the reservation. */
export type TryGuard = (
  key: readonly string[],
) => Effect.Effect<boolean, HostOperationError, Scope.Scope>;
