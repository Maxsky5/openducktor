import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { Effect } from "effect";
import { createRunnerStoreFixture } from "./sqlite-runner-store-test-support";
import { createSqliteTaskBranchClaims } from "./sqlite-task-branch-claims";
import { createSqliteWorkspaceCheckouts } from "./sqlite-workspace-checkouts";

const run = <A, E>(effect: Effect.Effect<A, E>) => Effect.runPromise(effect);
const workspaceId = "fairnest";
let fixture: Awaited<ReturnType<typeof createRunnerStoreFixture>>;
let claims: ReturnType<typeof createSqliteTaskBranchClaims>;

beforeEach(async () => {
  fixture = await createRunnerStoreFixture();
  claims = createSqliteTaskBranchClaims(fixture.store);
  // A claim belongs to the checkout of its workspace.
  await run(
    createSqliteWorkspaceCheckouts(fixture.store).create({
      workspaceId,
      repoPath: "/repos/fairnest",
      worktreeBasePath: null,
    }),
  );
});
afterEach(async () => {
  await fixture.cleanup();
});

describe("task branch claims", () => {
  test("a new claim of a name moves it from the task that claimed it before", async () => {
    await run(
      claims.claim({
        workspaceId,
        claims: [
          { taskId: "first", branchName: "feat/login" },
          { taskId: "first", branchName: "odt/first" },
        ],
      }),
    );
    await run(
      claims.claim({ workspaceId, claims: [{ taskId: "second", branchName: "feat/login" }] }),
    );

    expect(await run(claims.list({ workspaceId }))).toEqual([
      { taskId: "first", branchClaims: ["odt/first"] },
      { taskId: "second", branchClaims: ["feat/login"] },
    ]);
    expect(await run(claims.readTask({ workspaceId, taskId: "second" }))).toEqual(["feat/login"]);
  });

  test("a claim of a workspace stays in that workspace", async () => {
    await run(
      createSqliteWorkspaceCheckouts(fixture.store).create({
        workspaceId: "other",
        repoPath: "/repos/other",
        worktreeBasePath: null,
      }),
    );
    await run(claims.claim({ workspaceId, claims: [{ taskId: "task", branchName: "feat/a" }] }));
    await run(
      claims.claim({ workspaceId: "other", claims: [{ taskId: "task", branchName: "feat/a" }] }),
    );
    await run(claims.release({ workspaceId: "other", branchNames: ["feat/a"] }));

    expect(await run(claims.list({ workspaceId }))).toEqual([
      { taskId: "task", branchClaims: ["feat/a"] },
    ]);
    expect(await run(claims.list({ workspaceId: "other" }))).toEqual([]);
  });

  test("a release removes the claims of deleted branches only", async () => {
    await run(
      claims.claim({
        workspaceId,
        claims: [
          { taskId: "kept", branchName: "feat/deleted" },
          { taskId: "kept", branchName: "feat/kept" },
        ],
      }),
    );
    await run(claims.release({ workspaceId, branchNames: ["feat/deleted"] }));
    await run(claims.release({ workspaceId, branchNames: [] }));

    expect(await run(claims.readTask({ workspaceId, taskId: "kept" }))).toEqual(["feat/kept"]);
  });

  test("forgetting the checkout removes its claims", async () => {
    await run(claims.claim({ workspaceId, claims: [{ taskId: "gone", branchName: "feat/gone" }] }));
    await run(createSqliteWorkspaceCheckouts(fixture.store).forget(workspaceId));

    expect(await run(claims.list({ workspaceId }))).toEqual([]);
  });
});
