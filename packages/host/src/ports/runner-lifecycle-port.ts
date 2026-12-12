import type { Effect } from "effect";
import type {
  HostError,
  HostOperationError,
  HostOperationErrorAggregate,
} from "../effect/host-errors";

/**
 * The report of a stop phase of the runner: each failure of a part as "part: message", in stop
 * order, and the first failure of the lifecycle log of the runner.
 */
type RunnerStopPhaseReport = {
  failedSteps: string[];
  loggingFailure: HostOperationError | undefined;
};

/** A stop phase of the runner. The runner stops and logs each of its parts, in its own order. */
type RunnerStopPhase = () => Effect.Effect<RunnerStopPhaseReport, HostError>;

/**
 * The start and the stop phases of the runner. The server calls each one at its place in the host
 * start and shutdown. The runner owns the parts of each phase and their order.
 */
export type RunnerLifecyclePort = {
  /** Starts the runner work after the server is ready for it. */
  start(): Effect.Effect<void, HostOperationErrorAggregate>;
  /** Stops the runner work that gives results to the server. */
  quiesce: RunnerStopPhase;
  /** Stops the other runner work, after the server stopped the work that uses it. */
  stop: RunnerStopPhase;
  /** Closes the runner resources, after the server applied the last runner results. */
  close: RunnerStopPhase;
};
