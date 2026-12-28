import type { HostCommandInputRecord } from "@openducktor/contracts";
import type {
  OperationFailureResponse,
  RunnerOperationEvent,
  RunnerOperationInput,
  RunnerOperationName,
  RunnerOperationResult,
} from "@openducktor/contracts/runner-link";
import type { Effect } from "effect";
import type { JSONType } from "zod";
import type { HostOperationError } from "../effect/host-errors";

type RunnerOperationOptions<Name extends RunnerOperationName> = {
  /** Gets each event of the operation, such as a progress step, before the result. */
  onEvent?: ((event: RunnerOperationEvent<Name>) => void) | undefined;
};

/**
 * The server calls the operations of a runner through this port. It never reaches the services of
 * the runner in another way.
 */
export type RunnerPort = {
  invoke<Name extends RunnerOperationName>(
    name: Name,
    input: RunnerOperationInput<Name>,
    options?: RunnerOperationOptions<Name>,
  ): Effect.Effect<RunnerOperationResult<Name>, Error>;
  /**
   * Reads an error response that an operation carries in its result or in an event, such as a
   * read whose failure the server raises later, as the typed error of the runner.
   */
  readError(operation: RunnerOperationName, response: OperationFailureResponse): Error;
};

/** What the server uses of its runner link. */
export type RunnerCallsPort = {
  /** The server calls runner operations through this port. */
  readonly runner: RunnerPort;
  /** Sends a client command to the runner and returns its JSON result unchanged. */
  relayCommand(command: string, args: HostCommandInputRecord): Effect.Effect<JSONType, Error>;
  /** Completes when the server applied the session facts of the runner up to `cursor`. */
  awaitJournalApplied(cursor: number): Effect.Effect<void, HostOperationError>;
};

export type RunnerLinkPort = RunnerCallsPort & {
  readonly exchange: import("./runner-stream-port").ExchangeRunnerStream;
  readonly runner: RunnerPort & { readonly runnerId: string };
};
