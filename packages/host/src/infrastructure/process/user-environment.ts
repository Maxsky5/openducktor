import { Effect, type Scope } from "effect";
import { createKeyedSharedFlight } from "../../effect/shared-flight";
import type {
  UserEnvironmentPort,
  UserEnvironmentResolution,
  UserEnvironmentState,
} from "../../ports/user-environment-port";

/**
 * Creates the user environment. The first read or refresh starts the first resolution, and the
 * others share it. Closing the scope stops a resolution that runs.
 */
export const createUserEnvironment = (
  resolve: Effect.Effect<UserEnvironmentResolution>,
  scope: Scope.Scope,
): UserEnvironmentPort => {
  let state: UserEnvironmentState | null = null;
  const flight = createKeyedSharedFlight<"resolve", UserEnvironmentState, never>({ scope });
  const resolveAndStore = flight.run(
    "resolve",
    resolve.pipe(
      Effect.map((next) => {
        state = { ...next, revision: state === null ? 0 : state.revision + 1 };
        return state;
      }),
    ),
  );

  return {
    current: Effect.suspend(() => (state === null ? resolveAndStore : Effect.succeed(state))),
    isPending: () => state === null,
    refresh: () => Effect.asVoid(resolveAndStore),
  };
};
