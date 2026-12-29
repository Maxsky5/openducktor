import { expect, test } from "bun:test";
import { RUNNER_DURABLE_JOURNAL } from "@openducktor/contracts/runner-link";
import { Effect } from "effect";
import { HostOperationError } from "../../effect/host-errors";
import { createTestRunnerRegistry } from "../../test-support/runner-registry";
import {
  createRunnerSettingsTestDouble,
  createWorkspaceCheckoutsTestDouble,
} from "../../test-support/runner-store-test-doubles";
import { createFixedRuntimeSettingsConfig } from "../../test-support/runtime-settings-config";
import {
  createHarness,
  scope,
  sessionState,
} from "../agent-sessions/test-support/agent-message-delivery-harness";
import { inMemoryQueuePersistence } from "../agent-sessions/test-support/in-memory-queue-persistence";
import { createRunnerRecovery } from "./runner-recovery";

test("a queue stays held through failed verification and resumes only after its runner goes online", async () => {
  const persistence = inMemoryQueuePersistence();
  const h = createHarness(undefined, persistence);
  h.outcomes.push("busy");
  await h.submitParts("first", [
    { kind: "text", text: "first" },
    {
      kind: "attachment",
      attachment: { id: "doc", path: "/plan.pdf", name: "plan.pdf", kind: "pdf" },
    },
  ]);
  const verify = persistence.attachments.verify;
  persistence.attachments.verify = () =>
    Effect.fail(
      new HostOperationError({ operation: "attachments.verify", message: "Files unavailable" }),
    );

  const runners = createTestRunnerRegistry([scope]);
  const original = await Effect.runPromise(runners.registry.resolve(scope));
  const connect = async () => {
    const connection = {
      ...original,
      instanceId: crypto.randomUUID(),
      capabilities: [RUNNER_DURABLE_JOURNAL],
    };
    await Effect.runPromise(runners.attach(connection, { appVersion: "1.0.0", platform: "linux" }));
    return connection;
  };
  let online = false;
  runners.subscribe(({ runners }) => {
    online = runners[0]?.status === "online";
  });
  const checkouts = createWorkspaceCheckoutsTestDouble([
    { workspaceId: scope.workspaceId, repoPath: "/repo", worktreeBasePath: null },
  ]);
  const releases: boolean[] = [];
  const { recover } = createRunnerRecovery({
    runners,
    runner: {
      lifecycle: { start: () => Effect.void },
      sessionFacts: { awaitJournal: () => Effect.void },
      runnerSettings: {
        ...createRunnerSettingsTestDouble(checkouts, undefined, {
          defaultWorktreeBasePath: () => "/trees",
        }),
        applyRunnerSettings: () => Effect.void,
      },
    },
    settingsConfig: createFixedRuntimeSettingsConfig("codex", "codex"),
    pendingTasks: () => Effect.succeed([]),
    taskPlacement: { reconcile: () => Effect.void },
    sideChats: undefined,
    logFailure: () => Effect.void,
    live: {
      readStartedRoots: () => Effect.succeed([]),
      refresh: () => Effect.sync(() => h.idle()),
      list: () => Effect.succeed([sessionState({ activity: "idle" })]),
    },
    messageDelivery: {
      ...h.service,
      observeAttached: (ref) => {
        releases.push(online);
        h.service.observeAttached(ref);
      },
    },
  });
  const reconnect = async () => Effect.runPromise(recover(await connect(), () => Effect.void));

  await expect(reconnect()).rejects.toThrow("Files unavailable");
  await h.runBackground();
  expect(online).toBe(false);
  expect(h.sentTexts()).toEqual(["first:new_turn"]);
  expect(h.queueTexts()).toEqual(["first:queued"]);

  persistence.attachments.verify = verify;
  await reconnect();
  await h.runBackground();
  expect(releases).toEqual([true]);
  expect(h.sentTexts()).toEqual(["first:new_turn", "first:new_turn"]);
  expect(h.queueTexts()).toEqual([]);
});
