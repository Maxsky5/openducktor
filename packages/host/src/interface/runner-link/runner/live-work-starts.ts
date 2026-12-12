import type {
  LiveOperationEvent,
  LiveOperationEventType,
} from "@openducktor/contracts/runner-link";
import { Effect } from "effect";
import { CurrentPreparationRuntime } from "../../../application/agent-sessions/session-startup-progress";
import { HostValidationError } from "../../../effect/host-errors";

/** The work start checks of the server for the live controls that run now. */
export type RunnerWorkStartGuards = {
  /**
   * Opens the check of one control. Call it when the request arrives, before a later revoke can
   * arrive. `assertCurrent` fails after the server revokes the check.
   */
  open(guardId: string | null): { assertCurrent: (() => void) | undefined; close(): void };
  revoke(guards: ReadonlyArray<{ guardId: string; message: string }>): void;
};

/** The revoke message of an open check, or null while the check is current. */
type GuardState = { revoked: string | null };

export const createRunnerWorkStartGuards = (): RunnerWorkStartGuards => {
  const open = new Map<string, GuardState>();
  return {
    open: (guardId) => {
      if (guardId === null) return { assertCurrent: undefined, close: () => {} };
      const state: GuardState = { revoked: null };
      open.set(guardId, state);
      return {
        assertCurrent: () => {
          if (state.revoked !== null)
            throw new HostValidationError({ field: "operation", message: state.revoked });
        },
        close: () => {
          open.delete(guardId);
        },
      };
    },
    revoke: (guards) => {
      for (const { guardId, message } of guards) {
        const state = open.get(guardId);
        if (state) state.revoked = message;
      }
    },
  };
};

/** The callbacks of a live control that report operation events to the server. */
export type RunnerLiveCallbacks = {
  onWorkIssued: (() => void) | undefined;
  onWorkAccepted: (() => void) | undefined;
  onSent: (() => void) | undefined;
};

/**
 * Runs one live operation with the callbacks that the server asked for. Each callback sends an
 * operation event, and the events reach the server before the result.
 */
export const runLiveCall = <A, E>(
  emit: ((event: LiveOperationEvent) => void) | undefined,
  request: { events: ReadonlyArray<LiveOperationEventType> },
  run: (callbacks: RunnerLiveCallbacks) => Effect.Effect<A, E>,
): Effect.Effect<A, E> =>
  Effect.suspend(() => {
    const callback = (type: Exclude<LiveOperationEventType, "startup">) =>
      emit && request.events.includes(type) ? () => emit({ type }) : undefined;
    const work = run({
      onWorkIssued: callback("work_issued"),
      onWorkAccepted: callback("work_accepted"),
      onSent: callback("message_sent"),
    });
    return emit && request.events.includes("startup")
      ? work.pipe(
          // The runner sends the runtime that a startup waits for to the server.
          Effect.provideService(CurrentPreparationRuntime, {
            expectPreparationRuntime: (runtimeId) =>
              emit({ type: "startup", preparationRuntimeId: runtimeId }),
          }),
        )
      : work;
  });
