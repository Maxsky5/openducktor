import { Effect } from "effect";
import { HOST_ERRORS, HostOperationError, keepOrWrap } from "../../../effect/host-errors";
import type { RunnerLifecyclePort } from "../../../ports/runner-lifecycle-port";
import type { RunnerPort } from "../../../ports/runner-port";

/** Calls a stop phase of the runner. A failed call fails the phase with a host error. */
const stopPhase =
  (
    runner: Pick<RunnerPort, "invoke">,
    operation: "lifecycle.quiesce" | "lifecycle.stop" | "lifecycle.close",
  ) =>
  () =>
    runner.invoke(operation, {}).pipe(
      Effect.map(({ failedSteps, loggingFailure }) => ({
        failedSteps,
        loggingFailure:
          loggingFailure === null
            ? undefined
            : new HostOperationError({
                operation: `host.shutdown.${operation}`,
                message: loggingFailure,
              }),
      })),
      Effect.mapError((failure) => keepOrWrap(HOST_ERRORS)(`host.shutdown.${operation}`, failure)),
    );

/** The start and the stop phases of the runner. Each phase is one `lifecycle.*` operation. */
export const createRemoteRunnerLifecycle = (
  runner: Pick<RunnerPort, "invoke">,
): RunnerLifecyclePort => ({
  start: () =>
    runner
      .invoke("lifecycle.start", {})
      .pipe(Effect.mapError((failure) => keepOrWrap([])("host.start.runner", failure))),
  quiesce: stopPhase(runner, "lifecycle.quiesce"),
  stop: stopPhase(runner, "lifecycle.stop"),
  close: stopPhase(runner, "lifecycle.close"),
});
