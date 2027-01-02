import type { RunnerSummary } from "@openducktor/contracts";
import { Effect, Option } from "effect";
import { type HostError, RunnerOperationError } from "../../effect/host-errors";
import {
  withRunner,
  type RunnerConnection,
  type RunnerRegistryPort,
} from "../../ports/runner-registry-port";
import { isRunnerUnavailable, runnerFailure } from "./runner-failure";

/** A lost link ends only its part of a fan-out read or observation. Explicit targets require a live link. */
export const observeOnlineRunner = <A>(
  registry: Pick<RunnerRegistryPort, "resolve" | "isCurrent">,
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

/** How long a view waits for another computer. A computer that sleeps stays online for 45 seconds. */
export const VIEW_WAIT_MS = 500;

/**
 * The read of a view. A runner on another computer that answers late counts as an offline one, so
 * it does not hold what the other runners show. The embedded runner is part of this process.
 */
export const viewOnlineRunner = <A>(
  registry: RunnerRegistryPort,
  { kind, ...target }: Pick<RunnerSummary, "runnerId" | "kind"> & { workspaceId?: string },
  work: Effect.Effect<A, HostError>,
) => {
  const read = observeOnlineRunner(registry, target, work);
  return kind === "embedded"
    ? read
    : read.pipe(Effect.timeoutOption(VIEW_WAIT_MS), Effect.map(Option.getOrUndefined));
};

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
