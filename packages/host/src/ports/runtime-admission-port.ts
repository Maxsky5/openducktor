import type { RuntimeProfileId } from "@openducktor/contracts";
import type { Effect } from "effect";
import type { HostResourceError } from "../effect/host-errors";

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
  ) => Effect.Effect<A, E | HostResourceError<RuntimeUnavailableDetails>, R>;
};
