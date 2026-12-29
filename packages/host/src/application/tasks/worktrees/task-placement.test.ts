import { runnerFailure, readRunnerFailure } from "../../runners/runner-failure";
import { describe, expect, test } from "bun:test";
import { Deferred, Effect } from "effect";
import { createSqliteTaskStoreHarness } from "../../../adapters/sqlite/sqlite-task-store-test-support";
import { pendingTasksForRunner } from "../../../adapters/sqlite/sqlite-runner-routing";
import { HostOperationError } from "../../../effect/host-errors";
import {
  createOperationGuard,
  isOperationGuardHeld,
} from "../../../infrastructure/local-ipc/operation-guard";
import { createTaskService } from "../../../test-support/test-task-service";
import { builtinTaskWorkflows } from "../../../test-support/task-workflows";
import { TEST_RUNNER_ID } from "../../../test-support/runner-id";
import { BUILTIN_TASK_ASSIGNMENT } from "../task-workflows";
import { createTaskPlacement, placementGuardKey } from "./task-placement";

const run = Effect.runPromise;
const setup = async () => {
  const fixture = await createSqliteTaskStoreHarness();
  const { store, workspaceId } = fixture;
  const { id: taskId } = await run(
    store.createTask({
      workspaceId,
      status: "open",
      workflow: BUILTIN_TASK_ASSIGNMENT,
      task: { title: "Placement", issueType: "task", priority: 2 },
    }),
  );
  const target = { workspaceId, taskId, runnerId: TEST_RUNNER_ID };
  const service = createTaskService({
    taskStore: store,
    taskWorkflows: builtinTaskWorkflows,
    isPlacementActive: (task) => isOperationGuardHeld(fixture.configDir, placementGuardKey(task)),
  });
  const published: boolean[] = [];
  const notifications: string[] = [];
  const coordinator = (inspect: Parameters<typeof createTaskPlacement>[0]["inspect"]) =>
    createTaskPlacement({
      store,
      tryGuard: createOperationGuard(fixture.configDir),
      inspect,
      sync: {
        runMutation: (_, work) => work,
        publishTasksUpdated: (workspace, changes) =>
          Effect.gen(function* () {
            const [card] = yield* service
              .listTasks({ ...workspace, taskIds: changes.taskIds })
              .pipe(Effect.orDie);
            published.push(Boolean(card!.startUnconfirmed));
            return { epoch: crypto.randomUUID(), sequence: published.length };
          }),
      },
      notify: () =>
        Effect.sync(() => {
          notifications.push(taskId);
        }),
    });
  return {
    target,
    coordinator,
    notifications,
    published,
    read: () => run(store.getTask({ workspaceId, taskId })),
    ...fixture,
  };
};

describe("first task placement", () => {
  test("competing hosts cannot prepare or clear the first start in flight", async () => {
    const h = await setup();
    try {
      const begun = Deferred.makeUnsafe<void>();
      const done = Deferred.makeUnsafe<void>();
      const first = h.coordinator(() => Effect.die("unexpected inspection"));
      const next = h.coordinator(() => Effect.succeed({ state: "absent" }));
      const start = run(
        first.prepare(
          h.target,
          Deferred.succeed(begun, undefined).pipe(Effect.andThen(Deferred.await(done))),
        ),
      );
      await run(Deferred.await(begun));
      expect(await h.read()).toMatchObject({
        pendingRunnerId: TEST_RUNNER_ID,
        runnerId: null,
        status: "open",
      });
      await expect(run(next.prepare(h.target, Effect.die("second dispatch")))).rejects.toThrow(
        "Another host",
      );
      await expect(run(Effect.scoped(next.reconcileForReset(h.target)))).rejects.toThrow(
        "Another host",
      );
      await run(next.reconcile(h.target));
      expect((await h.read()).pendingRunnerId).toBe(TEST_RUNNER_ID);
      await run(Deferred.succeed(done, undefined));
      await start;
      expect(await h.read()).toMatchObject({
        pendingRunnerId: null,
        runnerId: TEST_RUNNER_ID,
        status: "open",
      });
      expect(h.notifications).toEqual([h.target.taskId, h.target.taskId]);
      expect(h.published).toEqual([false, false]);
      await expect(
        run(h.store.reserveTaskRunner({ ...h.target, runnerId: crypto.randomUUID() })),
      ).rejects.toThrow("another runner");
    } finally {
      await h.cleanup();
    }
  });
  test.each(["prepared", "absent"] as const)(
    "retains uncertainty until recovery confirms %s",
    async (state) => {
      const h = await setup();
      try {
        const offline = Effect.fail(
          new HostOperationError({ operation: "worktree", message: "offline" }),
        );
        const first = h.coordinator(() => offline);
        await expect(run(first.prepare(h.target, offline))).rejects.toThrow("offline");
        expect(h.published).toEqual([false, true]);
        await expect(run(first.reconcile(h.target))).rejects.toThrow("offline");
        expect(h.published).toEqual([false, true, true]);
        await expect(run(Effect.scoped(first.reconcileForReset(h.target)))).rejects.toThrow(
          "offline",
        );
        const waiting = await run(pendingTasksForRunner(h.withHostDatabase)(TEST_RUNNER_ID));
        expect(waiting).toEqual([{ workspaceId: h.workspaceId, taskId: h.target.taskId }]);
        const next = h.coordinator(() => Effect.succeed({ state }));
        await expect(run(next.prepare(h.target, Effect.die("reissued")))).rejects.toThrow(
          "previous start",
        );
        await run(next.reconcile(h.target));
        expect(h.published.at(-1)).toBe(false);
        expect(await h.read()).toMatchObject({
          pendingRunnerId: null,
          runnerId: state === "prepared" ? TEST_RUNNER_ID : null,
        });
      } finally {
        await h.cleanup();
      }
    },
  );
});

test("losing the reply leaves the attempt pending and reports the original uncertainty", async () => {
  const h = await setup();
  try {
    const first = h.coordinator(() => Effect.die("cannot inspect a lost link"));
    const result = await run(
      Effect.flip(
        first.prepare(h.target, Effect.fail(runnerFailure(TEST_RUNNER_ID, "outcome_unknown"))),
      ),
    );
    expect(readRunnerFailure(result)?.kind).toBe("outcome_unknown");
    expect(h.published).toEqual([false, true]);
    expect((await h.read()).pendingRunnerId).toBe(TEST_RUNNER_ID);
  } finally {
    await h.cleanup();
  }
});
test("a refusal before dispatch releases the reservation without an inspection", async () => {
  const h = await setup();
  try {
    const first = h.coordinator(() => Effect.die("nothing dispatched"));
    await expect(
      run(first.prepare(h.target, Effect.fail(runnerFailure(TEST_RUNNER_ID, "runner_offline")))),
    ).rejects.toThrow("offline");
    expect(await h.read()).toMatchObject({ pendingRunnerId: null, runnerId: null });
  } finally {
    await h.cleanup();
  }
});
