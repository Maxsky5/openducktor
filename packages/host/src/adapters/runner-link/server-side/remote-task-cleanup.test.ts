import { afterEach, describe, expect, test } from "bun:test";
import type { GitBranch } from "@openducktor/contracts";
import { Effect } from "effect";
import { HostOperationError } from "../../../effect/host-errors";
import type { RunnerCoreLink } from "../../../test-support/runner-core-link";
import type { MachineGitPort } from "../../../ports/git-port";
import type { RunnerTaskBranchClaimsPort } from "../../../ports/task-branch-claims-port";
import type { MachineWorktreeFilePort } from "../../../ports/worktree-file-port";
import { openRunnerCoreLink } from "../../../test-support/runner-core-link";
import {
  createRunnerStoreTestPorts,
  createWorkspaceCheckoutsTestDouble,
} from "../../../test-support/runner-store-test-doubles";
import { createMachinePathsTestDouble } from "../../../test-support/worktree-bases";
import {
  createFilesystemPortTestDouble,
  readCheckoutDirectory,
  createGitPortTestDouble,
  createWorktreeFilePortTestDouble,
} from "../../../test-support/service-test-doubles";
import { createTaskBranchClaimsTestDouble } from "../../../test-support/task-store-test-double";
import { createRemoteTaskCleanup } from "./remote-task-cleanup";

const links: RunnerCoreLink[] = [];

afterEach(() => {
  for (const link of links.splice(0)) link.close();
});

const repoPath = "/repo";
const base = "/worktrees/workspace-1";
const taskWorktree = `${base}/task-1`;

/** The machine paths of the test runner: `/worktrees/<workspace>` by default. */
const runnerPaths = createMachinePathsTestDouble({
  defaultWorktreeBasePath: (workspaceId) => `/worktrees/${workspaceId}`,
  resolveConfiguredPath: (path) => path,
  join: (...parts) => parts.join("/").replaceAll(/\/+/g, "/"),
});

/** Path checks over a set of existing paths. A removal drops its path from the set. */
const machinePaths = (existing: Set<string>) =>
  createFilesystemPortTestDouble({
    exists: (path: string) => Effect.succeed(existing.has(path)),
    readDirectory: readCheckoutDirectory,
    canonicalize: (path: string) => Effect.succeed(path),
    join: (...parts: string[]) => parts.join("/"),
  });

const machineGit = (existing: Set<string>, overrides: Partial<MachineGitPort> = {}) =>
  createGitPortTestDouble({
    canonicalizePath: (path: string) => Effect.succeed(path),
    readCheckout: (path: string) =>
      Effect.succeed(existing.has(path) ? { root: path, commonDirectory: "/repo/.git" } : null),
    isRegisteredWorktree: () => Effect.succeed(true),
    removeWorktree: (_repoPath: string, worktreePath: string) =>
      Effect.sync(() => {
        existing.delete(worktreePath);
      }),
    ...overrides,
  });

const machineFiles = (overrides: Partial<MachineWorktreeFilePort> = {}) =>
  createWorktreeFilePortTestDouble({
    resolveWorktreePath: (_repoPath: string, worktreePath: string) => worktreePath,
    resolvePathWithinRoot: (root: string, candidate: string) =>
      Effect.succeed({
        canonicalPath: candidate,
        cleanupPath: candidate,
        isSymlink: false,
        kind: candidate.startsWith(`${root}/`) ? ("descendant" as const) : ("outside" as const),
      }),
    pathIsWithinRoot: (root: string, candidate: string) =>
      Effect.succeed(candidate === root || candidate.startsWith(`${root}/`)),
    removePathIfPresent: () => Effect.void,
    resolveWorktreeRemovalPath: (path: string) =>
      Effect.succeed(path.replace("/aliases/", "/worktrees/")),
    ...overrides,
  });

const remoteCleanup = async ({
  existing,
  git = {},
  files = {},
  branchClaims = createTaskBranchClaimsTestDouble(),
}: {
  existing: Set<string>;
  git?: Partial<MachineGitPort>;
  files?: Partial<MachineWorktreeFilePort>;
  branchClaims?: RunnerTaskBranchClaimsPort;
}) => {
  const link = await openRunnerCoreLink({
    git: machineGit(existing, git),
    filesystem: machinePaths(existing),
    worktreeFiles: machineFiles(files),
    paths: runnerPaths,
    store: createRunnerStoreTestPorts({
      taskBranchClaims: branchClaims,
      checkouts: createWorkspaceCheckoutsTestDouble([
        { workspaceId: "workspace-1", repoPath, worktreeBasePath: null },
      ]),
    }),
  });
  links.push(link);
  return createRemoteTaskCleanup(link.runner);
};

const branch = (name: string, worktreePath?: string): GitBranch => {
  const local: GitBranch = { name, isCurrent: false, isRemote: false };
  if (worktreePath !== undefined) local.worktreePath = worktreePath;
  return local;
};

const inspectClose = {
  workspaceId: "workspace-1",
  taskId: "task-1",
  checkoutRepoPath: repoPath,
  worktrees: { kind: "close" as const, sessionDirectories: [taskWorktree, "/missing/session"] },
  branchPrefix: "odt",
  targetBranch: "main",
};

describe("remote task cleanup", () => {
  test("reads the targets of a close with the claimed branches of the task", async () => {
    const cleanup = await remoteCleanup({
      existing: new Set([repoPath, base, taskWorktree]),
      git: {
        listBranches: () =>
          Effect.succeed([
            branch("main", repoPath),
            branch("odt/task-1", taskWorktree),
            branch("claimed"),
            branch("other"),
          ]),
      },
      branchClaims: createTaskBranchClaimsTestDouble({
        readTask: () => Effect.succeed(["claimed"]),
      }),
    });

    expect(await Effect.runPromise(cleanup.inspect(inspectClose))).toEqual({
      repoPath,
      worktreePaths: [taskWorktree, "/missing/session"],
      relatedBranches: [
        { name: "odt/task-1", worktreePath: taskWorktree },
        { name: "claimed", worktreePath: null },
      ],
    });
  });

  test("reports each removed worktree, and the Git removal of a worktree whose cleanup failed", async () => {
    const existing = new Set([repoPath, base, taskWorktree, `${base}/task-1-qa`]);
    const cleanup = await remoteCleanup({
      existing,
      files: {
        removePathIfPresent: (path: string) =>
          path === `${base}/task-1-qa`
            ? Effect.fail(new HostOperationError({ operation: "rm", message: "EBUSY" }))
            : Effect.void,
      },
    });
    const events: string[] = [];

    const error = await Effect.runPromise(
      Effect.flip(
        cleanup.removeWorktrees(
          {
            workspaceId: "workspace-1",
            repoPath,
            worktreePaths: [taskWorktree, `${base}/missing`, `${base}/task-1-qa`],
            force: true,
            beforeWorktreeRemoval: [],
            operation: "task_close",
          },
          {
            onGitRemoved: (path) => events.push(`git:${path}`),
            onFinished: (path, removed) => events.push(`finished:${path}:${removed}`),
          },
        ),
      ),
    );

    expect(error.message).toContain(`filesystem path cleanup incomplete for ${base}/task-1-qa`);
    expect(events).toEqual([
      `git:${taskWorktree}`,
      `finished:${taskWorktree}:true`,
      `git:${base}/missing`,
      `finished:${base}/missing:true`,
      `git:${base}/task-1-qa`,
    ]);
  });

  test("reports each deleted branch with its tip, and releases the claims of the deleted ones", async () => {
    const released: string[][] = [];
    const cleanup = await remoteCleanup({
      existing: new Set([repoPath]),
      git: {
        deleteLocalBranch: (_repoPath, branchName, _force, onDeleting) =>
          branchName === "odt/broken"
            ? Effect.fail(new HostOperationError({ operation: "git", message: "locked" }))
            : Effect.sync(() => onDeleting?.({ name: branchName, oid: `oid-${branchName}` })),
      },
      branchClaims: createTaskBranchClaimsTestDouble({
        release: ({ branchNames }) => Effect.sync(() => released.push([...branchNames])),
      }),
    });
    const deleted: unknown[] = [];

    const error = await Effect.runPromise(
      Effect.flip(
        cleanup.deleteBranches(
          {
            workspaceId: "workspace-1",
            repoPath,
            branchNames: ["odt/task-1", "odt/broken", "odt/task-1-qa"],
            keepTips: true,
          },
          (branchDeletion) => deleted.push(branchDeletion),
        ),
      ),
    );

    expect(error).toBeInstanceOf(HostOperationError);
    expect(error.message).toBe(
      "locked OpenDucktor removed the task worktrees, so a retry may not find the branches odt/broken odt/task-1-qa. Delete them with git branch -D odt/broken odt/task-1-qa.",
    );
    expect(deleted).toEqual([
      { name: "odt/task-1", tip: { name: "odt/task-1", oid: "oid-odt/task-1" } },
    ]);
    expect(released).toEqual([["odt/task-1"]]);
  });

  test("resolves the paths and the task worktrees of an owner read", async () => {
    const cleanup = await remoteCleanup({
      existing: new Set([taskWorktree]),
    });

    expect(
      await Effect.runPromise(
        cleanup.resolveOwnerPaths({
          sourcePaths: [taskWorktree, `${base}/gone`],
          ownerPaths: ["/aliases/workspace-1/task-1", "/elsewhere"],
          taskWorktrees: [{ workspaceId: "workspace-1", taskId: "task-2" }],
          missingSources: "drop",
        }),
      ),
    ).toEqual({
      sourcePaths: [taskWorktree],
      ownerPaths: [
        ["/aliases/workspace-1/task-1", taskWorktree],
        ["/elsewhere", "/elsewhere"],
        [`${base}/task-2`, `${base}/task-2`],
      ],
      taskWorktrees: [
        { workspaceId: "workspace-1", taskId: "task-2", worktreePath: `${base}/task-2` },
      ],
    });
  });

  test("restores the deleted branches of a failed completion and claims them again", async () => {
    const restored: string[] = [];
    const claimed: string[] = [];
    const cleanup = await remoteCleanup({
      existing: new Set([repoPath]),
      git: {
        restoreDeletedBranch: (_repoPath, branch) =>
          Effect.sync(() => {
            restored.push(branch.name);
          }),
      },
      branchClaims: createTaskBranchClaimsTestDouble({
        claim: ({ claims }) =>
          Effect.sync(() => {
            claimed.push(...claims.map(({ branchName }) => branchName));
          }),
      }),
    });

    const unrestored = await Effect.runPromise(
      cleanup.restoreBranches({
        workspaceId: "workspace-1",
        taskId: "task-1",
        repoPath,
        branches: [
          { name: "odt/task-1", oid: "b".repeat(40) },
          { name: "odt/task-1-retry", oid: "c".repeat(40) },
        ],
      }),
    );

    expect(unrestored).toEqual([]);
    expect(restored).toEqual(["odt/task-1", "odt/task-1-retry"]);
    expect(claimed).toEqual(["odt/task-1", "odt/task-1-retry"]);
  });
});
