import {
  RUNNER_STREAMS,
  RUNNER_STREAM_COMMAND,
  RUNNER_STREAM_LIMIT,
  type RunnerStreamRequest,
  type RunnerWelcome,
} from "@openducktor/contracts/runner-link";
import { Effect, Semaphore } from "effect";
import { runnerFailure } from "../../../application/runners/runner-failure";
import { runnerOperationError, errorMessage } from "../../../effect/host-errors";
import type { RunnerLinkRequester } from "../../../ports/runner-link-channel-port";
import type { ExchangeRunnerStream, RunnerStream } from "../../../ports/runner-stream-port";
import { requestOverLink } from "../runner-link-operations";

type PendingStream = {
  opened: Promise<RunnerStream>;
  ended(): boolean;
  reset(reason: string): void;
};
export const createStreamExchange = ({
  runnerId,
  welcome,
  requester,
  expectStream,
}: {
  runnerId: string;
  welcome: RunnerWelcome;
  requester: RunnerLinkRequester;
  expectStream(id: number, request: RunnerStreamRequest): PendingStream;
}): ExchangeRunnerStream => {
  // A closed link fails the running transfers. Each one then lets a waiting transfer fail too.
  const transfers = Semaphore.makeUnsafe(RUNNER_STREAM_LIMIT);
  return (resource, transfer) => {
    const exchange = Effect.suspend(() => {
      if (!welcome.optionalCapabilities.includes(RUNNER_STREAMS))
        return Effect.fail(runnerFailure(runnerId, "function_unavailable"));
      const request = { runnerId, streamId: crypto.randomUUID(), resource };
      let pending: PendingStream | undefined;
      const accepted = Promise.withResolvers<RunnerStream>();
      const result = requestOverLink(
        requester,
        { method: "invoke", command: RUNNER_STREAM_COMMAND, args: request },
        undefined,
        (id) => {
          pending = expectStream(id, request);
          pending.opened.then(accepted.resolve, accepted.reject);
        },
      ).pipe(
        // Frames arrive in order. A successful response must follow the peer's end frame.
        Effect.tap(() =>
          pending?.ended()
            ? Effect.void
            : Effect.fail(
                runnerOperationError(RUNNER_STREAM_COMMAND, {
                  message:
                    "The runner returned an incomplete transfer. Check the runner version and connection.",
                }),
              ),
        ),
      );
      const value = Effect.tryPromise({
        try: async (signal) => {
          const stream = await accepted.promise;
          signal.throwIfAborted();
          const response = await transfer(stream, signal);
          stream.end();
          return response;
        },
        catch: (cause) =>
          runnerOperationError(RUNNER_STREAM_COMMAND, { message: errorMessage(cause) }),
      });
      return Effect.all({ value, result }, { concurrency: 2 }).pipe(
        Effect.ensuring(Effect.sync(() => pending?.reset("The runner stream request ended."))),
      );
    });
    return resource.purpose === "terminal" ||
      resource.purpose === "browser_view" ||
      resource.purpose === "port"
      ? exchange
      : transfers.withPermit(exchange);
  };
};
