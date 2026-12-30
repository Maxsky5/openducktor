import { expect, test } from "bun:test";
import { Effect, Fiber } from "effect";
import { TestClock } from "effect/testing";
import { HostOperationError } from "../../effect/host-errors";
import { isHeldPathError, retryWhilePathIsHeld } from "./held-path-retry";

/** A removal that fails with `code` for its first `failures` calls. */
const removalThatFails = (code: string, failures: number) => {
  let calls = 0;
  const removal = Effect.suspend(() => {
    calls += 1;
    return calls <= failures
      ? Effect.fail(
          new HostOperationError({
            operation: "rm",
            message: code,
            cause: Object.assign(new Error(code), { code }),
          }),
        )
      : Effect.succeed("removed");
  });
  return { removal, calls: () => calls };
};

/** Runs the retried removal for ten seconds of test time. Returns its value or its error text. */
const runRemoval = (removal: ReturnType<typeof removalThatFails>["removal"]) =>
  Effect.runPromise(
    Effect.gen(function* () {
      const fiber = yield* Effect.forkChild(
        Effect.match(retryWhilePathIsHeld(removal), {
          onFailure: (error) => error.message,
          onSuccess: (value) => value,
        }),
      );
      yield* TestClock.adjust("10 seconds");
      return yield* Fiber.join(fiber);
    }).pipe(Effect.provide(TestClock.layer())),
  );

test.each(["EBUSY", "EPERM", "ENOTEMPTY"])("removes a path after %s ends", async (code) => {
  const { removal, calls } = removalThatFails(code, 3);

  expect(await runRemoval(removal)).toBe("removed");
  expect(calls()).toBe(4);
});

test("reports the error of a path that stays held", async () => {
  const { removal, calls } = removalThatFails("EBUSY", Number.POSITIVE_INFINITY);

  expect(await runRemoval(removal)).toBe("EBUSY");
  expect(calls()).toBe(11);
});

test("does not retry another failure", async () => {
  const { removal, calls } = removalThatFails("EACCES", 1);

  expect(await runRemoval(removal)).toBe("EACCES");
  expect(calls()).toBe(1);
});

test("identifies held-path error codes inside nested causes", () => {
  const held = new HostOperationError({
    operation: "rm",
    message: "busy",
    cause: Object.assign(new Error("EBUSY"), { code: "EBUSY" }),
  });
  const other = new HostOperationError({
    operation: "rm",
    message: "missing",
    cause: Object.assign(new Error("ENOENT"), { code: "ENOENT" }),
  });
  expect(isHeldPathError(held)).toBe(true);
  expect(isHeldPathError(other)).toBe(false);
});
