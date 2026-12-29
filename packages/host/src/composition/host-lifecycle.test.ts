import { Effect } from "effect";
import { HostOperationError } from "../effect/host-errors";
import { type HostLifecycleLogger, runShutdownSteps, stopMcpHostBridge } from "./host-lifecycle";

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
    const failure = await Effect.runPromise(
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
      ).pipe(Effect.flip),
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

    const failure = await Effect.runPromise(
      runShutdownSteps(
        ["first", "second", "third"].map((label) => ({
          label,
          run: () =>
            Effect.sync(() => {
              calls.push(label);
            }),
        })),
        rejectingLogger,
      ).pipe(Effect.flip),
    );

    expect(failure).toMatchObject({
      _tag: "HostOperationError",
      operation: "host.lifecycle.log-info",
      cause: persistenceError,
    });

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

    const failure = await Effect.runPromise(
      runShutdownSteps(
        [
          {
            label: "runtime child",
            run: () => Effect.fail(cleanupError),
          },
        ],
        rejectingLogger,
      ).pipe(Effect.flip),
    );

    expect(failure).toMatchObject({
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
  });

  test("propagates MCP host bridge close failures", async () => {
    const closeFailure = new HostOperationError({
      operation: "test.close",
      message: "bridge close failed",
    });

    await expect(
      Effect.runPromise(
        stopMcpHostBridge({ close: () => Effect.fail(closeFailure) }, createLogger()),
      ),
    ).rejects.toThrow("bridge close failed");
  });
});
