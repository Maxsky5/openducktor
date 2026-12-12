import type {
  LiveOperationEvent,
  LiveOperationEventType,
} from "@openducktor/contracts/runner-link";
import { Effect } from "effect";
import type { PreparationRuntimeExpectation } from "../../../application/agent-sessions/session-startup-progress";
import {
  errorMessage,
  HOST_ERRORS,
  HostValidationError,
  isHostError,
  type HostError,
} from "../../../effect/host-errors";
import type { RunnerPort } from "../../../ports/runner-port";
import { runnerCaller } from "../link-caller";

/** The server callbacks of one live control. The runner reports them as operation events. */
export type LiveCallCallbacks = {
  onWorkIssued?: (() => void) | undefined;
  onWorkAccepted?: (() => void) | undefined;
  onSent?: (() => void) | undefined;
  /** The startup of the caller, which records the runtime that its session waits for. */
  startup?: PreparationRuntimeExpectation | undefined;
};

/** One call of a live control over the runner link. */
export type LiveCall = {
  /**
   * Checks a work start closure once, then keeps it for the call under the returned ID, so
   * `revokeStale` can revoke it on the runner. It returns null without a closure.
   */
  guard(assertCurrent: (() => void) | undefined): string | null;
  /** The events that the runner reports for the callbacks of the call. */
  events: LiveOperationEventType[];
  /** Gets the events of the call, or undefined when the call has no callbacks. */
  onEvent: ((event: LiveOperationEvent) => void) | undefined;
};

export type WorkStartGuardRelay = {
  /**
   * Runs one live control. When the server interrupts the call, it revokes the work start closures
   * of the call on the runner, because the control keeps running there.
   */
  run<A>(
    callbacks: LiveCallCallbacks,
    call: (link: LiveCall) => Effect.Effect<A, HostError>,
  ): Effect.Effect<A, HostError>;
  /**
   * Checks every work start closure of the running calls, and revokes on the runner the ones that
   * fail now, such as the closures of a stopped session or a canceled launch.
   */
  revokeStale(): Effect.Effect<void, HostError>;
};

const eventTypesOf = (callbacks: LiveCallCallbacks): LiveOperationEventType[] => {
  const types: LiveOperationEventType[] = [];
  if (callbacks.onWorkIssued) types.push("work_issued");
  if (callbacks.onWorkAccepted) types.push("work_accepted");
  if (callbacks.onSent) types.push("message_sent");
  if (callbacks.startup) types.push("startup");
  return types;
};

const deliver = (callbacks: LiveCallCallbacks, event: LiveOperationEvent): void => {
  switch (event.type) {
    case "work_issued":
      return callbacks.onWorkIssued?.();
    case "work_accepted":
      return callbacks.onWorkAccepted?.();
    case "message_sent":
      return callbacks.onSent?.();
    case "startup":
      return callbacks.startup?.expectPreparationRuntime(event.preparationRuntimeId);
  }
};

const workStartFailure = (cause: unknown): HostError =>
  isHostError(cause)
    ? cause
    : new HostValidationError({ field: "operation", message: errorMessage(cause), cause });

/** Why the runner must not start the work of a control whose server call ended. */
const STOPPED_CALL =
  "OpenDucktor stopped this action before it started its work. Start the action again.";

/**
 * Keeps the work start closures of the server for the live controls that run on the runner. A
 * closure cannot cross the link, so the runner gets an ID and fails the check after a revoke.
 */
export const createWorkStartGuardRelay = (runner: RunnerPort): WorkStartGuardRelay => {
  const guards = new Map<string, () => void>();
  const revoke = (revoked: { guardId: string; message: string }[]) =>
    revoked.length === 0
      ? Effect.void
      : runnerCaller(runner, HOST_ERRORS)("live.revokeWorkStarts", { guards: revoked }).pipe(
          Effect.asVoid,
        );
  /** The revoke message of a closure that fails now, or null while it passes. */
  const staleMessage = (assertCurrent: () => void): string | null => {
    try {
      assertCurrent();
      return null;
    } catch (cause) {
      return errorMessage(cause);
    }
  };
  return {
    run: (callbacks, call) =>
      Effect.suspend(() => {
        const registered: string[] = [];
        const events = eventTypesOf(callbacks);
        const link: LiveCall = {
          guard: (assertCurrent) => {
            if (!assertCurrent) return null;
            assertCurrent();
            const guardId = crypto.randomUUID();
            guards.set(guardId, assertCurrent);
            registered.push(guardId);
            return guardId;
          },
          events,
          onEvent: events.length === 0 ? undefined : (event) => deliver(callbacks, event),
        };
        /**
         * The control keeps running on the runner after the server interrupts its call, as a
         * local interrupt would stop its work. So the runner must not start its work.
         */
        const revokeInterrupted = Effect.suspend(() =>
          revoke(
            registered.flatMap((guardId) => {
              const assertCurrent = guards.get(guardId);
              if (!assertCurrent) return [];
              return [{ guardId, message: staleMessage(assertCurrent) ?? STOPPED_CALL }];
            }),
          ),
        );
        return Effect.try({ try: () => call(link), catch: workStartFailure }).pipe(
          Effect.flatten,
          Effect.onInterrupt(() => revokeInterrupted),
          Effect.ensuring(
            Effect.sync(() => {
              for (const guardId of registered) guards.delete(guardId);
            }),
          ),
        );
      }),
    revokeStale: () =>
      Effect.suspend(() => {
        const revoked: { guardId: string; message: string }[] = [];
        for (const [guardId, assertCurrent] of guards) {
          const message = staleMessage(assertCurrent);
          if (message === null) continue;
          guards.delete(guardId);
          revoked.push({ guardId, message });
        }
        return revoke(revoked);
      }),
  };
};
