import { RUNNER_OPERATIONS, SERVER_REQUESTS } from "@openducktor/contracts/runner-link";
import { Effect } from "effect";
import type { RunnerLinkServerSide } from "../ports/runner-link-channel-port";
import type { OperationHandlers } from "../interface/runner-link/runner-link-operations";

type RunnerOperationHandlers = OperationHandlers<typeof RUNNER_OPERATIONS>;
type ServerRequestHandlers = OperationHandlers<typeof SERVER_REQUESTS>;

const unserved = (name: string) => () =>
  Effect.die(new Error(`This runner link test does not serve ${name}.`));

/** The server requests of a test that gives no server data: each one dies with its name. */
export const unservedServerRequests = (): ServerRequestHandlers => {
  const handlers = Object.fromEntries(
    Object.keys(SERVER_REQUESTS).map((name) => {
      const handler: ServerRequestHandlers[keyof ServerRequestHandlers] = unserved(name);
      return [name, handler];
    }),
  );
  // SAFETY: the entries hold a handler for each server request.
  return handlers as ServerRequestHandlers;
};

/** The runner operations of a test that runs no machine work: each one dies with its name. */
export const unservedRunnerOperations = (): RunnerOperationHandlers => {
  const handlers = Object.fromEntries(
    Object.keys(RUNNER_OPERATIONS).map((name) => {
      const handler: RunnerOperationHandlers[keyof RunnerOperationHandlers] = unserved(name);
      return [name, handler];
    }),
  );
  // SAFETY: the entries hold a handler for each runner operation.
  return handlers as RunnerOperationHandlers;
};

/** A server that admits each process start of the runner and counts none. */
export const admitProcessStarts: Pick<ServerRequestHandlers, "admission.processStartHold"> = {
  "admission.processStartHold": (_input, _signal, emit) =>
    Effect.sync(() => emit?.({ type: "admitted" })).pipe(Effect.andThen(Effect.never)),
};

/** The session facts of a test whose runner journals none, or whose facts the test does not read. */
export const ignoreSessionFacts: RunnerLinkServerSide["applySessionFact"] = () => Effect.void;
