import { expect, test } from "bun:test";
import { Effect, Fiber } from "effect";
import { TestClock } from "effect/testing";
import { TEST_RUNNER_ID } from "../../test-support/runner-id";
import { createTestRunnerRegistry } from "../../test-support/runner-registry";
import { VIEW_WAIT_MS, viewOnlineRunner } from "./observe-online-runner";

const LAPTOP = "00000000-0000-4000-8000-0000000000aa";

test("a view goes on without another computer that hangs, and waits for this process", async () => {
  const { registry, close } = createTestRunnerRegistry([
    { runnerId: TEST_RUNNER_ID, workspaceId: "repo" },
    { runnerId: LAPTOP, workspaceId: "repo" },
  ]);
  const slow = Effect.sleep(VIEW_WAIT_MS + 1).pipe(Effect.as("sessions"));
  const read = (runnerId: string, kind: "embedded" | "remote") =>
    viewOnlineRunner(registry, { runnerId, kind, workspaceId: "repo" }, slow);
  const views = await Effect.runPromise(
    Effect.gen(function* () {
      const reads = yield* Effect.forkChild(
        Effect.all([read(TEST_RUNNER_ID, "embedded"), read(LAPTOP, "remote")], {
          concurrency: "unbounded",
        }),
      );
      yield* TestClock.adjust(VIEW_WAIT_MS + 1);
      return yield* Fiber.join(reads);
    }).pipe(Effect.provide(TestClock.layer())),
  );
  expect(views).toEqual(["sessions", undefined]);
  close();
});
