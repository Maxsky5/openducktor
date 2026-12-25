import { describe, expect, test } from "bun:test";
import { Deferred, Effect, Exit, Fiber, Scope, type Duration } from "effect";
import type { UserEnvironmentResolution } from "../../ports/user-environment-port";
import { createTestUserEnvironment } from "../../test-support/user-environment";
import { ProcessEnvironmentError } from "./process-environment-error";
import { createUserEnvironment } from "./user-environment";

const pathFailure: UserEnvironmentResolution = {
  environment: { HOME: "/home/dev" },
  error: new ProcessEnvironmentError({
    message: "Failed to resolve PATH from interactive login shell /bin/zsh: the probe timed out.",
    reason: "timed_out",
    shell: "/bin/zsh",
  }),
};
const pathReady: UserEnvironmentResolution = {
  environment: { HOME: "/home/dev", PATH: "/opt/tools/bin:/usr/bin" },
  error: null,
};

const stateOf = (resolution: UserEnvironmentResolution, revision: number) => ({
  ...resolution,
  revision,
});

/** A user environment whose resolutions wait for the gate. */
const createGatedUserEnvironment = Effect.gen(function* () {
  const started = yield* Deferred.make<void>();
  const gate = yield* Deferred.make<void>();
  const scope = yield* Scope.make();
  let resolveCalls = 0;
  let interrupted = 0;
  const userEnvironment = createUserEnvironment(
    Effect.gen(function* () {
      resolveCalls += 1;
      yield* Deferred.succeed(started, undefined);
      yield* Deferred.await(gate);
      return pathReady;
    }).pipe(Effect.onInterrupt(() => Effect.sync(() => (interrupted += 1)))),
    scope,
  );
  return {
    userEnvironment,
    scope,
    started: Deferred.await(started),
    open: Deferred.succeed(gate, undefined),
    counts: () => ({ resolveCalls, interrupted }),
  };
});

describe("createUserEnvironment", () => {
  test("keeps the first resolution until a refresh completes", async () => {
    const userEnvironment = createTestUserEnvironment(pathFailure, pathReady);

    expect(await Effect.runPromise(userEnvironment.current)).toEqual(stateOf(pathFailure, 0));
    expect(await Effect.runPromise(userEnvironment.current)).toEqual(stateOf(pathFailure, 0));
    await Effect.runPromise(userEnvironment.refresh());
    expect(await Effect.runPromise(userEnvironment.current)).toEqual(stateOf(pathReady, 1));
  });

  test("a read waits for the first resolution, which reads and a refresh share", async () => {
    const program = Effect.gen(function* () {
      const { userEnvironment, started, open, counts } = yield* createGatedUserEnvironment;
      const options = { startImmediately: true };
      const first = yield* Effect.forkChild(userEnvironment.current, options);
      const second = yield* Effect.forkChild(userEnvironment.current, options);
      const refresh = yield* Effect.forkChild(userEnvironment.refresh(), options);
      yield* started;
      yield* Effect.yieldNow;
      const settledBefore = [first, second, refresh].map(
        (fiber) => fiber.pollUnsafe() !== undefined,
      );
      yield* open;
      yield* Fiber.join(refresh);
      return {
        settledBefore,
        first: yield* Fiber.join(first),
        second: yield* Fiber.join(second),
        counts: counts(),
      };
    });

    expect(await Effect.runPromise(program)).toEqual({
      settledBefore: [false, false, false],
      first: stateOf(pathReady, 0),
      second: stateOf(pathReady, 0),
      counts: { resolveCalls: 1, interrupted: 0 },
    });
  });

  test("an interrupted read keeps the resolution for the other reads", async () => {
    const program = Effect.gen(function* () {
      const { userEnvironment, started, open, counts } = yield* createGatedUserEnvironment;
      const canceled = yield* Effect.forkChild(userEnvironment.current, { startImmediately: true });
      yield* started;
      yield* Fiber.interrupt(canceled);
      yield* open;
      return { state: yield* userEnvironment.current, counts: counts() };
    });

    expect(await Effect.runPromise(program)).toEqual({
      state: stateOf(pathReady, 0),
      counts: { resolveCalls: 1, interrupted: 0 },
    });
  });

  test("closing the scope stops the resolution and gives no environment to its reads", async () => {
    const program = Effect.gen(function* () {
      const { userEnvironment, scope, started, counts } = yield* createGatedUserEnvironment;
      const read = yield* Effect.forkChild(userEnvironment.current, { startImmediately: true });
      yield* started;
      yield* Scope.close(scope, Exit.void);
      const waiting = yield* Fiber.await(read);
      const later = yield* Effect.exit(userEnvironment.current);
      return { ended: [Exit.hasInterrupts(waiting), Exit.hasInterrupts(later)], counts: counts() };
    });

    expect(await Effect.runPromise(program)).toEqual({
      ended: [true, true],
      counts: { resolveCalls: 1, interrupted: 1 },
    });
  });

  test("shares one resolution between concurrent refreshes", async () => {
    const program = Effect.gen(function* () {
      const { userEnvironment, started, open, counts } = yield* createGatedUserEnvironment;
      const first = yield* Effect.forkChild(userEnvironment.refresh());
      yield* started;
      // The second caller starts at once and waits on the shared run.
      const second = yield* Effect.forkChild(userEnvironment.refresh(), { startImmediately: true });
      yield* open;
      yield* Fiber.join(first);
      yield* Fiber.join(second);
      const sharedState = yield* userEnvironment.current;
      // A refresh after the shared one completes starts a new resolution.
      yield* userEnvironment.refresh();
      return { sharedState, resolveCalls: counts().resolveCalls };
    });

    expect(await Effect.runPromise(program)).toEqual({
      sharedState: stateOf(pathReady, 0),
      resolveCalls: 2,
    });
  });

  test("ends a refresh when the resolution time limit ends", async () => {
    let resolveCalls = 0;
    const userEnvironment = createUserEnvironment(
      Effect.suspend(() => {
        resolveCalls += 1;
        return Effect.never.pipe(
          Effect.timeoutOrElse({ duration: "50 millis", orElse: () => Effect.fail("timed out") }),
          Effect.orElseSucceed(() => pathFailure),
        );
      }),
      Effect.runSync(Scope.make()),
    );
    const refreshWithin = (duration: Duration.Input) =>
      Effect.runPromise(
        userEnvironment.refresh().pipe(
          Effect.timeoutOrElse({
            duration,
            orElse: () => Effect.fail(new Error("The refresh did not end.")),
          }),
        ),
      );

    await refreshWithin("1 second");
    await refreshWithin("1 second");

    expect(await Effect.runPromise(userEnvironment.current)).toEqual(stateOf(pathFailure, 1));
    expect(resolveCalls).toBe(2);
  });

  test("reports a failed refresh after a ready resolution", async () => {
    const userEnvironment = createTestUserEnvironment(pathReady, pathFailure);

    await Effect.runPromise(userEnvironment.current);
    await Effect.runPromise(userEnvironment.refresh());

    expect(await Effect.runPromise(userEnvironment.current)).toEqual(stateOf(pathFailure, 1));
  });
});
