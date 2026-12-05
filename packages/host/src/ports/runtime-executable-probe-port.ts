import type { RuntimeKind } from "@openducktor/contracts";
import { Data, type Effect } from "effect";
import type { HostOperationErrorAggregate } from "../effect/host-errors";

export type RuntimeExecutableProbeLaunch = {
  readonly env?: NodeJS.ProcessEnv | undefined;
  readonly arguments?: readonly string[] | undefined;
};

export class RuntimeExecutableIncompatibleError extends Data.TaggedError(
  "RuntimeExecutableIncompatibleError",
)<{
  readonly message: string;
  readonly cause?: unknown;
}> {}

export type RuntimeExecutableProbeError =
  | HostOperationErrorAggregate
  | RuntimeExecutableIncompatibleError;

export type RuntimeExecutableProbePort = {
  probeExecutable(
    executablePath: string,
    launch?: RuntimeExecutableProbeLaunch,
  ): Effect.Effect<void, RuntimeExecutableProbeError>;
};

export type RuntimeExecutableProbesByKind = Record<RuntimeKind, RuntimeExecutableProbePort>;
