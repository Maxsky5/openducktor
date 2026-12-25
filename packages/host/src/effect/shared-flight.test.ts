import { describe, expect, test } from "bun:test";
import { Deferred, Effect, Exit, Fiber, Scope } from "effect";
import { createKeyedSharedFlight, createSharedFlight } from "./shared-flight";

describe("createKeyedSharedFlight", () => {
  test("shares one run between concurrent callers of the same key", async () => {
    let runs = 0;
    const program = Effect.gen(function* () {
      const flight = createKeyedSharedFlight<string, number, never>();
      const started = yield* Deferred.make<void>();
      const gate = yield* Deferred.make<void>();
      const work = Effect.gen(function* () {
        runs += 1;
        yield* Deferred.succeed(started, undefined);
        yield* Deferred.await(gate);
        return runs;
      });

      const first = yield* Effect.forkChild(flight.run("bun", work));
      yield* Deferred.await(started);
      // The second caller starts at once and waits on the shared run.
      const second = yield* Effect.forkChild(flight.run("bun", work), { startImmediately: true });
      const otherKey = yield* flight.run("git", Effect.succeed(0));
      yield* Deferred.succeed(gate, undefined);
      return [yield* Fiber.join(first), yield* Fiber.join(second), otherKey];
    });

    expect(await Effect.runPromise(program)).toEqual([1, 1, 0]);
    expect(runs).toBe(1);
  });

  test("starts a new run after the previous run ends", async () => {
    const flight = createSharedFlight<number, never>();
    let runs = 0;
    const work = Effect.sync(() => {
      runs += 1;
      return runs;
    });

    expect(await Effect.runPromise(flight.run(work))).toBe(1);
    expect(await Effect.runPromise(flight.run(work))).toBe(2);
  });

  test("gives the failure to every caller and then accepts a new run", async () => {
    const flight = createSharedFlight<string, string>();
    const program = Effect.gen(function* () {
      const gate = yield* Deferred.make<void>();
      const failing = Deferred.await(gate).pipe(Effect.andThen(Effect.fail("discovery failed")));
      const first = yield* Effect.forkChild(Effect.result(flight.run(failing)));
      // The second caller starts at once and waits on the shared run.
      const second = yield* Effect.forkChild(Effect.result(flight.run(failing)), {
        startImmediately: true,
      });
      yield* Deferred.succeed(gate, undefined);
      const failures = [yield* Fiber.join(first), yield* Fiber.join(second)];
      const next = yield* flight.run(Effect.succeed("found"));
      return { failures, next };
    });

    const { failures, next } = await Effect.runPromise(program);

    expect(failures.map((result) => result._tag)).toEqual(["Failure", "Failure"]);
    expect(next).toBe("found");
  });

  test("ends each caller of a closed scope and starts no work", async () => {
    let runs = 0;
    const program = Effect.gen(function* () {
      const scope = yield* Scope.make();
      const flight = createKeyedSharedFlight<string, number, never>({ scope });
      yield* Scope.close(scope, Exit.void);
      const work = Effect.sync(() => (runs += 1));
      const ends = [
        yield* Effect.exit(flight.run("bun", work)),
        yield* Effect.exit(flight.run("bun", work)),
      ];
      return ends.map(Exit.hasInterrupts);
    });

    expect(await Effect.runPromise(program)).toEqual([true, true]);
    expect(runs).toBe(0);
  });

  test("lets a time limit inside the work stop the run", async () => {
    const flight = createSharedFlight<string, string>();
    const hung = Effect.never.pipe(
      Effect.timeoutOrElse({ duration: "50 millis", orElse: () => Effect.fail("timed out") }),
    );

    const result = await Effect.runPromise(
      flight.run(hung).pipe(
        Effect.timeoutOrElse({
          duration: "1 second",
          orElse: () => Effect.fail("the run did not end"),
        }),
        Effect.result,
      ),
    );

    expect(result._tag === "Failure" && result.failure).toBe("timed out");
  });
});
