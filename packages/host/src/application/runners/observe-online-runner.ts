import { Effect } from "effect";
import { type HostError, RunnerOperationError } from "../../effect/host-errors";
import {
  withRunner,
  type RunnerConnection,
  type RunnerRegistryPort,
} from "../../ports/runner-registry-port";
import { isRunnerUnavailable, runnerFailure } from "./runner-failure";

/** A lost link ends only its part of a fan-out read or observation. Explicit targets require a live link. */
export const observeOnlineRunner = <A>(
  registry: RunnerRegistryPort,
  target: { runnerId: string; workspaceId?: string },
  work: Effect.Effect<A, HostError>,
) =>
  registry.resolve(target).pipe(
    Effect.flatMap((connection) =>
      withRunner(connection, work).pipe(
        Effect.catch((cause) =>
          registry.isCurrent(connection) ? Effect.fail(cause) : Effect.succeed(undefined),
        ),
      ),
    ),
    Effect.catch((cause) =>
      isRunnerUnavailable(cause, target.runnerId) ? Effect.succeed(undefined) : Effect.fail(cause),
    ),
  );

/** A reply belongs to the link that started the work. A lost write may have taken effect. */
export const currentRunnerResult =
  (registry: RunnerRegistryPort, connection: RunnerConnection, operation: "read" | "write") =>
  <A>(work: Effect.Effect<A, Error>) => {
    const lost = () =>
      runnerFailure(
        connection.authority.runnerId,
        operation === "read" ? "runner_offline" : "outcome_unknown",
      );
    return work.pipe(
      Effect.mapError((error) =>
        error instanceof RunnerOperationError && !registry.isCurrent(connection) ? lost() : error,
      ),
      Effect.tap(() => (registry.isCurrent(connection) ? Effect.void : Effect.fail(lost()))),
    );
  };
