import type {
  HostRuntimeStatus,
  RuntimeInstanceSummary,
  RuntimeKind,
  RuntimeProfileEntry,
  RuntimeProfileId,
  RuntimeProfileSettings,
} from "@openducktor/contracts";
import type { Duration, Effect } from "effect";
import type {
  RuntimeLifecycleBusyError,
  RuntimeShutdownError,
  RuntimeUnavailableError,
} from "../errors";
import type {
  RuntimeDrivers,
  RuntimeSessionProbe,
  RuntimeSessionTarget,
} from "../ports/runtime-driver";
import type { RuntimeStatusChange } from "../ports/runtime-orchestration-ports";
import type { RuntimeAdmissionGate } from "./runtime-admission-gate";
import type { RuntimeLifecycleOutcome, RuntimeLifecycleRequest } from "./runtime-slot-lifecycle";

/** Exclusive lifecycle ownership of one or more profiles. Admission stays closed until release. */
export type RuntimeLifecycleReservation = {
  readonly profileIds: ReadonlyArray<RuntimeProfileId>;
  apply(
    profileId: RuntimeProfileId,
    request: RuntimeLifecycleRequest,
  ): Effect.Effect<RuntimeLifecycleOutcome>;
  /** Reopens admission for ready profiles and ends the reservation. */
  release(): Effect.Effect<void>;
};

export type RuntimeRegistry<E> = {
  status(profileId: RuntimeProfileId): Effect.Effect<HostRuntimeStatus | null>;
  statuses(): Effect.Effect<HostRuntimeStatus[]>;
  profileEntries(): Effect.Effect<RuntimeProfileEntry[]>;
  /** Returns the disabled settings of a removed profile whose process cleanup failed. */
  pendingRemovalProfile(profileId: RuntimeProfileId): Effect.Effect<RuntimeProfileSettings | null>;
  /** Records saved settings without a lifecycle effect (and creates/removes disabled slots). */
  configure(profile: RuntimeProfileSettings, options?: { removed?: boolean }): Effect.Effect<void>;
  recordConfigurationFailure(kind: RuntimeKind, message: string): Effect.Effect<void>;
  /** Reserves lifecycle ownership, closes admission, and waits for admitted controls to finish. */
  reserve(
    profileIds: ReadonlyArray<RuntimeProfileId>,
  ): Effect.Effect<RuntimeLifecycleReservation, RuntimeLifecycleBusyError>;
  /** Waits until the lifecycle action that owns the profile ends, such as its start. */
  awaitLifecycle(profileId: RuntimeProfileId): Effect.Effect<void>;
  /** Returns the ready runtime of the profile, or why it is unavailable. It does not admit work. */
  requireReady(
    profileId: RuntimeProfileId,
  ): Effect.Effect<RuntimeInstanceSummary, RuntimeUnavailableError>;
  stopAll(): Effect.Effect<RuntimeInstanceSummary[], RuntimeShutdownError>;
  /** Stopping a session is a control, so a lifecycle action waits for it. */
  stopSession(target: RuntimeSessionTarget): Effect.Effect<void, E | RuntimeUnavailableError>;
  /**
   * Reports whether a native session is live. Only a ready runtime can answer. A runtime that is
   * not ready but still holds its process may run the session, so the probe fails with the reason.
   */
  probeSession(
    target: RuntimeSessionTarget,
  ): Effect.Effect<RuntimeSessionProbe, E | RuntimeUnavailableError>;
};

export type CreateRuntimeRegistryInput<E> = {
  admission: RuntimeAdmissionGate;
  drivers: RuntimeDrivers<E>;
  onStatusChanged: (change: RuntimeStatusChange) => void;
  now: () => Date;
  /** How long a lifecycle action or shutdown waits for admitted controls before it cancels them. */
  controlGrace: Duration.Input;
};
