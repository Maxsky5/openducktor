import { beforeEach, describe, expect, test } from "bun:test";
import { Effect } from "effect";
import { HostOperationError } from "../../../effect/host-errors";
import type { MachineGitPort } from "../../../ports/git-port";
import type { RunnerTaskBranchClaimsPort } from "../../../ports/task-branch-claims-port";
import { createTaskBranchClaimsTestDouble } from "../../../test-support/task-store-test-double";
import {
  claimBranchesUnderPrefix,
  createTaskBranch,
  deleteTaskBranch,
  deleteTaskBranchInGit,
  restoreTaskBranch,
  TaskBranchClaimError,
} from "./task-branch-claims";

const run = <A, E>(effect: Effect.Effect<A, E>) => Effect.runPromise(effect);
const workspaceId = "repo";
const repoPath = "/repo";
const taskId = "task-1";
let branchClaims: RunnerTaskBranchClaimsPort;

/** The branch claims of the runner store, in memory: each branch has one owner. */
const createBranchClaims = (): RunnerTaskBranchClaimsPort => {
  const owners = new Map<string, string>();
  return createTaskBranchClaimsTestDouble({
    claim: ({ claims }) =>
      Effect.sync(() => {
        for (const claim of claims) owners.set(claim.branchName, claim.taskId);
      }),
    release: ({ branchNames }) =>
      Effect.sync(() => {
        for (const branchName of branchNames) owners.delete(branchName);
      }),
    readTask: ({ taskId: owner }) =>
      Effect.sync(() =>
        [...owners].flatMap(([branch, task]) => (task === owner ? [branch] : [])).sort(),
      ),
  });
};

beforeEach(() => {
  branchClaims = createBranchClaims();
});

const gitFailure = new HostOperationError({ operation: "test.git", message: "git failed" });

/** A Git port whose branch calls succeed, or all fail with `gitFailure`. */
const gitPort = (fails: boolean) => {
  const result = fails ? Effect.fail(gitFailure) : Effect.void;
  return {
    createWorktree: () => result,
    deleteLocalBranch: (_repoPath, name, _force, onDeleting) =>
      fails ? result : Effect.sync(() => onDeleting?.({ name, oid: "c0ffee" })),
    restoreDeletedBranch: () => result,
    listBranches: () =>
      Effect.succeed([
        { name: `odt/${taskId}-login`, isCurrent: false, isRemote: false },
        { name: `origin/odt/${taskId}`, isCurrent: false, isRemote: true },
        { name: `odt/${taskId}x`, isCurrent: false, isRemote: false },
        { name: "main", isCurrent: true, isRemote: false },
      ]),
  } satisfies Pick<
    MachineGitPort,
    "createWorktree" | "deleteLocalBranch" | "restoreDeletedBranch" | "listBranches"
  >;
};
const ports = (fails = false) => ({ gitPort: gitPort(fails), branchClaims });
const branchScope = { workspaceId, repoPath };
const claimsOfTask = () => run(branchClaims.readTask({ workspaceId, taskId }));
const claim = (branchName: string) =>
  run(branchClaims.claim({ workspaceId, claims: [{ taskId, branchName }] }));
const create = (fails = false) =>
  createTaskBranch(
    ports(fails),
    { ...branchScope, taskId },
    { branch: "feat/login", worktreePath: "/worktrees/login", startPoint: "main" },
  );

describe("task branch claims", () => {
  test("a created branch is claimed, and a failed create claims nothing", async () => {
    expect(await run(Effect.flip(create(true)))).toBe(gitFailure);
    expect(await claimsOfTask()).toEqual([]);
    await run(create());
    expect(await claimsOfTask()).toEqual(["feat/login"]);
  });

  test("a failed claim after the Git create says that Git created the branch", async () => {
    const storeFailure = new HostOperationError({ operation: "test.store", message: "store" });
    const failure = await run(
      Effect.flip(
        createTaskBranch(
          {
            gitPort: gitPort(false),
            branchClaims: { claim: () => Effect.fail(storeFailure) },
          },
          { ...branchScope, taskId },
          { branch: "feat/login", worktreePath: "/worktrees/login", startPoint: "main" },
        ),
      ),
    );
    expect(failure).toBeInstanceOf(TaskBranchClaimError);
    expect(failure).toMatchObject({ branchName: "feat/login", cause: storeFailure });
  });

  test("a deleted branch loses its claim, and a failed delete keeps it", async () => {
    await claim("feat/login");
    const failure = await run(
      Effect.flip(deleteTaskBranch(ports(true), branchScope, "feat/login", { force: true })),
    );
    expect(failure).toBe(gitFailure);
    expect(await claimsOfTask()).toEqual(["feat/login"]);

    await run(deleteTaskBranch(ports(), branchScope, "feat/login", { force: true }));
    expect(await claimsOfTask()).toEqual([]);
  });

  test("a Git delete returns the tip only when the caller keeps it, and keeps the claim", async () => {
    await claim("feat/login");
    const { gitPort: git } = ports();
    expect(
      await run(
        deleteTaskBranchInGit(git, repoPath, "feat/login", {
          force: true,
          keepTip: true,
        }),
      ),
    ).toEqual({ name: "feat/login", oid: "c0ffee" });
    expect(
      await run(
        deleteTaskBranchInGit(git, repoPath, "feat/login", {
          force: true,
          keepTip: false,
        }),
      ),
    ).toBeNull();
    expect(await claimsOfTask()).toEqual(["feat/login"]);
  });

  test("a restored branch is claimed again, and a failed restore claims nothing", async () => {
    const branch = { name: "feat/login", oid: "c0ffee" };
    const scope = { ...branchScope, taskId };
    expect(await run(Effect.flip(restoreTaskBranch(ports(true), scope, branch)))).toBe(gitFailure);
    expect(await claimsOfTask()).toEqual([]);
    await run(restoreTaskBranch(ports(), scope, branch));
    expect(await claimsOfTask()).toEqual(["feat/login"]);
  });

  test("the task claims its local branches under the prefix only", async () => {
    await run(
      claimBranchesUnderPrefix(ports(), {
        ...branchScope,
        taskIds: [taskId],
        branchPrefix: "odt",
      }),
    );
    expect(await claimsOfTask()).toEqual([`odt/${taskId}-login`]);
  });
});
