import type { RunnerStreamResource } from "@openducktor/contracts/runner-link";
import type { Effect } from "effect";
import type { JSONType } from "zod";

/** One duplex byte stream. One reader and one writer can make progress independently. */
export type RunnerStream = {
  read(): Promise<Uint8Array | null>;
  write(bytes: Uint8Array): Promise<void>;
  end(): void;
  reset(reason: string): void;
};

export type RunnerStreamHandler = (
  resource: RunnerStreamResource,
  stream: RunnerStream,
  signal: AbortSignal,
) => Promise<import("./runner-link-channel-port").HostChannelReply>;

export type ExchangeRunnerStream = <A>(
  resource: RunnerStreamResource,
  transfer: (stream: RunnerStream, signal: AbortSignal) => Promise<A>,
) => Effect.Effect<{ result: JSONType; value: A }, Error>;

export type ServePortStream = (
  resource: Extract<RunnerStreamResource, { purpose: "port" }>,
  stream: RunnerStream,
  signal: AbortSignal,
) => Promise<void>;
