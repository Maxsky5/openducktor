import {
  defaultRuntimeProfileFromSetting,
  defaultRuntimeProfileId,
  type HostRuntimeFailure,
  type HostRuntimeLifecycleTrigger,
  type HostRuntimeStatus,
  knownRuntimeKindValues,
  type RuntimeInstanceSummary,
  type RuntimeKind,
  type RuntimeProfileEntry,
  type RuntimeProfileId,
  type RuntimeProfileSettings,
} from "@openducktor/contracts";
import { Deferred, type Duration, Effect, Fiber, Option } from "effect";
import {
  RuntimeLifecycleBusyError,
  RuntimeShutdownError,
  RuntimeUnavailableError,
} from "../errors";
import { formatRuntimeProfileLabel } from "../domain/runtime-profile-label";
import {
  createRuntimeSlot,
  type Slot,
  type SlotStatus,
  toProfileEntry,
  toStatus,
} from "../domain/runtime-slot";
import { describeUnavailableRuntime } from "../domain/runtime-unavailable-reason";
import type {
  RuntimeDrivers,
  RuntimeSessionProbe,
  RuntimeSessionTarget,
} from "../ports/runtime-driver";
import type { RuntimeStatusChange } from "../ports/runtime-orchestration-ports";
import type { RuntimeAdmissionGate, RuntimeUnavailability } from "./runtime-admission-gate";
import {
  createRuntimeSlotLifecycle,
  type RuntimeLifecycleOutcome,
  type RuntimeLifecycleRequest,
} from "./runtime-slot-lifecycle";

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
  /** Records saved settings without a lifecycle effect (and creates/removes disabled slots). */
  configure(profile: RuntimeProfileSettings, options?: { removed?: boolean }): Effect.Effect<void>;
  recordConfigurationFailure(kind: RuntimeKind, message: string): Effect.Effect<void>;
  /** Reserves lifecycle ownership, closes admission, and waits for admitted controls to finish. */
  reserve(
    profileIds: ReadonlyArray<RuntimeProfileId>,
  ): Effect.Effect<RuntimeLifecycleReservation, RuntimeLifecycleBusyError>;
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

const DISABLED_SETTING = { enabled: false, executablePath: "" } as const;

/** Owns one slot for each active runtime profile: its resource, generation, state, and last failure. */
export const createRuntimeRegistry = <E>({
  admission,
  drivers,
  onStatusChanged,
  now,
  controlGrace,
}: CreateRuntimeRegistryInput<E>): RuntimeRegistry<E> => {
  const timestamp = () => now().toISOString();
  const slots = new Map<RuntimeProfileId, Slot>(
    knownRuntimeKindValues.map((kind) => [
      defaultRuntimeProfileId(kind),
      createRuntimeSlot(
        defaultRuntimeProfileFromSetting(kind, DISABLED_SETTING, drivers[kind].descriptor.label),
        timestamp(),
      ),
    ]),
  );
  const reservedProfileIds = new Set<RuntimeProfileId>();
  const removedProfiles = new Map<RuntimeProfileId, { name: string; runtimeKind: RuntimeKind }>();
  let shuttingDown = false;

  const harnessLabel = (kind: RuntimeKind) => drivers[kind].descriptor.label;
  const profileLabel = (slot: Pick<Slot, "kind" | "name">) =>
    formatRuntimeProfileLabel(harnessLabel(slot.kind), slot.name);
  const unavailable = (slot: Slot) =>
    describeUnavailableRuntime(profileLabel(slot), slot.state, slot.failure, shuttingDown);
  /** A ready runtime accepts work unless a lifecycle action or shutdown owns it. */
  const accepting = (slot: Slot) =>
    slot.state === "ready" && !reservedProfileIds.has(slot.profileId) && !shuttingDown;
  const syncAdmission = (slot: Slot) => {
    if (accepting(slot)) {
      admission.open(slot.profileId, slot.kind);
      return;
    }
    admission.close(slot.profileId, {
      runtimeKind: slot.kind,
      profileName: slot.profile.name,
      state: slot.state,
      ...unavailable(slot),
    });
  };
  const ensureSlot = (profile: RuntimeProfileSettings): Slot => {
    const existing = slots.get(profile.id);
    if (existing) return existing;
    removedProfiles.delete(profile.id);
    const created = createRuntimeSlot(profile, timestamp());
    slots.set(profile.id, created);
    syncAdmission(created);
    return created;
  };
  const update = (slot: Slot, changes: Partial<SlotStatus>) => {
    const previousState = slot.revision === 0 ? undefined : slot.state;
    Object.assign(slot, changes, { updatedAt: timestamp(), revision: slot.revision + 1 });
    syncAdmission(slot);
    onStatusChanged({
      runtimeProfileId: slot.profileId,
      runtimeKind: slot.kind,
      profileName: slot.name,
      removed: false,
      revision: slot.revision,
      status: toStatus(slot),
      previousState,
    });
  };
  const removeSlot = (slot: Slot) => {
    const previousState = slot.revision === 0 ? undefined : slot.state;
    const nextRevision = slot.revision + 1;
    removedProfiles.set(slot.profileId, { name: slot.name, runtimeKind: slot.kind });
    slots.delete(slot.profileId);
    admission.remove(slot.profileId);
    onStatusChanged({
      runtimeProfileId: slot.profileId,
      runtimeKind: slot.kind,
      profileName: slot.name,
      removed: true,
      revision: nextRevision,
      status: null,
      previousState,
    });
  };
  const newFailure = (
    trigger: HostRuntimeLifecycleTrigger,
    phase: HostRuntimeFailure["phase"],
    message: string,
    nextAction: string,
  ): HostRuntimeFailure => ({ trigger, phase, message, nextAction, occurredAt: timestamp() });

  const { applyRequest, stopHandle } = createRuntimeSlotLifecycle({
    drivers,
    label: profileLabel,
    update,
    newFailure,
    isShuttingDown: () => shuttingDown,
  });

  /**
   * Waits for the controls that the profile admitted before admission closed. A control that outlasts
   * the grace period is cancelled with `reason`, so one stuck control cannot block a restart,
   * a settings change, or quit.
   */
  const drainOrCancel = (slot: Slot, reason: string) =>
    // A reservation can run in an uninterruptible acquire step. The wait must stay interruptible,
    // or the grace period cannot end it.
    Effect.interruptible(admission.drain(slot.profileId)).pipe(
      Effect.timeoutOption(controlGrace),
      Effect.flatMap((drained) =>
        Option.isSome(drained) ? Effect.void : admission.cancel(slot.profileId, reason),
      ),
    );

  const releaseProfiles = (profileIds: ReadonlyArray<RuntimeProfileId>) =>
    Effect.sync(() => {
      for (const profileId of profileIds) {
        if (!reservedProfileIds.delete(profileId)) continue;
        const slot = slots.get(profileId);
        if (slot) syncAdmission(slot);
      }
    });

  const readyRuntime = (slot: Slot): RuntimeInstanceSummary | null =>
    accepting(slot) && slot.handle ? slot.handle.runtime : null;

  const describeMissingProfile = (
    profileId: RuntimeProfileId,
    fallbackKind?: RuntimeKind,
  ): RuntimeUnavailability => {
    const removed = removedProfiles.get(profileId);
    const runtimeKind =
      removed?.runtimeKind ??
      fallbackKind ??
      knownRuntimeKindValues.find((candidate) => candidate === profileId) ??
      null;
    const nextAction = "Select another runtime profile in Settings > Agent runtimes.";
    const message = removed
      ? `Runtime profile "${removed.name}" (${harnessLabel(removed.runtimeKind)}) was removed.`
      : `Runtime profile "${profileId}" is unavailable or has been removed.`;
    return {
      runtimeKind,
      profileName: removed?.name,
      state: "removed",
      message,
      nextAction,
    };
  };

  const missingProfileError = (profileId: RuntimeProfileId) => {
    const missing = describeMissingProfile(profileId);
    return new RuntimeUnavailableError({
      operation: "require_ready",
      runtimeKind: missing.runtimeKind ?? null,
      runtimeProfileId: profileId,
      profileName: missing.profileName,
      state: missing.state,
      message: `${missing.message} ${missing.nextAction}`,
      nextAction: missing.nextAction,
    });
  };

  const registry: RuntimeRegistry<E> = {
    status: (profileId) =>
      Effect.sync(() => {
        const slot = slots.get(profileId);
        return slot ? toStatus(slot) : null;
      }),
    statuses: () =>
      Effect.sync(() =>
        knownRuntimeKindValues
          .map((kind) => slots.get(defaultRuntimeProfileId(kind)))
          .filter((slot): slot is Slot => slot !== undefined)
          .map(toStatus),
      ),
    profileEntries: () => Effect.sync(() => [...slots.values()].map(toProfileEntry)),
    configure: (profile, options) =>
      Effect.sync(() => {
        if (options?.removed) {
          const existing = slots.get(profile.id);
          if (existing) {
            removeSlot(existing);
          } else {
            removedProfiles.set(profile.id, {
              name: profile.name,
              runtimeKind: profile.runtimeKind,
            });
          }
          return;
        }
        removedProfiles.delete(profile.id);
        const slot = ensureSlot(profile);
        update(slot, {
          name: profile.name,
          profile,
          enabled: profile.enabled,
          configuredExecutablePath: profile.executablePath,
        });
      }),
    recordConfigurationFailure: (kind, message) =>
      Effect.sync(() => {
        const slot = ensureSlot(
          defaultRuntimeProfileFromSetting(kind, DISABLED_SETTING, harnessLabel(kind)),
        );
        update(slot, {
          state: "error",
          trigger: "host_startup",
          failure: newFailure(
            "host_startup",
            "configuration",
            `Cannot read the ${profileLabel(slot)} runtime settings: ${message}`,
            "Fix the OpenDucktor settings file, then restart OpenDucktor.",
          ),
        });
      }),
    reserve: (profileIds) =>
      Effect.gen(function* () {
        const uniqueIds = [...new Set(profileIds)];
        const existingSlots = yield* Effect.suspend(() => {
          if (shuttingDown) {
            return new RuntimeLifecycleBusyError({
              runtimeKind: null,
              runtimeProfileId: null,
              message: "OpenDucktor is shutting down. Runtime actions are unavailable.",
            });
          }
          const busyId = uniqueIds.find((id) => reservedProfileIds.has(id));
          if (busyId) {
            const busySlot = slots.get(busyId);
            return new RuntimeLifecycleBusyError({
              runtimeKind: busySlot?.kind ?? null,
              runtimeProfileId: busyId,
              message: `A lifecycle action is already running for the ${busySlot ? profileLabel(busySlot) : busyId} runtime. Wait for it to finish.`,
            });
          }
          const existing: Slot[] = [];
          for (const id of uniqueIds) {
            reservedProfileIds.add(id);
            const slot = slots.get(id);
            if (slot) {
              syncAdmission(slot);
              existing.push(slot);
            }
          }
          return Effect.succeed(existing);
        });
        // An interrupted drain must not leave the profiles reserved.
        yield* Effect.forEach(
          existingSlots,
          (slot) =>
            drainOrCancel(
              slot,
              `OpenDucktor stopped this action to apply a lifecycle action on the ${profileLabel(slot)} runtime. Try again when the runtime is ready.`,
            ),
          { concurrency: "unbounded", discard: true },
        ).pipe(Effect.onError(() => releaseProfiles(uniqueIds)));

        const reservation: RuntimeLifecycleReservation = {
          profileIds: uniqueIds,
          apply: (profileId, request) =>
            Effect.suspend(() => {
              if (!uniqueIds.includes(profileId) || !reservedProfileIds.has(profileId)) {
                return Effect.die(
                  new Error(
                    `The ${profileId} runtime profile is not part of this lifecycle reservation.`,
                  ),
                );
              }
              const slot = ensureSlot(request.profile);
              // Shutdown waits for this action before it stops the remaining resources.
              const applying = Deferred.makeUnsafe<void>();
              slot.applying = applying;
              return applyRequest(slot, request).pipe(
                Effect.tap((outcome) =>
                  Effect.sync(() => {
                    if (request.removed && outcome.type === "completed") {
                      removeSlot(slot);
                    }
                  }),
                ),
                Effect.withSpan("runtime.lifecycle.apply", {
                  attributes: {
                    runtimeKind: slot.kind,
                    runtimeProfileId: profileId,
                    trigger: request.trigger,
                  },
                }),
                Effect.ensuring(
                  Effect.suspend(() => {
                    if (slot.applying === applying) slot.applying = null;
                    return Deferred.succeed(applying, undefined);
                  }),
                ),
              );
            }),
          release: () => releaseProfiles(uniqueIds),
        };
        return reservation;
      }),
    requireReady: (profileId) =>
      Effect.suspend(() => {
        const slot = slots.get(profileId);
        if (!slot) {
          return Effect.fail(missingProfileError(profileId));
        }
        const runtime = readyRuntime(slot);
        if (runtime) return Effect.succeed(runtime);
        const { message, nextAction } = unavailable(slot);
        return Effect.fail(
          new RuntimeUnavailableError({
            operation: "require_ready",
            runtimeKind: slot.kind,
            runtimeProfileId: slot.profileId,
            profileName: slot.profile.name,
            state: slot.state,
            message: `${message} ${nextAction}`,
            nextAction,
          }),
        );
      }),
    stopAll: Effect.fn("runtime.shutdown")(function* () {
      shuttingDown = true;
      const owned = [...slots.values()];
      for (const slot of owned) syncAdmission(slot);
      yield* Fiber.interruptAll(
        owned.flatMap((slot) => (slot.startFiber ? [slot.startFiber] : [])),
      );
      // A running lifecycle action cannot start anything now. Wait until it owns no resource.
      yield* Effect.forEach(
        owned.flatMap((slot) => (slot.applying ? [slot.applying] : [])),
        Deferred.await,
        { concurrency: "unbounded", discard: true },
      );
      // Admission is closed. Let admitted controls finish before their runtime stops.
      yield* Effect.forEach(
        owned,
        (slot) =>
          drainOrCancel(
            slot,
            `OpenDucktor stopped the ${profileLabel(slot)} runtime before this action finished. Retry it after OpenDucktor starts again.`,
          ),
        { concurrency: "unbounded", discard: true },
      );
      const stopped: RuntimeInstanceSummary[] = [];
      const failures: string[] = [];
      for (const slot of owned) {
        const runtime = slot.handle?.runtime ?? null;
        if (!slot.handle && !slot.orphanCleanup) continue;
        const result = yield* stopHandle(
          slot,
          {
            trigger: "shutdown",
            profile: slot.profile,
          },
          "stopping",
        );
        if (result) {
          update(slot, { state: "disabled", failure: null });
          if (runtime) stopped.push(runtime);
        } else {
          failures.push(
            `Failed stopping the ${profileLabel(slot)} runtime ${runtime?.runtimeId ?? "(partly started)"}: ${slot.failure?.message ?? "unknown error"}`,
          );
        }
      }
      if (failures.length > 0) {
        return yield* new RuntimeShutdownError({ message: failures.join("\n"), failures });
      }
      return stopped;
    }),
    stopSession: (target) =>
      Effect.suspend(() => {
        // A removed profile has no slot and therefore no live process to stop.
        if (!slots.has(target.runtimeProfileId)) return Effect.void;
        return admission.admit(
          target.runtimeProfileId,
          registry
            .requireReady(target.runtimeProfileId)
            .pipe(
              Effect.flatMap((runtime) => drivers[target.runtimeKind].stopSession(target, runtime)),
            ),
          target.runtimeKind,
        );
      }),
    probeSession: (target) =>
      Effect.suspend((): Effect.Effect<RuntimeSessionProbe, E | RuntimeUnavailableError> => {
        const slot = slots.get(target.runtimeProfileId);
        // A removed profile has no slot, so no session of it can be live.
        if (!slot) return Effect.succeed({ supported: true, hasLiveSession: false });
        // A probe reads; it is not a control. A ready runtime answers, also during a reservation.
        if (slot.state === "ready" && slot.handle) {
          return drivers[target.runtimeKind].probeSession(target, slot.handle.runtime);
        }
        // Without a process, no session of this profile can run.
        if (slot.handle === null) return Effect.succeed({ supported: true, hasLiveSession: false });
        const { message, nextAction } = unavailable(slot);
        return Effect.fail(
          new RuntimeUnavailableError({
            operation: "probe_session",
            runtimeKind: target.runtimeKind,
            runtimeProfileId: target.runtimeProfileId,
            profileName: slot.profile.name,
            state: slot.state,
            message: `${message} ${nextAction}`,
            nextAction,
          }),
        );
      }),
  };
  admission.setUnknownDescriber(describeMissingProfile);
  for (const slot of slots.values()) syncAdmission(slot);
  return registry;
};
