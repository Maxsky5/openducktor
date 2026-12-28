import { remoteAccessFixture } from "./remote-access-test-fixture";
import { describe, expect, test } from "bun:test";
import { Deferred, Effect, Fiber } from "effect";
import { WebOperationError } from "@openducktor/remote-host/effect/web-errors";
import { createWebLauncherLifecycle, type WebSignalShutdownRequest } from "./launcher-lifecycle";
import type { FrontendServer } from "./launcher-support";

const frontendServer: FrontendServer = {
  close: async () => {},
};

const createLifecycle = (
  overrides: Partial<Parameters<typeof createWebLauncherLifecycle>[0]> = {},
) =>
  createWebLauncherLifecycle({
    closeFrontend: () => Effect.void,
    logger: {
      error: () => Effect.void,
      info: () => Effect.void,
      success: () => Effect.void,
    },
    onSignalShutdownFailure: () => {},
    reportFailure: () => {},
    runSignalShutdown: async () => {},
    stopResources: () => Effect.void,
    ...overrides,
  });

describe("createWebLauncherLifecycle", () => {
  test("shares one stop result across concurrent callers", async () => {
    let stopCalls = 0;

    await Effect.runPromise(
      Effect.gen(function* () {
        const stopStarted = yield* Deferred.make<void>();
        const releaseStop = yield* Deferred.make<void>();
        const lifecycle = yield* createLifecycle({
          stopResources: () =>
            Effect.gen(function* () {
              stopCalls += 1;
              yield* Deferred.succeed(stopStarted, undefined);
              yield* Deferred.await(releaseStop);
            }),
        });
        yield* lifecycle.registerFrontend(frontendServer);

        const first = yield* Effect.forkChild(lifecycle.stop());
        yield* Deferred.await(stopStarted);
        const second = yield* Effect.forkChild(lifecycle.stop());
        yield* Effect.yieldNow;

        expect(stopCalls).toBe(1);
        expect(first.pollUnsafe()).toBeUndefined();
        expect(second.pollUnsafe()).toBeUndefined();

        yield* Deferred.succeed(releaseStop, undefined);
        yield* Fiber.join(first);
        yield* Fiber.join(second);
      }),
    );
  });

  test("reports release failures without turning typed errors into defects", async () => {
    const stopFailure = new WebOperationError({
      operation: "test.stop",
      message: "host stop failed",
    });
    const reportedFailures: unknown[] = [];
    const lifecycle = await Effect.runPromise(
      createLifecycle({
        reportFailure: (cause) => reportedFailures.push(cause),
        stopResources: () => Effect.fail(stopFailure),
      }),
    );

    await Promise.all([
      Effect.runPromise(lifecycle.release()),
      Effect.runPromise(lifecycle.release()),
    ]);

    expect(reportedFailures).toEqual([stopFailure]);
  });

  test("closes the frontend after host exit when persistence fails", async () => {
    const persistenceError = new Error("openducktor.logs.append failed");
    let closeCalls = 0;
    const lifecycle = await Effect.runPromise(
      createLifecycle({
        closeFrontend: () =>
          Effect.sync(() => {
            closeCalls += 1;
          }),
        logger: {
          error: () => Effect.void,
          info: () => Effect.fail(persistenceError),
          success: () => Effect.void,
        },
      }),
    );
    await Effect.runPromise(lifecycle.registerFrontend(frontendServer));

    const result = await Effect.runPromise(Effect.result(lifecycle.completeAfterHostExit()));

    expect(result._tag).toBe("Failure");
    expect(closeCalls).toBe(1);
  });

  test("stops a host that registers after launcher shutdown", async () => {
    let hostStopCalls = 0;
    const hostBackend = {
      remoteAccess: remoteAccessFixture(),
      exited: Promise.resolve(0),
      port: 14327,
      stop: async () => {},
    };
    const lifecycle = await Effect.runPromise(
      createLifecycle({
        stopResources: ({ hostBackend: registeredHost }) =>
          Effect.sync(() => {
            if (registeredHost) {
              hostStopCalls += 1;
            }
          }),
      }),
    );

    await Effect.runPromise(lifecycle.stop());
    await Effect.runPromise(lifecycle.registerHost(hostBackend));

    expect(hostStopCalls).toBe(1);
  });

  test("admits one duplicate-signal log and closes admission before flush", async () => {
    const infos: string[] = [];
    const signalRequests: WebSignalShutdownRequest[] = [];
    const { promise: signalStarted, resolve: markSignalStarted } = Promise.withResolvers<void>();
    const lifecycle = await Effect.runPromise(
      createLifecycle({
        logger: {
          error: () => Effect.void,
          info: (message) => Effect.sync(() => infos.push(message)),
          success: () => Effect.void,
        },
        runSignalShutdown: async (request) => {
          signalRequests.push(request);
          markSignalStarted();
        },
      }),
    );

    lifecycle.handleTermination("SIGTERM", 143);
    await signalStarted;
    lifecycle.handleTermination("SIGINT", 130);

    const signalRequest = signalRequests[0];
    if (!signalRequest) {
      throw new Error("signal shutdown was not requested");
    }
    signalRequest.closeDuplicateTerminationLogAdmission();
    expect(await signalRequest.awaitDuplicateTerminationLog()).toBeFalse();
    lifecycle.handleTermination("SIGINT", 130);

    expect(infos).toEqual([
      "OpenDucktor web shutdown is already in progress; waiting for cleanup to finish.",
    ]);
  });
});
