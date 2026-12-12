import type { RUNTIME_ADMISSION_OPERATIONS } from "@openducktor/contracts/runner-link";
import { Effect } from "effect";
import type { OperationHandlers } from "../runner-link-operations";
import { encodeRunnerLinkError } from "../runner-link-error-codec";
import type { RunnerRuntimeAdmissionPort } from "../../../ports/runtime-admission-port";

/** Ends when the server cancels the call or the link closes. */
const untilAborted = (signal: AbortSignal): Effect.Effect<void> =>
  Effect.callback<void>((resume) => {
    if (signal.aborted) return resume(Effect.void);
    const abort = () => resume(Effect.void);
    signal.addEventListener("abort", abort, { once: true });
    return Effect.sync(() => signal.removeEventListener("abort", abort));
  });

/**
 * Runs the runtime admissions of the server. Each call is one admitted control on the runner, so a
 * runtime lifecycle action drains and cancels it like a control of the runner. A cancelled control
 * sends the error of the cancel and waits until the server stops its work and cancels the call, as
 * `admit` waits for a control of its own caller.
 */
export const createRuntimeAdmissionOperationHandlers = (
  admission: RunnerRuntimeAdmissionPort,
): OperationHandlers<typeof RUNTIME_ADMISSION_OPERATIONS> => ({
  "runtimeAdmission.hold": ({ runtimeProfileId }, signal, emit) =>
    admission.admitWithCancel(runtimeProfileId, (cancelled) =>
      Effect.sync(() => emit?.({ type: "admitted" })).pipe(
        Effect.andThen(untilAborted(signal)),
        Effect.onInterrupt(() =>
          cancelled.pipe(
            Effect.catch((error) =>
              Effect.sync(() =>
                emit?.({ type: "cancelled", failure: encodeRunnerLinkError(error) }),
              ).pipe(Effect.andThen(untilAborted(signal))),
            ),
          ),
        ),
      ),
    ),
});
