import type { RuntimeProfileId } from "@openducktor/contracts";
import type { Effect } from "effect";
import type { HostResourceErrorAggregate } from "../effect/host-errors";

export type RuntimeUnavailableDetails = {
  readonly runtimeKind: string | null;
  readonly runtimeProfileId?: string;
  readonly state: string;
  readonly nextAction: string;
};

/** Admits runtime-dependent controls only while the shared runtime of that profile is ready. */
export type RuntimeAdmissionPort = {
  readonly admit: <A, E, R>(
    runtimeProfileId: RuntimeProfileId,
    effect: Effect.Effect<A, E, R>,
  ) => Effect.Effect<A, E | HostResourceErrorAggregate, R>;
};

/** The runtime admission of the runner, which also admits the controls that the server holds. */
export type RunnerRuntimeAdmissionPort = RuntimeAdmissionPort & {
  /**
   * Admits a control like `admit`. `control` gets `cancelled`, which fails with the error of a
   * cancel after a runtime lifecycle action cancelled the control, and else succeeds.
   */
  readonly admitWithCancel: <A, E, R>(
    runtimeProfileId: RuntimeProfileId,
    control: (cancelled: Effect.Effect<void, HostResourceErrorAggregate>) => Effect.Effect<A, E, R>,
  ) => Effect.Effect<A, E | HostResourceErrorAggregate, R>;
};
