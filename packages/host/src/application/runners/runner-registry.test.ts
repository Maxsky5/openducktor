import { expect, test } from "bun:test";
import { Effect, Fiber } from "effect";
import { createTestRunnerRegistry } from "../../test-support/runner-registry";

const run = Effect.runPromise;
const runnerId = crypto.randomUUID();

const recovering = async () => {
  const runners = createTestRunnerRegistry([{ runnerId, workspaceId: "repo" }]);
  const connection = {
    ...(await run(runners.registry.resolve({ runnerId }))),
    instanceId: crypto.randomUUID(),
  };
  await run(runners.attach(connection, { appVersion: "1.0.0", platform: "linux" }));
  const waiting = Effect.runFork(
    runners.awaitRecovery(runnerId).pipe(Effect.andThen(runners.registry.resolve({ runnerId }))),
  );
  await run(Effect.yieldNow);
  expect(waiting.pollUnsafe()).toBeUndefined();
  const summary = async () => (await run(runners.registry.list())).runners[0];
  return { runners, connection, waiting, summary };
};

test("work that waits for a recovery gets the runner when it is online", async () => {
  const { runners, connection, waiting } = await recovering();
  await run(runners.setStatus(connection, "online"));
  expect(await run(Fiber.join(waiting))).toBe(connection);
});

test("the cause of a stopped recovery stays visible until the runner is online", async () => {
  const { runners, connection, waiting, summary } = await recovering();
  await run(runners.setStatus(connection, "recovering", "Missing session fact 1."));
  expect((await run(Effect.flip(Fiber.join(waiting)))).message).toContain(
    "Missing session fact 1.",
  );
  await run(runners.detached(connection));
  expect(await summary()).toMatchObject({ status: "offline", reason: "Missing session fact 1." });

  const next = { ...connection, instanceId: crypto.randomUUID() };
  await run(runners.attach(next, { appVersion: "1.0.0", platform: "linux" }));
  expect(await summary()).toMatchObject({
    status: "recovering",
    reason: "Missing session fact 1.",
  });
  await run(runners.setStatus(next, "online"));
  expect(await summary()).not.toHaveProperty("reason");
});
