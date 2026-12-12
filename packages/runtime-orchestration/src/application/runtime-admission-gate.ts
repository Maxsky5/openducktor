import type { RuntimeKind, RuntimeProfileId } from "@openducktor/contracts";
import { Deferred, Effect, Exit, Fiber } from "effect";
import { RuntimeUnavailableError } from "../errors";

type Control = Fiber.Fiber<unknown, unknown>;

/** Why a closed or unknown profile admits nothing, and what the caller can do next. */
export type RuntimeUnavailability = {
  runtimeKind?: RuntimeKind | null;
  profileName?: string | undefined;
  state: string;
  message: string;
  nextAction: string;
};

type UnknownRuntimeDescriber = (
  runtimeProfileId: RuntimeProfileId,
  runtimeKind?: RuntimeKind,
) => RuntimeUnavailability;

export type CreateRuntimeAdmissionGateOptions = {
  describeUnknown?: UnknownRuntimeDescriber;
};

type AdmissionEntry = {
  runtimeProfileId: RuntimeProfileId;
  runtimeKind: RuntimeKind | null;
  open: boolean;
  unavailable: RuntimeUnavailability;
  /** Each admitted control runs in its own fiber, so the gate can cancel it alone. */
  controls: Set<Control>;
  /** Controls that the gate cancelled, with the error that their callers receive. */
  cancelled: WeakMap<Control, RuntimeUnavailableError>;
  /** Set while a drain waits. The last control to leave resolves it. */
  drained: Deferred.Deferred<void> | null;
};

/**
 * Admits runtime-dependent controls only while the profile is open. A lifecycle action closes the
 * profile, drains the admitted controls, and can cancel the ones that outlast its grace period.
 */
export type RuntimeAdmissionGate = {
  admit<A, E, R>(
    runtimeProfileId: RuntimeProfileId,
    effect: Effect.Effect<A, E, R>,
    runtimeKind?: RuntimeKind,
  ): Effect.Effect<A, E | RuntimeUnavailableError, R>;
  /**
   * Admits a control like `admit`. `control` gets `cancelled`, which fails with the error of a
   * cancel after the gate cancelled the control, and else succeeds. A control that a holder in
   * another process owns reads it when the cancel interrupts it, so it can report the error to the
   * holder before it ends.
   */
  admitWithCancel<A, E, R>(
    runtimeProfileId: RuntimeProfileId,
    control: (cancelled: Effect.Effect<void, RuntimeUnavailableError>) => Effect.Effect<A, E, R>,
    runtimeKind?: RuntimeKind,
  ): Effect.Effect<A, E | RuntimeUnavailableError, R>;
  open(runtimeProfileId: RuntimeProfileId, runtimeKind?: RuntimeKind): void;
  close(runtimeProfileId: RuntimeProfileId, unavailable: RuntimeUnavailability): void;
  remove(runtimeProfileId: RuntimeProfileId): void;
  /** Sets the read-only fallback used when `admit` is called for a profile without an entry. */
  setUnknownDescriber(describe: UnknownRuntimeDescriber | undefined): void;
  /** Waits until every control admitted before the last close has finished. */
  drain(runtimeProfileId: RuntimeProfileId): Effect.Effect<void>;
  /** Interrupts every admitted control and waits for it. Each caller fails with `reason`. */
  cancel(runtimeProfileId: RuntimeProfileId, reason: string): Effect.Effect<void>;
};

const notStarted = (runtimeProfileId: RuntimeProfileId): RuntimeUnavailability => ({
  state: "starting",
  message: `The ${runtimeProfileId} runtime profile is not ready yet.`,
  nextAction: "Wait for the runtime to start, or check Diagnostics.",
});

export const createRuntimeAdmissionGate = (
  options?: CreateRuntimeAdmissionGateOptions,
): RuntimeAdmissionGate => {
  const entries = new Map<RuntimeProfileId, AdmissionEntry>();
  let describeUnknown: UnknownRuntimeDescriber | undefined = options?.describeUnknown;
  const entryFor = (
    runtimeProfileId: RuntimeProfileId,
    runtimeKind?: RuntimeKind,
  ): AdmissionEntry => {
    const existing = entries.get(runtimeProfileId);
    if (existing) {
      if (runtimeKind) existing.runtimeKind = runtimeKind;
      return existing;
    }
    const created: AdmissionEntry = {
      runtimeProfileId,
      runtimeKind: runtimeKind ?? null,
      open: false,
      unavailable: notStarted(runtimeProfileId),
      controls: new Set(),
      cancelled: new WeakMap(),
      drained: null,
    };
    entries.set(runtimeProfileId, created);
    return created;
  };
  const leave = (entry: AdmissionEntry, control: Control) =>
    Effect.suspend(() => {
      entry.controls.delete(control);
      if (entry.controls.size > 0 || !entry.drained) return Effect.void;
      const drained = entry.drained;
      entry.drained = null;
      return Deferred.succeed(drained, undefined);
    });
  /** Without `reason`, the message explains the closed gate and the next action. */
  const buildUnavailableError = (
    runtimeProfileId: RuntimeProfileId,
    runtimeKind: RuntimeKind | null,
    unavailable: RuntimeUnavailability,
    reason?: string,
  ) =>
    new RuntimeUnavailableError({
      operation: "admit",
      runtimeKind,
      runtimeProfileId,
      profileName: unavailable.profileName,
      state: unavailable.state,
      message: reason ?? `${unavailable.message} ${unavailable.nextAction}`,
      nextAction: unavailable.nextAction,
    });
  const unavailableError = (entry: AdmissionEntry, reason?: string) =>
    buildUnavailableError(entry.runtimeProfileId, entry.runtimeKind, entry.unavailable, reason);
  const unknownUnavailableError = (
    runtimeProfileId: RuntimeProfileId,
    runtimeKind?: RuntimeKind,
  ) => {
    const unavailable =
      describeUnknown?.(runtimeProfileId, runtimeKind) ?? notStarted(runtimeProfileId);
    return buildUnavailableError(
      runtimeProfileId,
      unavailable.runtimeKind ?? runtimeKind ?? null,
      unavailable,
    );
  };

  const admitWithCancel = <A, E, R>(
    runtimeProfileId: RuntimeProfileId,
    control: (cancelled: Effect.Effect<void, RuntimeUnavailableError>) => Effect.Effect<A, E, R>,
    runtimeKind?: RuntimeKind,
  ) =>
    Effect.uninterruptibleMask((restore): Effect.Effect<A, E | RuntimeUnavailableError, R> =>
      Effect.gen(function* () {
        const context = yield* Effect.context<R>();
        // Check the gate and register the control in one synchronous step. A fiber can yield
        // between operations, and a lifecycle action must never drain without this control.
        const admission = yield* Effect.sync(() => {
          const entry = entries.get(runtimeProfileId);
          if (!entry) return { status: "missing" as const };
          if (runtimeKind) entry.runtimeKind = runtimeKind;
          if (!entry.open) return { status: "closed" as const, entry };
          // The fork can run the control before it returns the fiber, so `cancelled` reads the
          // fiber when the control runs it.
          let registered: Control | undefined;
          const cancelled = Effect.suspend(() => {
            const error = registered && entry.cancelled.get(registered);
            return error === undefined ? Effect.void : Effect.fail(error);
          });
          // The control keeps the caller's services, references, and interruptibility: `restore`
          // makes the fiber interruptible only when the caller was.
          const started = Effect.runForkWith(context)(restore(control(cancelled)), {
            uninterruptible: true,
          });
          registered = started;
          entry.controls.add(started);
          return { status: "admitted" as const, entry, control: started };
        });
        if (admission.status === "missing") {
          return yield* unknownUnavailableError(runtimeProfileId, runtimeKind);
        }
        if (admission.status === "closed") {
          return yield* unavailableError(admission.entry);
        }
        const { entry, control: started } = admission;
        const exit = yield* restore(Fiber.await(started)).pipe(
          // An interrupted caller interrupts its control.
          Effect.onInterrupt(() => Fiber.interrupt(started)),
          Effect.ensuring(leave(entry, started)),
        );
        const cancelError = entry.cancelled.get(started);
        if (Exit.hasInterrupts(exit) && cancelError !== undefined) {
          return yield* cancelError;
        }
        return yield* exit;
      }),
    );

  return {
    admit: (runtimeProfileId, effect, runtimeKind) =>
      admitWithCancel(runtimeProfileId, () => effect, runtimeKind),
    admitWithCancel,
    open(runtimeProfileId, runtimeKind) {
      entryFor(runtimeProfileId, runtimeKind).open = true;
    },
    close(runtimeProfileId, unavailable) {
      const entry = entryFor(runtimeProfileId, unavailable.runtimeKind ?? undefined);
      entry.open = false;
      entry.unavailable = unavailable;
    },
    remove(runtimeProfileId) {
      entries.delete(runtimeProfileId);
    },
    setUnknownDescriber(describe) {
      describeUnknown = describe;
    },
    drain(runtimeProfileId) {
      return Effect.suspend(() => {
        const entry = entries.get(runtimeProfileId);
        if (!entry || entry.controls.size === 0) return Effect.void;
        entry.drained ??= Deferred.makeUnsafe<void>();
        return Deferred.await(entry.drained);
      });
    },
    cancel(runtimeProfileId, reason) {
      return Effect.suspend(() => {
        const entry = entries.get(runtimeProfileId);
        if (!entry) return Effect.void;
        const controls = [...entry.controls];
        const error = unavailableError(entry, reason);
        for (const control of controls) entry.cancelled.set(control, error);
        return Fiber.interruptAll(controls);
      });
    },
  };
};
