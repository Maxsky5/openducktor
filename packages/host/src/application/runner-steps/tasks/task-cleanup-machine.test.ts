import { describe, expect, test } from "bun:test";
import { Effect } from "effect";
import type { MachineGitPort } from "../../../ports/git-port";
import type { FilesystemPort } from "../../../ports/filesystem-port";
import type { MachineWorktreeFilePort } from "../../../ports/worktree-file-port";
import { createExistingPathsFilesystemTestDouble } from "../../../test-support/service-test-doubles";
import { createTaskBranchClaimsTestDouble } from "../../../test-support/task-store-test-double";
import {
  createBuildStartWorktreeFiles,
  createBuildSystemCommands,
  createDirectMergeGitPort,
  extendGitPort,
} from "../../tasks/test-support/task-workflow-harness";
import { createLocalTaskCleanup } from "./task-cleanup-machine";
import { createWorktreeHooks } from "./workflow-hooks";
import { createWorktreeLocations } from "../worktrees/worktree-locations";
import { createWorkspaceCheckoutsTestDouble } from "../../../test-support/runner-store-test-doubles";
import { createTestWorktreeBases } from "../../../test-support/worktree-bases";

// The runner steps of a merged close: the Git calls and path checks that the runner runs for
// `taskCleanup.findMergedCloseTarget` and `taskCleanup.removeMergedCloseState`.

type TestMachine = {
  calls: unknown[];
  gitPort: MachineGitPort;
  filesystem: FilesystemPort;
  worktreeFiles?: MachineWorktreeFilePort;
};

/** The task cleanup of a runner over the machine ports of a test. */
const cleanupOn = ({ calls, gitPort, filesystem, worktreeFiles }: TestMachine) =>
  createLocalTaskCleanup({
    gitPort,
    filesystem,
    worktreeFiles: worktreeFiles ?? createBuildStartWorktreeFiles(calls),
    worktreeHooks: createWorktreeHooks(createBuildSystemCommands(calls), "linux"),
    branchClaims: createTaskBranchClaimsTestDouble({
      release: ({ branchNames }) =>
        Effect.sync(() => {
          calls.push({ type: "releaseClaims", branchNames });
        }),
    }),
    // The runner has no checkout record of workspace `repo`, so it uses the default worktree base.
    locations: createWorktreeLocations({
      checkouts: createWorkspaceCheckoutsTestDouble(),
      bases: createTestWorktreeBases({
        defaultWorktreeBasePath: () => "/worktrees/repo",
        join: (...parts) => parts.join("/"),
      }),
      git: gitPort,
      filesystem,
    }),
  });

const taskWorktree = "/worktrees/repo/task-1";

/** Finds the worktree that a merged close removes. `sessionDirectories` is newest first. */
const findTarget = (machine: TestMachine, sessionDirectories: string[], repoPath = "/repo") =>
  Effect.runPromise(
    cleanupOn(machine)
      .findMergedCloseTarget({
        workspaceId: "repo",
        taskId: "task-1",
        repoPath,
        checkoutRepoPath: repoPath,
        sessionDirectories,
        sourceBranch: "odt/task-1",
      })
      .pipe(Effect.map(({ cleanupTarget }) => cleanupTarget)),
  );

/** Removes the worktree and the source branch of a merged close. */
const removeState = (
  machine: TestMachine,
  input: {
    worktreePath: string;
    repoPath?: string;
    beforeWorktreeRemoval?: string[];
    environment?: Record<string, string>;
  },
) =>
  cleanupOn(machine).removeMergedCloseState({
    workspaceId: "repo",
    repoPath: input.repoPath ?? "/repo",
    worktreePath: input.worktreePath,
    beforeWorktreeRemoval: input.beforeWorktreeRemoval ?? [],
    environment: input.environment,
    sourceBranch: "odt/task-1",
    targetBranch: "main",
  });

const sourceBranchAt = (repoPath: string) => ({
  [repoPath]: [{ name: "odt/task-1", isCurrent: false, isRemote: false }],
});

describe("merged close target", () => {
  test("selects the task worktree before newer sessions when it is on the source branch", async () => {
    const calls: unknown[] = [];
    const target = await findTarget(
      {
        calls,
        gitPort: createDirectMergeGitPort({
          calls,
          currentBranches: {
            [taskWorktree]: { name: "odt/task-1", detached: false },
            "/worktrees/repo/session-newer": { name: "odt/task-1", detached: false },
          },
        }),
        filesystem: createExistingPathsFilesystemTestDouble(
          new Set(["/repo", taskWorktree, "/worktrees/repo/session-newer"]),
        ),
      },
      ["/worktrees/repo/session-newer"],
    );

    expect(target).toBe(taskWorktree);
    expect(calls).toEqual([{ type: "currentBranch", workingDir: taskWorktree }]);
  });

  test("returns the newest missing candidate without probing Git", async () => {
    const calls: unknown[] = [];
    const target = await findTarget(
      {
        calls,
        gitPort: createDirectMergeGitPort({ calls }),
        filesystem: createExistingPathsFilesystemTestDouble(new Set()),
      },
      ["/worktrees/repo/session-new", "/worktrees/repo/session-old"],
    );

    expect(target).toBe("/worktrees/repo/session-new");
    expect(calls).toEqual([]);
  });

  test("skips a candidate at the repository root", async () => {
    const calls: unknown[] = [];
    const target = await findTarget(
      {
        calls,
        gitPort: createDirectMergeGitPort({
          calls,
          currentBranches: {
            "/repo": { name: "odt/task-1", detached: false },
            [taskWorktree]: { name: "odt/task-1", detached: false },
          },
        }),
        filesystem: createExistingPathsFilesystemTestDouble(new Set(["/repo", taskWorktree])),
      },
      ["/repo", taskWorktree],
    );

    expect(target).toBe(taskWorktree);
    expect(calls).toEqual([{ type: "currentBranch", workingDir: taskWorktree }]);
  });

  test.skipIf(process.platform === "win32")(
    "keeps distinct POSIX paths that contain backslashes",
    async () => {
      const calls: unknown[] = [];
      const posixWorktree = String.raw`/repo/a\b`;
      const target = await findTarget(
        {
          calls,
          gitPort: createDirectMergeGitPort({
            calls,
            currentBranches: { [posixWorktree]: { name: "odt/task-1", detached: false } },
          }),
          filesystem: createExistingPathsFilesystemTestDouble(new Set([posixWorktree])),
        },
        [posixWorktree],
        "/repo/a/b",
      );

      expect(target).toBe(posixWorktree);
      expect(calls).toEqual([{ type: "currentBranch", workingDir: posixWorktree }]);
    },
  );

  test("returns null when no candidate has the source branch checked out", async () => {
    const calls: unknown[] = [];
    const target = await findTarget(
      {
        calls,
        gitPort: createDirectMergeGitPort({
          calls,
          currentBranches: {
            "/worktrees/repo/detached": { detached: true },
            "/worktrees/repo/wrong-branch": { name: "odt/other-task", detached: false },
          },
        }),
        filesystem: createExistingPathsFilesystemTestDouble(
          new Set(["/worktrees/repo/detached", "/worktrees/repo/wrong-branch"]),
        ),
      },
      [" ", "/worktrees/repo/detached", "/worktrees/repo/wrong-branch"],
    );

    expect(target).toBeNull();
    expect(calls).toEqual([
      { type: "currentBranch", workingDir: "/worktrees/repo/detached" },
      { type: "currentBranch", workingDir: "/worktrees/repo/wrong-branch" },
    ]);
  });
});

describe("merged close state removal", () => {
  test("removes the worktree, force-deletes an unmerged source branch, and releases its claim", async () => {
    const calls: unknown[] = [];

    await Effect.runPromise(
      removeState(
        {
          calls,
          gitPort: createDirectMergeGitPort({
            calls,
            branches: sourceBranchAt("/repo"),
            ancestorResults: { "/repo|odt/task-1|main": false },
          }),
          filesystem: createExistingPathsFilesystemTestDouble(new Set(["/repo", taskWorktree])),
        },
        { worktreePath: taskWorktree },
      ),
    );

    expect(calls).toEqual([
      { type: "removeWorktree", repoPath: "/repo", worktreePath: taskWorktree, force: false },
      { type: "removePathIfPresent", path: taskWorktree },
      { type: "listBranches", workingDir: "/repo" },
      { type: "isAncestor", workingDir: "/repo", ancestor: "odt/task-1", descendant: "main" },
      { type: "deleteLocalBranch", repoPath: "/repo", branch: "odt/task-1", force: true },
      // A later branch of that name has no owner.
      { type: "releaseClaims", branchNames: ["odt/task-1"] },
    ]);
  });

  test("runs the before worktree removal script before it removes the worktree", async () => {
    const calls: unknown[] = [];

    await Effect.runPromise(
      removeState(
        {
          calls,
          gitPort: createDirectMergeGitPort({ calls, branches: sourceBranchAt("/repo") }),
          filesystem: createExistingPathsFilesystemTestDouble(new Set(["/repo", taskWorktree])),
        },
        {
          worktreePath: taskWorktree,
          beforeWorktreeRemoval: ["make clean"],
          environment: { MODE: "test" },
        },
      ),
    );

    expect(calls.slice(0, 2)).toMatchObject([
      { command: "make", args: ["clean"], options: { cwd: taskWorktree, env: { MODE: "test" } } },
      { type: "removeWorktree", repoPath: "/repo", worktreePath: taskWorktree },
    ]);
  });

  test("keeps the repository root when the worktree path names it", async () => {
    const calls: unknown[] = [];

    await Effect.runPromise(
      removeState(
        {
          calls,
          gitPort: createDirectMergeGitPort({
            calls,
            canonicalPaths: { "/repo/./task/..": "/repo" },
            branches: sourceBranchAt("/repo"),
          }),
          filesystem: createExistingPathsFilesystemTestDouble(
            new Set(["/repo", "/repo/./task/.."]),
          ),
        },
        { worktreePath: "/repo/./task/.." },
      ),
    );

    expect(calls).not.toContainEqual(expect.objectContaining({ type: "removeWorktree" }));
    expect(calls).toContainEqual({
      type: "deleteLocalBranch",
      repoPath: "/repo",
      branch: "odt/task-1",
      force: false,
    });
  });

  test("refuses a worktree symlink alias before calling Git", async () => {
    const calls: unknown[] = [];
    const targetPath = "/worktrees/repo/task-target";

    await expect(
      Effect.runPromise(
        removeState(
          {
            calls,
            gitPort: createDirectMergeGitPort({
              calls,
              canonicalPaths: { [taskWorktree]: targetPath },
            }),
            filesystem: {
              ...createExistingPathsFilesystemTestDouble(
                new Set(["/repo", taskWorktree, targetPath]),
              ),
              canonicalize: (path: string) =>
                Effect.succeed(path === taskWorktree ? targetPath : path),
            },
            worktreeFiles: {
              ...createBuildStartWorktreeFiles(calls),
              resolvePathWithinRoot: (_root, candidate) =>
                Effect.succeed({
                  canonicalPath: targetPath,
                  cleanupPath: candidate,
                  isSymlink: candidate === taskWorktree,
                  kind: "descendant",
                }),
            },
          },
          { worktreePath: taskWorktree },
        ),
      ),
    ).rejects.toThrow("outside managed roots");

    expect(calls).not.toContainEqual(expect.objectContaining({ type: "removeWorktree" }));
  });

  test.skipIf(process.platform === "win32")(
    "removes a distinct POSIX worktree whose path contains a backslash",
    async () => {
      const calls: unknown[] = [];
      const repoPath = "/repo/a/b";
      const worktreePath = String.raw`/repo/a\b`;
      const existingPaths = new Set([repoPath, worktreePath]);
      const baseGitPort = createDirectMergeGitPort({ calls, branches: sourceBranchAt(repoPath) });

      await Effect.runPromise(
        removeState(
          {
            calls,
            gitPort: extendGitPort(baseGitPort, {
              removeWorktree: (root, target, force) =>
                baseGitPort.removeWorktree(root, target, force).pipe(
                  Effect.tap(() =>
                    Effect.sync(() => {
                      existingPaths.delete(target);
                    }),
                  ),
                ),
            }),
            filesystem: createExistingPathsFilesystemTestDouble(existingPaths),
          },
          { worktreePath, repoPath },
        ),
      );

      expect(calls).toContainEqual({
        type: "removeWorktree",
        repoPath,
        worktreePath,
        force: false,
      });
    },
  );

  test("a failed worktree removal keeps the source branch", async () => {
    const calls: unknown[] = [];

    await expect(
      Effect.runPromise(
        removeState(
          {
            calls,
            gitPort: createDirectMergeGitPort({
              calls,
              branches: sourceBranchAt("/repo"),
              removeWorktreeErrors: {
                [`/repo|${taskWorktree}|false`]: new Error("git worktree remove failed"),
              },
            }),
            filesystem: createExistingPathsFilesystemTestDouble(new Set(["/repo", taskWorktree])),
          },
          { worktreePath: taskWorktree },
        ),
      ),
    ).rejects.toThrow("git worktree remove failed");

    expect(calls).not.toContainEqual(expect.objectContaining({ type: "deleteLocalBranch" }));
  });
});
