import type { RunnerRegistration, RunnerCredential } from "@openducktor/contracts";
import { Data, type Effect } from "effect";
import type { LinkTransportEnd } from "./link-transport-port";

export class RunnerConnectionError extends Data.TaggedError("RunnerConnectionError")<{
  message: string;
  retryable: boolean;
}> {}

export type RunnerEndpoint = { serverUrl: string; allowHttp: boolean };
export type RunnerBinding = RunnerEndpoint & { serverId: string };
export type RunnerConnectorPort = {
  endpoint(url: string, allowHttp: boolean): Effect.Effect<RunnerEndpoint, RunnerConnectionError>;
  discover(endpoint: RunnerEndpoint): Effect.Effect<string, RunnerConnectionError>;
  redeem(
    endpoint: RunnerEndpoint,
    token: string,
    registration: RunnerRegistration,
  ): Effect.Effect<RunnerCredential, RunnerConnectionError>;
  connect(
    binding: RunnerBinding,
    credential: string,
  ): Effect.Effect<LinkTransportEnd, RunnerConnectionError>;
};
