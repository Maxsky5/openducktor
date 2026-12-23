import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { existsSync } from "node:fs";
import { mkdir, mkdtemp, realpath, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Effect } from "effect";
import { createFilesystemAdapter } from "../../../adapters/filesystem/filesystem-adapter";
import { createWorktreeFileAdapter } from "../../../adapters/filesystem/worktree-file-adapter";
import { createGitCliAdapter } from "../../../adapters/git/git-cli-adapter";
import {
  addGitWorktree,
  gitFixtureCommand,
  gitFixtureEnv,
  initGitRepository,
} from "../../../test-support/git-repository-fixture";
import { createTaskBranchClaimsTestDouble } from "../../../test-support/task-store-test-double";
import { removeTestDirectory } from "../../../test-support/temp-directory";
import { createTestWorktreeLocations } from "../../../test-support/worktree-bases";
import { createBuildSystemCommands } from "../../tasks/test-support/task-workflow-harness";
import { createLocalTaskCleanup } from "./task-cleanup-machine";
import { createWorktreeHooks } from "./workflow-hooks";

// A worktree removal can fail after Git drops the worktree, which leaves its directory. These tests
// run the cleanup over real Git, because Git decides if the directory is still a worktree.

const workspace = { workspaceId: "workspace-1", taskId: "task-1" };
const git = createGitCliAdapter({
  readEnv: () => gitFixtureEnv,
  resolveCommand: () => Effect.succeed(gitFixtureCommand),
});
const filesystem = createFilesystemAdapter();

let root: string;
let repoPath: string;
let worktreePath: string;
let hookCalls: unknown[];

beforeEach(async () => {
  root = await realpath(await mkdtemp(join(tmpdir(), "odt-cleanup-leftover-")));
  repoPath = join(root, "repo");
  worktreePath = join(root, "worktrees", "task-1");
  hookCalls = [];
  await Promise.all([mkdir(repoPath), mkdir(join(root, "worktrees"))]);
  initGitRepository(repoPath, "main");
  addGitWorktree(repoPath, worktreePath, "odt/task-1");
});

afterEach(() => removeTestDirectory(root));

/** Leaves the task worktree as a removal that failed after Git dropped it. */
const leaveDirectory = async () => {
  await Effect.runPromise(git.removeWorktree(repoPath, worktreePath, true));
  await mkdir(worktreePath);
};

const createCleanup = () =>
  createLocalTaskCleanup({
    gitPort: git,
    filesystem,
    worktreeFiles: createWorktreeFileAdapter(),
    worktreeHooks: createWorktreeHooks(createBuildSystemCommands(hookCalls)),
    branchClaims: createTaskBranchClaimsTestDouble(),
    locations: createTestWorktreeLocations({
      paths: { defaultWorktreeBasePath: () => join(root, "worktrees"), join },
      git,
      filesystem,
    }),
  });

type Worktrees = Parameters<ReturnType<typeof createCleanup>["inspect"]>[0]["worktrees"];

const inspect = (worktrees: Worktrees) =>
  createCleanup().inspect({
    ...workspace,
    checkoutRepoPath: repoPath,
    worktrees,
    branchPrefix: "odt",
    targetBranch: "main",
  });

const inspectionError = async (worktrees: Worktrees) =>
  (await Effect.runPromise(Effect.flip(inspect(worktrees)))).message;

const removeMergedCloseState = () =>
  createCleanup().removeMergedCloseState({
    workspaceId: workspace.workspaceId,
    repoPath,
    worktreePath,
    beforeWorktreeRemoval: [],
    sourceBranch: "odt/task-1",
    targetBranch: "main",
  });

const managedWorktrees = (operationLabel: "delete" | "reset task"): Worktrees => ({
  kind: "managed",
  operationLabel,
  sessionDirectories: [worktreePath],
});

describe("task cleanup after an incomplete worktree removal", () => {
  test.each([
    {
      operation: "task_close" as const,
      worktrees: (): Worktrees => ({ kind: "close", sessionDirectories: [worktreePath] }),
    },
    { operation: "task_delete" as const, worktrees: () => managedWorktrees("delete") },
    {
      operation: "task_reset" as const,
      worktrees: () => managedWorktrees("reset task"),
    },
  ])("$operation removes the empty directory", async ({ operation, worktrees }) => {
    await leaveDirectory();

    const { worktreePaths, relatedBranches } = await Effect.runPromise(inspect(worktrees()));
    expect(worktreePaths).toEqual([worktreePath]);
    expect(relatedBranches).toEqual([{ name: "odt/task-1", worktreePath: null }]);

    await Effect.runPromise(
      createCleanup().removeWorktrees(
        {
          ...workspace,
          repoPath,
          worktreePaths,
          force: true,
          beforeWorktreeRemoval: ["make clean"],
          operation,
        },
        { onGitRemoved: () => {}, onFinished: () => {} },
      ),
    );

    expect(existsSync(worktreePath)).toBe(false);
    // The script ran before the removal that failed.
    expect(hookCalls).toEqual([]);
  });

  test("a merged close removes the empty directory and the source branch", async () => {
    await leaveDirectory();
    const cleanup = createCleanup();

    const target = await Effect.runPromise(
      cleanup.findMergedCloseTarget({
        ...workspace,
        repoPath,
        checkoutRepoPath: repoPath,
        sessionDirectories: [],
        sourceBranch: "odt/task-1",
      }),
    );
    expect(target).toEqual({ cleanupTarget: worktreePath, removesTarget: true });

    await Effect.runPromise(removeMergedCloseState());

    expect(existsSync(worktreePath)).toBe(false);
    const branches = await Effect.runPromise(git.listBranches(repoPath));
    expect(branches.map(({ name }) => name)).toEqual(["main"]);
  });

  test("a merged close keeps a worktree with uncommitted files", async () => {
    await writeFile(join(worktreePath, "notes.txt"), "keep");

    const error = await Effect.runPromise(Effect.flip(removeMergedCloseState()));

    expect(error.message).toContain("contains modified or untracked files");
    expect(existsSync(join(worktreePath, "notes.txt"))).toBe(true);
  });

  test("accepts a session directory that is an alias of the task worktree", async () => {
    await leaveDirectory();
    const alias = join(root, "worktrees-alias");
    await symlink(join(root, "worktrees"), alias, "junction");

    for (const kind of ["close", "managed"] as const) {
      const sessionDirectories = [join(alias, "task-1")];
      const { worktreePaths } = await Effect.runPromise(
        inspect(
          kind === "close"
            ? { kind, sessionDirectories }
            : { kind, operationLabel: "delete", sessionDirectories },
        ),
      );
      expect(worktreePaths).toEqual([worktreePath]);
    }
  });

  test("Reset Implementation refuses the empty directory, because it keeps the worktree", async () => {
    await leaveDirectory();

    const error = await Effect.runPromise(
      Effect.flip(
        createCleanup().previewRemovedWorktrees({
          workspaceId: workspace.workspaceId,
          repoPath,
          removal: {
            kind: "reset_implementation",
            tasks: [{ ...workspace, resetRoles: ["build"], sessions: [] }],
          },
        }),
      ),
    );

    expect(error.message).toContain("Cannot reset implementation task task-1");
    expect(existsSync(worktreePath)).toBe(true);
  });

  test("refuses a directory with files and tells the user what to do", async () => {
    await leaveDirectory();
    await writeFile(join(worktreePath, "notes.txt"), "keep");

    expect(await inspectionError(managedWorktrees("delete"))).toContain(
      "is not a Git worktree owned by the repository. Move or delete this folder, then try again.",
    );
    expect(existsSync(join(worktreePath, "notes.txt"))).toBe(true);
  });

  test("refuses an empty directory that Git still lists as a worktree", async () => {
    await rm(worktreePath, { recursive: true });
    await mkdir(worktreePath);

    expect(await inspectionError(managedWorktrees("delete"))).toContain("is not a Git worktree");
  });

  test("refuses an empty session directory outside the task worktree", async () => {
    const outside = join(root, "outside");
    await mkdir(outside);

    expect(
      await inspectionError({ kind: "close", sessionDirectories: [worktreePath, outside] }),
    ).toContain(`${outside} is not a Git worktree`);
  });
});
