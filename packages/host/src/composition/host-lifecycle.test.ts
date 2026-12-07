import { RUNTIME_DESCRIPTORS_BY_KIND } from "@openducktor/contracts";
import { Cause, Effect, Exit, Option } from "effect";
import { HostOperationError } from "../effect/host-errors";
import type { RuntimeRegistryPort } from "../ports/runtime-registry-port";
import {
  createStopMcpHostBridgeStep,
  createStopRuntimesStep,
  type HostLifecycleLogger,
  runShutdownSteps,
} from "./host-lifecycle";

const createLogger = (): HostLifecycleLogger & { infos: string[]; errors: string[] } => {
  const infos: string[] = [];
  const errors: string[] = [];
  return {
    infos,
    errors,
    info: (message) => Effect.sync(() => infos.push(message)),
    error: (message) => Effect.sync(() => errors.push(message)),
  };
};

const createRuntimeRegistry = (
  stopAllRuntimes: RuntimeRegistryPort["stopAllRuntimes"],
): RuntimeRegistryPort => ({
  status: () => Effect.die("unused"),
  statuses: () => Effect.die("unused"),
  profileEntries: () => Effect.die("unused"),
  requireReady: () => Effect.die("unused"),
  stopAllRuntimes,
  stopSession: () => Effect.die("unused"),
  probeSessionStatus: () => Effect.die("unused"),
});

describe("host lifecycle shutdown", () => {
  test("continues independent shutdown steps and rejects with labeled failures", async () => {
    const logger = createLogger();
    const calls: string[] = [];

    await expect(
      Effect.runPromise(
        runShutdownSteps(
          [
            {
              label: "first",
              run() {
                calls.push("first");
                return Effect.fail(
                  new HostOperationError({
                    operation: "test.first",
                    message: "first failed",
                  }),
                );
              },
            },
            {
              label: "second",
              run() {
                calls.push("second");
                return Effect.void;
              },
            },
            {
              label: "third",
              run() {
                calls.push("third");
                return Effect.fail(
                  new HostOperationError({
                    operation: "test.third",
                    message: "third failed",
                  }),
                );
              },
            },
          ],
          logger,
        ),
      ),
    ).rejects.toThrow("first: first failed\nthird: third failed");

    expect(calls).toEqual(["first", "second", "third"]);
    expect(logger.infos).toEqual([
      "Stopping first...",
      "Stopping second...",
      "Stopped second",
      "Stopping third...",
    ]);
    expect(logger.errors).toEqual([
      "Failed to stop first: first failed",
      "Failed to stop third: third failed",
    ]);
  });

  test.each([
    {
      finalizer: "a typed failure",
      cleanup: Effect.fail(
        new HostOperationError({
          operation: "test.finalizer",
          message: "finalizer cleanup failed",
        }),
      ),
    },
    {
      finalizer: "a defect",
      cleanup: Effect.die(new Error("finalizer cleanup failed")),
    },
  ])("keeps every failure of a step whose finalizer adds $finalizer", async ({ cleanup }) => {
    const logger = createLogger();
    const calls: string[] = [];
    const exit = await Effect.runPromiseExit(
      runShutdownSteps(
        [
          {
            label: "probe resource",
            run: () =>
              Effect.acquireUseRelease(
                Effect.void,
                () =>
                  Effect.fail(
                    new HostOperationError({
                      operation: "test.primary",
                      message: "primary cleanup failed",
                    }),
                  ),
                () => cleanup,
              ),
          },
          {
            label: "later",
            run: () => Effect.sync(() => void calls.push("later")),
          },
        ],
        logger,
      ),
    );

    const failure = Option.getOrThrow(
      Exit.isFailure(exit) ? Cause.findErrorOption(exit.cause) : Option.none(),
    );
    expect(failure).toMatchObject({
      message: "probe resource: primary cleanup failed\nprobe resource: finalizer cleanup failed",
      details: {
        failedSteps: [
          "probe resource: primary cleanup failed",
          "probe resource: finalizer cleanup failed",
        ],
      },
    });
    expect(logger.errors).toEqual([
      "Failed to stop probe resource: primary cleanup failed\nfinalizer cleanup failed",
    ]);
    expect(calls).toEqual(["later"]);
  });

  test("runs every shutdown step when lifecycle logging rejects", async () => {
    const persistenceError = new Error(
      "openducktor.logs.append failed for /tmp/openducktor-host.log",
    );
    const calls: string[] = [];
    const rejectingLogger: HostLifecycleLogger = {
      error: () => Effect.fail(persistenceError),
      info: () => Effect.fail(persistenceError),
    };

    const exit = await Effect.runPromiseExit(
      runShutdownSteps(
        ["first", "second", "third"].map((label) => ({
          label,
          run: () =>
            Effect.sync(() => {
              calls.push(label);
            }),
        })),
        rejectingLogger,
      ),
    );

    expect(exit._tag).toBe("Failure");
    if (exit._tag === "Failure") {
      expect(
        exit.cause.reasons.filter(Cause.isFailReason).map((reason) => reason.error)[0],
      ).toMatchObject({
        _tag: "HostOperationError",
        operation: "host.lifecycle.log-info",
        cause: persistenceError,
      });
    }

    expect(calls).toEqual(["first", "second", "third"]);
  });

  test("preserves cleanup failures when lifecycle logging also rejects", async () => {
    const persistenceError = new Error(
      "openducktor.logs.append failed for /tmp/openducktor-host.log",
    );
    const cleanupError = new HostOperationError({
      operation: "test.cleanup",
      message: "child process is still running",
    });
    const rejectingLogger: HostLifecycleLogger = {
      error: () => Effect.fail(persistenceError),
      info: () => Effect.fail(persistenceError),
    };

    const exit = await Effect.runPromiseExit(
      runShutdownSteps(
        [
          {
            label: "runtime child",
            run: () => Effect.fail(cleanupError),
          },
        ],
        rejectingLogger,
      ),
    );

    expect(exit._tag).toBe("Failure");
    if (exit._tag === "Failure") {
      expect(
        exit.cause.reasons.filter(Cause.isFailReason).map((reason) => reason.error)[0],
      ).toMatchObject({
        _tag: "HostOperationError",
        operation: "host.shutdown",
        details: {
          failedSteps: ["runtime child: child process is still running"],
          loggingFailure: {
            operation: "host.lifecycle.log-info",
            cause: persistenceError,
          },
        },
      });
    }
  });

  test("leaves the stop of each runtime to the runtime status log", async () => {
    const logger = createLogger();
    const step = createStopRuntimesStep(
      createRuntimeRegistry(() =>
        Effect.succeed([
          {
            kind: "opencode",
            runtimeId: "opencode-1",
            runtimeRoute: { type: "local_http", endpoint: "http://127.0.0.1:4096" },
            startedAt: "2026-10-03T10:00:00.000Z",
            descriptor: RUNTIME_DESCRIPTORS_BY_KIND.opencode,
          },
          {
            kind: "codex",
            runtimeId: "codex-1",
            runtimeRoute: { type: "stdio", identity: "codex-1" },
            startedAt: "2026-10-03T10:00:00.000Z",
            descriptor: RUNTIME_DESCRIPTORS_BY_KIND.codex,
          },
        ]),
      ),
      logger,
    );

    await Effect.runPromise(step.run());

    expect(logger.infos).toEqual(["Stopping registered agent runtimes"]);
    expect(logger.errors).toEqual([]);
  });

  test("preserves runtime cleanup and lifecycle logging failures together", async () => {
    const persistenceError = new Error("openducktor.logs.append failed");
    const runtimeError = new HostOperationError({
      operation: "runtimeRegistry.stopAllRuntimes",
      message: "runtime child is still running",
    });
    const step = createStopRuntimesStep(
      createRuntimeRegistry(() => Effect.fail(runtimeError)),
      {
        error: () => Effect.fail(persistenceError),
        info: () => Effect.fail(persistenceError),
      },
    );

    const exit = await Effect.runPromiseExit(step.run());

    expect(exit._tag).toBe("Failure");
    if (exit._tag === "Failure") {
      expect(
        exit.cause.reasons.filter(Cause.isFailReason).map((reason) => reason.error)[0],
      ).toMatchObject({
        _tag: "HostOperationError",
        operation: "host.shutdown.runtimes",
        details: {
          runtimeFailure: runtimeError,
          loggingFailure: expect.objectContaining({ cause: persistenceError }),
        },
      });
    }
  });

  test("propagates MCP host bridge close failures", async () => {
    const logger = createLogger();
    const step = createStopMcpHostBridgeStep(
      {
        ensureConnection() {
          return Effect.fail(
            new HostOperationError({
              operation: "test.ensureConnection",
              message: "ensureConnection should not be called",
            }),
          );
        },
        ensureExternalDiscoveryReady() {
          return Effect.fail(
            new HostOperationError({
              operation: "test.ensureExternalDiscoveryReady",
              message: "ensureExternalDiscoveryReady should not be called",
            }),
          );
        },
        status: () => ({
          state: "ready",
          hostUrl: "http://127.0.0.1:5000",
          failure: null,
          updatedAt: "2026-10-03T10:00:00.000Z",
          revision: 1,
        }),
        close() {
          return Effect.fail(
            new HostOperationError({
              operation: "test.close",
              message: "bridge close failed",
            }),
          );
        },
      },
      logger,
    );

    await expect(Effect.runPromise(runShutdownSteps([step], logger))).rejects.toThrow(
      "MCP host bridge: bridge close failed",
    );
  });
});
