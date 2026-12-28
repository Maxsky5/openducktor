import type {
  HostChannelError,
  HostCommandInputRecord,
  HostEventEnvelope,
} from "@openducktor/contracts";
import type { RunnerChannelRequest, SessionFact } from "@openducktor/contracts/runner-link";
import type { Effect } from "effect";
import type { JSONType } from "zod";

// The transport of a runner link and the protocol mapping of its operations meet at these types.
// The transport uses Promises, because the frame transports and the channel responder use them.

/** The reply of a command: its result, or why it has none. The result goes out as a JSON body. */
export type HostChannelReply<Result = unknown> = { result: Result } | { error: HostChannelError };

/** Runs the `invoke` requests of the other end of a runner link. */
export type RunnerLinkResponder = {
  stream?: import("./runner-stream-port").RunnerStreamHandler;
  /** `emit` sends the events of the request, or is undefined when the caller reads none. */
  invoke(
    command: string,
    args: HostCommandInputRecord,
    signal: AbortSignal,
    emit: ((event: JSONType) => void) | undefined,
  ): Promise<HostChannelReply>;
  /** True for a command that a cancel can stop at once. */
  isCancellable(command: string): boolean;
};

/** The handlers of the server end of a runner link. */
export type RunnerLinkServerSide = {
  /** Runs the server requests of the runner. */
  responder: RunnerLinkResponder;
  /** A host event of the runner, for the clients of the server. */
  onHostEvent(envelope: HostEventEnvelope): void;
  /** The runner starts or ends a batch of live changes. The batch holds the host events between. */
  onHostEventBatch(boundary: "start" | "end"): void;
  /** Applies one session fact of the runner journal. It handles its own failures. */
  applySessionFact(fact: SessionFact): Effect.Effect<void>;
};

/** Sends requests to the other end of a runner link. */
export type RunnerLinkRequester = {
  /**
   * Sends one request and resolves with its JSON result. `onEvent` gets the events of the request
   * before its result. A request that the other end refused or failed rejects with
   * `HostChannelRequestError`. A closed link and a throw of `onEvent` reject with their cause.
   */
  request(
    request: RunnerChannelRequest,
    options?: {
      onRequestId?: (id: number) => void;
      signal?: AbortSignal;
      onEvent?: ((event: JSONType) => void) | undefined;
    },
  ): Promise<JSONType>;
};
