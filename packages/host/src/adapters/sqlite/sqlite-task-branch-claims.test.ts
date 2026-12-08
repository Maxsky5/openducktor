import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { Effect } from "effect";
import { BUILTIN_TASK_ASSIGNMENT } from "../../application/tasks/task-workflows";
import {
  createSqliteTaskStoreHarness,
  type SqliteTaskStoreTestHarness,
} from "./sqlite-task-store-test-support";

const run = <A, E>(effect: Effect.Effect<A, E>) => Effect.runPromise(effect);
let harness: SqliteTaskStoreTestHarness;

beforeEach(async () => {
  harness = await createSqliteTaskStoreHarness();
});
afterEach(async () => {
  await harness.cleanup();
});

const createTask = (title: string, status = "open") =>
  run(
    harness.store.createTask({
      ...harness.scope,
      task: { title, issueType: "task", priority: 2 },
      workflow: BUILTIN_TASK_ASSIGNMENT,
      status,
    }),
  );

describe("task branch claims", () => {
  test("a new claim of a name moves it from the task that claimed it before", async () => {
    const first = await createTask("First");
    const second = await createTask("Second", "in_progress");
    await run(
      harness.store.claimTaskBranches({
        ...harness.scope,
        claims: [
          { taskId: first.id, branchName: "feat/login" },
          { taskId: first.id, branchName: "odt/first" },
        ],
      }),
    );
    await run(
      harness.store.claimTaskBranches({
        ...harness.scope,
        claims: [{ taskId: second.id, branchName: "feat/login" }],
      }),
    );
    const claims = await run(harness.store.listTaskBranchClaims(harness.scope));
    expect(claims.find(({ taskId }) => taskId === first.id)?.branchClaims).toEqual(["odt/first"]);
    expect(claims.find(({ taskId }) => taskId === second.id)?.branchClaims).toEqual(["feat/login"]);
    const candidates = await run(harness.store.listMergeCandidates(harness.scope));
    expect(candidates.find(({ id }) => id === second.id)?.branchClaims).toEqual(["feat/login"]);

    const owners = await run(
      harness.taskOwnership.listTaskDirectoriesForWorktreeOwnership({
        workspaces: [harness.scope],
      }),
    );
    expect(owners.find(({ taskId }) => taskId === second.id)?.branchClaims).toEqual(["feat/login"]);
  });

  test("a task delete removes its claims", async () => {
    const task = await createTask("Gone");
    await run(
      harness.store.claimTaskBranches({
        ...harness.scope,
        claims: [{ taskId: task.id, branchName: "feat/gone" }],
      }),
    );
    await run(harness.store.deleteTask({ ...harness.scope, taskId: task.id }));
    expect(await run(harness.store.listTaskBranchClaims(harness.scope))).toEqual([]);
  });

  test("a release removes the claims of deleted branches only", async () => {
    const task = await createTask("Kept");
    await run(
      harness.store.claimTaskBranches({
        ...harness.scope,
        claims: [
          { taskId: task.id, branchName: "feat/deleted" },
          { taskId: task.id, branchName: "feat/kept" },
        ],
      }),
    );
    await run(
      harness.store.releaseTaskBranchClaims({ ...harness.scope, branchNames: ["feat/deleted"] }),
    );
    expect(
      await run(harness.store.readTaskBranchClaims({ ...harness.scope, taskId: task.id })),
    ).toEqual(["feat/kept"]);
  });
});
