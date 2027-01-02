import { expect, mock, test } from "bun:test";
import { NO_PROJECT_WORKSPACE_ID, RUNNER_SESSION_FOLDERS_CAPABILITY } from "@openducktor/contracts";
import { Effect, Fiber } from "effect";
import type { RunnerAuthority } from "../../ports/runner-registration-port";
import { onlineCheckoutIds } from "../../ports/runner-registry-port";
import { createTestRunnerConnection } from "../../test-support/test-runner";
import { createTestRunnerRegistry } from "../../test-support/runner-registry";
import { runnerFailure } from "./runner-failure";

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

test("the events of a workspace read its saved binding once, until a binding changes", async () => {
  const bound = new Set(["repo", "other"]);
  const authorize = mock((_authority: RunnerAuthority, workspaceId?: string) =>
    workspaceId === undefined || bound.has(workspaceId)
      ? Effect.void
      : runnerFailure(runnerId, "checkout_missing"),
  );
  const runners = createTestRunnerRegistry([{ runnerId, workspaceId: "repo" }], authorize);
  const connection = await run(runners.registry.resolve({ runnerId }));
  authorize.mockClear();
  const event = (workspaceId?: string) => run(runners.registry.checkEvent(connection, workspaceId));

  for (const workspaceId of ["repo", "repo", "other", "repo", undefined]) await event(workspaceId);
  expect(authorize.mock.calls.map(([, workspaceId]) => workspaceId)).toEqual(["repo", "other"]);

  bound.delete("repo");
  await run(runners.publishBindings());
  await expect(event("repo")).rejects.toThrow();
  await expect(event("repo")).rejects.toThrow();
  await event("other");

  await run(runners.detached(connection));
  await expect(event("other")).rejects.toThrow();
});

test("a read over all runners of No project leaves out an older runner", async () => {
  const [current, older] = [crypto.randomUUID(), crypto.randomUUID()];
  const workspaces = [NO_PROJECT_WORKSPACE_ID, "repo"];
  const runners = createTestRunnerRegistry(
    [current, older].flatMap((id) =>
      workspaces.map((workspaceId) => ({ runnerId: id, workspaceId })),
    ),
  );
  const connection = {
    ...createTestRunnerConnection(current),
    capabilities: [RUNNER_SESSION_FOLDERS_CAPABILITY],
  };
  await run(runners.attach(connection, { appVersion: "1.0.0", platform: "linux" }));
  await run(runners.setStatus(connection, "online"));

  const online = (workspaceId: string) => run(onlineCheckoutIds(runners.registry, workspaceId));
  expect(await online(NO_PROJECT_WORKSPACE_ID)).toEqual([current]);
  expect((await online("repo")).sort()).toEqual([current, older].sort());
  const explicit = runners.registry.resolve({
    runnerId: older,
    workspaceId: NO_PROJECT_WORKSPACE_ID,
  });
  await expect(run(explicit)).rejects.toThrow("Update OpenDucktor on this runner");
});
