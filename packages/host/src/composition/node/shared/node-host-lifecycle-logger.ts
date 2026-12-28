import { Effect } from "effect";
import type { HostOperationErrorAggregate } from "../../../effect/host-errors";
import type { AgentSessionLiveFaultLogger } from "../../../application/agent-sessions/agent-session-live-state-service";
import { type HostLifecycleLogger, writeHostLifecycleLog } from "../../host-lifecycle";

export const defaultLifecycleLogger: HostLifecycleLogger = {
  error: (message) => Effect.sync(() => console.error(message)),
  info: (message) => Effect.sync(() => console.info(message)),
};

export type FailureLog = (message: string) => Effect.Effect<void>;

/**
 * Logs a failure that must not stop the host, such as a failed step after a saved change. The
 * desktop app quits on a background failure, so only a failed log write is one.
 */
export const createFailureLog =
  (
    lifecycleLogger: HostLifecycleLogger,
    onBackgroundFailure: (failure: HostOperationErrorAggregate) => Effect.Effect<void>,
  ): FailureLog =>
  (message) =>
    writeHostLifecycleLog(lifecycleLogger, "error", message).pipe(
      Effect.catch(onBackgroundFailure),
    );

export const createLiveSessionFaultLogger =
  (lifecycleLogger: HostLifecycleLogger): AgentSessionLiveFaultLogger =>
  (message) =>
    writeHostLifecycleLog(lifecycleLogger, "error", message);
