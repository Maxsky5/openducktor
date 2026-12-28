import type { SharedFilesTrustChange } from "@openducktor/contracts/runner-link";
import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { Effect } from "effect";
import { HostValidationError } from "../../../effect/host-errors";
import { createRunnerStoreFixture } from "./sqlite-runner-store-test-support";
import { createSqliteWorkspaceCheckouts } from "./sqlite-workspace-checkouts";

const run = <A, E>(effect: Effect.Effect<A, E>) => Effect.runPromise(effect);
const trust = { repoPath: "/repos/one", commandsDigest: "digest" };
const grant: SharedFilesTrustChange = { kind: "trust", commandsDigest: "digest" };
let fixture: Awaited<ReturnType<typeof createRunnerStoreFixture>>;
let checkouts: ReturnType<typeof createSqliteWorkspaceCheckouts>;

beforeEach(async () => {
  fixture = await createRunnerStoreFixture();
  checkouts = createSqliteWorkspaceCheckouts(fixture.store);
  await run(
    checkouts.create({ workspaceId: "one", repoPath: "/repos/one", worktreeBasePath: null }),
  );
  await run(
    checkouts.create({
      workspaceId: "two",
      repoPath: "/repos/two",
      worktreeBasePath: "/worktrees",
    }),
  );
});
afterEach(async () => {
  await fixture.cleanup();
});

describe("workspace checkouts", () => {
  test("lists, reads, and finds checkouts by folder", async () => {
    expect(await run(checkouts.list())).toEqual([
      { workspaceId: "one", repoPath: "/repos/one", worktreeBasePath: null },
      { workspaceId: "two", repoPath: "/repos/two", worktreeBasePath: "/worktrees" },
    ]);
    expect(await run(checkouts.read("two"))).toEqual({
      workspaceId: "two",
      repoPath: "/repos/two",
      worktreeBasePath: "/worktrees",
    });
    expect(await run(checkouts.read("missing"))).toBeNull();
    expect(await run(checkouts.findByRepoPath("/repos/one"))).toEqual([
      { workspaceId: "one", repoPath: "/repos/one", worktreeBasePath: null },
    ]);
    expect(await run(checkouts.findByRepoPath("/repos/none"))).toEqual([]);
  });

  test("creates an absent checkout and keeps an existing one", async () => {
    const created = { workspaceId: "three", repoPath: "/repos/three", worktreeBasePath: null };
    expect(await run(checkouts.create(created))).toEqual({ inserted: true });
    expect(await run(checkouts.read("three"))).toEqual(created);

    await run(checkouts.updateTrust("one", grant));
    expect(
      await run(
        checkouts.create({ workspaceId: "one", repoPath: "/repos/one", worktreeBasePath: "/w" }),
      ),
    ).toEqual({ inserted: false });
    expect(await run(checkouts.read("one"))).toEqual({
      workspaceId: "one",
      repoPath: "/repos/one",
      worktreeBasePath: null,
    });
    expect(await run(checkouts.readTrust("one"))).toEqual(trust);
  });

  test("refuses to create a checkout whose workspace ID has another folder", async () => {
    await run(checkouts.updateTrust("one", grant));

    const failure = await run(
      Effect.flip(
        checkouts.create({ workspaceId: "one", repoPath: "/repos/other", worktreeBasePath: null }),
      ),
    );

    expect(failure).toBeInstanceOf(HostValidationError);
    expect(failure.message).toBe(
      "Workspace ID one already belongs to /repos/one on this runner, so /repos/other cannot use it. Choose another workspace ID.",
    );
    expect(await run(checkouts.read("one"))).toEqual({
      workspaceId: "one",
      repoPath: "/repos/one",
      worktreeBasePath: null,
    });
    expect(await run(checkouts.readTrust("one"))).toEqual(trust);
    expect(await run(checkouts.findByRepoPath("/repos/other"))).toEqual([]);
  });

  test("keeps the pending removal worktree until it is cleared", async () => {
    expect(await run(checkouts.readPendingRemovalWorktree("two"))).toBeNull();
    await run(checkouts.setPendingRemovalWorktree("two", "/worktrees/two/task"));
    expect(await run(checkouts.readPendingRemovalWorktree("two"))).toBe("/worktrees/two/task");
    await run(checkouts.setPendingRemovalWorktree("two", null));
    expect(await run(checkouts.readPendingRemovalWorktree("two"))).toBeNull();
  });

  test("revokes the trust of a checkout", async () => {
    await run(checkouts.updateTrust("one", grant));
    await run(checkouts.updateTrust("one", { kind: "revoke" }));

    expect(await run(checkouts.readTrust("one"))).toBeNull();
  });

  test("forgets one checkout with its trust", async () => {
    await run(checkouts.updateTrust("one", grant));
    await run(checkouts.forget("one"));

    expect(await run(checkouts.read("one"))).toBeNull();
    expect(await run(checkouts.readTrust("one"))).toBeNull();
    expect((await run(checkouts.list())).map(({ workspaceId }) => workspaceId)).toEqual(["two"]);
  });
});
