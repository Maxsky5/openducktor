import { Effect, Fiber } from "effect";
import { TestClock } from "effect/testing";

/**
 * Runs a program whose sleeps take no real time. The test clock wakes one sleep at a time, in order
 * of time. It then waits until each fiber that this resumed or started waits again. The program
 * starts after a sleep, so the clock also waits for its first steps.
 */
export const runWithTestClock = <A, E>(program: Effect.Effect<A, E>): Promise<A> =>
  Effect.runPromise(
    Effect.gen(function* () {
      const running = yield* Effect.forkChild(Effect.delay(program, 1));
      yield* TestClock.adjust("1 second");
      return yield* Fiber.join(running);
    }).pipe(Effect.provide(TestClock.layer())),
  );
