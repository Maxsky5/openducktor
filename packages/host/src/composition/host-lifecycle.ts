import { Cause, Effect } from "effect";
import type { McpHostBridgeServer } from "../adapters/mcp/mcp-host-bridge-server";
import {
  causeMessages,
  type HostError,
  HostOperationError,
  type HostOperationErrorAggregate,
} from "../effect/host-errors";
import type { RuntimeRegistryPort } from "../ports/runtime-registry-port";

export type HostLifecycleLogger = {
  info(message: string): Effect.Effect<void, unknown>;
  error(message: string): Effect.Effect<void, unknown>;
};

export type HostShutdownStep = {
  label: string;
  run: () => Effect.Effect<void, Error>;
};

class HostLifecycleLoggingError extends HostOperationError {}

export const writeHostLifecycleLog = (
  logger: HostLifecycleLogger,
  level: "error" | "info",
  message: string,
): Effect.Effect<void, HostOperationError> =>
  logger[level](message).pipe(
    Effect.mapError(
      (cause) =>
        new HostLifecycleLoggingError({
          operation: `host.lifecycle.log-${level}`,
          message: cause instanceof Error ? cause.message : String(cause),
          cause,
        }),
    ),
  );

const captureHostLifecycleLogFailure = (
  logger: HostLifecycleLogger,
  level: "error" | "info",
  message: string,
  currentFailure: HostOperationError | undefined,
): Effect.Effect<HostOperationError | undefined> =>
  Effect.result(writeHostLifecycleLog(logger, level, message)).pipe(
    Effect.map((result) =>
      result._tag === "Failure" ? (currentFailure ?? result.failure) : currentFailure,
    ),
  );

const isHostLifecycleLoggingFailure = (cause: unknown): cause is HostOperationError =>
  cause instanceof HostLifecycleLoggingError;

/**
 * What a run of shutdown steps reports: each failure as "step: message", in step order, and the
 * first failure of the lifecycle log.
 */
export type HostShutdownReport = {
  failedSteps: string[];
  loggingFailure: HostOperationError | undefined;
};

/**
 * Shutdown steps that another part runs and logs, such as a stop phase of a runner. The label
 * names the group only when the group itself fails.
 */
export type HostShutdownGroup = {
  label: string;
  runGroup: () => Effect.Effect<HostShutdownReport, HostError>;
};

const isShutdownGroup = (step: HostShutdownStep | HostShutdownGroup): step is HostShutdownGroup =>
  "runGroup" in step;

/**
 * Runs each step in order, logs it, and goes on after a failed step. A group logs its own steps,
 * so only its failures join the report.
 */
export const reportShutdownSteps = (
  steps: readonly (HostShutdownStep | HostShutdownGroup)[],
  logger: HostLifecycleLogger,
): Effect.Effect<HostShutdownReport> =>
  Effect.gen(function* () {
    const errors: string[] = [];
    let loggingFailure: HostOperationError | undefined;
    for (const step of steps) {
      if (isShutdownGroup(step)) {
        const group = yield* Effect.result(step.runGroup());
        if (group._tag === "Success") {
          errors.push(...group.success.failedSteps);
          loggingFailure ??= group.success.loggingFailure;
          continue;
        }
        loggingFailure = yield* captureHostLifecycleLogFailure(
          logger,
          "error",
          `Failed to stop ${step.label}: ${group.failure.message}`,
          loggingFailure,
        );
        errors.push(`${step.label}: ${group.failure.message}`);
        continue;
      }
      loggingFailure = yield* captureHostLifecycleLogFailure(
        logger,
        "info",
        `Stopping ${step.label}...`,
        loggingFailure,
      );
      const result = yield* Effect.exit(step.run());
      if (result._tag === "Failure") {
        // Keep every failure and defect of the step, also those from its finalizers.
        const stepReasons = result.cause.reasons.filter((reason) => {
          if (!Cause.isFailReason(reason) || !isHostLifecycleLoggingFailure(reason.error))
            return true;
          loggingFailure ??= reason.error;
          return false;
        });
        if (stepReasons.length === 0) continue;
        const messages = causeMessages(Cause.fromReasons(stepReasons));
        loggingFailure = yield* captureHostLifecycleLogFailure(
          logger,
          "error",
          `Failed to stop ${step.label}: ${messages.join("\n")}`,
          loggingFailure,
        );
        for (const message of messages) errors.push(`${step.label}: ${message}`);
      } else {
        loggingFailure = yield* captureHostLifecycleLogFailure(
          logger,
          "info",
          `Stopped ${step.label}`,
          loggingFailure,
        );
      }
    }
    return { failedSteps: errors, loggingFailure };
  });

/** Runs the shutdown steps, and fails with every failed step and the first logging failure. */
export const runShutdownSteps = (
  steps: readonly (HostShutdownStep | HostShutdownGroup)[],
  logger: HostLifecycleLogger,
): Effect.Effect<void, HostOperationErrorAggregate> =>
  Effect.gen(function* () {
    const { failedSteps: errors, loggingFailure } = yield* reportShutdownSteps(steps, logger);
    if (loggingFailure && errors.length > 0) {
      return yield* Effect.fail(
        new HostOperationError({
          message: `${errors.join("\n")}\nLifecycle logging: ${loggingFailure.message}`,
          operation: "host.shutdown",
          cause: loggingFailure,
          details: { failedSteps: errors, loggingFailure },
        }),
      );
    }
    if (loggingFailure) {
      return yield* Effect.fail(loggingFailure);
    }
    if (errors.length > 0) {
      return yield* Effect.fail(
        new HostOperationError({
          message: errors.join("\n"),
          operation: "host.shutdown",
          details: { failedSteps: errors },
        }),
      );
    }
  });

export const createStopRuntimesStep = (
  runtimeRegistry: RuntimeRegistryPort,
  logger: HostLifecycleLogger,
): HostShutdownStep => ({
  label: "active agent runtimes",
  run() {
    return Effect.gen(function* () {
      const loggingFailure = yield* captureHostLifecycleLogFailure(
        logger,
        "info",
        "Stopping registered agent runtimes",
        undefined,
      );

      const stopResult = yield* Effect.result(runtimeRegistry.stopAllRuntimes());
      if (stopResult._tag === "Failure") {
        if (!loggingFailure) {
          return yield* Effect.fail(stopResult.failure);
        }
        return yield* Effect.fail(
          new HostOperationError({
            operation: "host.shutdown.runtimes",
            message: `${stopResult.failure.message}\nLifecycle logging: ${loggingFailure.message}`,
            cause: stopResult.failure,
            details: {
              runtimeFailure: stopResult.failure,
              loggingFailure,
            },
          }),
        );
      }
      // The runtime status log records the stop of each runtime.
      if (loggingFailure) {
        return yield* Effect.fail(loggingFailure);
      }
    });
  },
});

export const createStopMcpHostBridgeStep = (
  bridge: McpHostBridgeServer | undefined,
  logger: HostLifecycleLogger,
): HostShutdownStep => ({
  label: "MCP host bridge",
  run() {
    return Effect.gen(function* () {
      const result = yield* bridge
        ? bridge.close().pipe(
            Effect.mapError(
              (cause) =>
                new HostOperationError({
                  operation: "mcp-host-bridge.close",
                  message: cause.message,
                  cause,
                }),
            ),
          )
        : Effect.succeed(null);
      if (!result?.closed) {
        yield* writeHostLifecycleLog(logger, "info", "No MCP host bridge server is running");
        return;
      }

      yield* writeHostLifecycleLog(
        logger,
        "info",
        result.baseUrl ? `Stopped MCP host bridge at ${result.baseUrl}` : "Stopped MCP host bridge",
      );
    });
  },
});
