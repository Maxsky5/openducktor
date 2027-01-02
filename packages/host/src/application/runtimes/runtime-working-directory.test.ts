import { createSessionFoldersTestDouble } from "../../test-support/session-folders";
import { expect, test } from "bun:test";
import { mkdir, mkdtemp, realpath, rm, symlink } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { type AgentSessionScope } from "@openducktor/contracts";
import { Effect } from "effect";
import { createGitCliAdapter } from "../../adapters/git/git-cli-adapter";
import {
  hasNestedNodeErrorCode,
  HostOperationError,
  HostValidationError,
  toHostOperationError,
} from "../../effect/host-errors";
import {
  createGitPortTestDouble,
  createWorkspaceSettingsServiceTestDouble,
} from "../../test-support/service-test-doubles";
import {
  addGitWorktree,
  gitFixtureEnv,
  initGitRepository,
} from "../../test-support/git-repository-fixture";
import { removeTestDirectory } from "../../test-support/temp-directory";
import { requireRuntimeWorkingDirectory } from "./runtime-working-directory";
import {
  requireManagedHistoryDirectory,
  type RuntimeHistoryWorkingDirectoryDependencies,
} from "./runtime-history-working-directory";
import { repoConfigFixture } from "../../test-support/repo-config-fixture";
import { TEST_RUNNER_ID } from "../../test-support/runner-id";
import { createTestWorktreeBases } from "../../test-support/worktree-bases";

const canonicalizePath = (inputPath: string) =>
  Effect.tryPromise({
    try: () => realpath(inputPath),
    catch: (cause) => toHostOperationError(cause, "test.canonicalizePath"),
  });

test("checks real legacy directories when the workspace base is absent and rejects symlink escapes", async () => {
  const temporaryDirectory = await mkdtemp(join(tmpdir(), "odt-runtime-directory-"));
  try {
    const root = await realpath(temporaryDirectory);
    const repoPath = join(root, "repo");
    const legacyBase = join(root, "legacy");
    const workingDirectory = join(legacyBase, "task");
    const outsideDirectory = join(root, "outside");
    await Promise.all([
      mkdir(repoPath),
      mkdir(workingDirectory, { recursive: true }),
      mkdir(outsideDirectory),
    ]);
    const escapedDirectory = join(workingDirectory, "escape");
    await symlink(outsideDirectory, escapedDirectory, "junction");
    const dependenciesFor = (checkoutPath: string) => ({
      gitPort: createGitPortTestDouble({ readCheckout: () => Effect.succeed(null) }),
      filesystem: { canonicalize: canonicalizePath },
      worktreeBases: createTestWorktreeBases({
        defaultWorktreeBasePath: () => join(root, "missing-workspace-base"),
        defaultRepoWorktreeBasePath: () => legacyBase,
      }),
      sessionFolders: createSessionFoldersTestDouble(),
      workspaceSettingsService: createWorkspaceSettingsServiceTestDouble({
        getLocalRepoConfig: () =>
          Effect.succeed(
            repoConfigFixture({
              workspaceId: "workspace",
              workspaceName: "Workspace",
              checkouts: [{ runnerId: TEST_RUNNER_ID, checkout: { repoPath: checkoutPath } }],
            }),
          ),
      }),
    });
    const dependencies = dependenciesFor(repoPath);
    const workspace = { runnerId: TEST_RUNNER_ID, workspaceId: "workspace" };

    await Effect.runPromise(
      requireRuntimeWorkingDirectory(dependencies, { ...workspace, workingDirectory }),
    );
    const escapeError = await Effect.runPromise(
      Effect.flip(
        requireRuntimeWorkingDirectory(dependencies, {
          ...workspace,
          workingDirectory: escapedDirectory,
        }),
      ),
    );
    expect(escapeError).toBeInstanceOf(HostValidationError);
    const missingDirectoryError = await Effect.runPromise(
      Effect.flip(
        requireRuntimeWorkingDirectory(dependencies, {
          ...workspace,
          workingDirectory: join(legacyBase, "missing-task"),
        }),
      ),
    );
    expect(hasNestedNodeErrorCode(missingDirectoryError, "ENOENT")).toBe(true);

    const missingRepoError = await Effect.runPromise(
      Effect.flip(
        requireRuntimeWorkingDirectory(dependenciesFor(join(root, "missing-repo")), {
          ...workspace,
          workingDirectory,
        }),
      ),
    );
    expect(hasNestedNodeErrorCode(missingRepoError, "ENOENT")).toBe(true);

    await rm(legacyBase, { recursive: true });
    const outsideError = await Effect.runPromise(
      Effect.flip(
        requireRuntimeWorkingDirectory(dependencies, {
          ...workspace,
          workingDirectory: outsideDirectory,
        }),
      ),
    );
    expect(outsideError).toBeInstanceOf(HostValidationError);
  } finally {
    await rm(temporaryDirectory, { recursive: true, force: true });
  }
});

// Real Git repositories and worktrees spawn many processes on Windows.
test("accepts registered worktrees outside the managed worktree roots", async () => {
  const temporaryDirectory = await mkdtemp(join(tmpdir(), "odt-runtime-directory-"));
  try {
    const root = await realpath(temporaryDirectory);
    const repoPath = join(root, "repo");
    const externalWorktree = join(root, "external", "feature");
    const externalWorktreeAlias = join(root, "feature-alias");
    const otherRepository = join(root, "external", "other");
    await Promise.all([mkdir(repoPath), mkdir(otherRepository, { recursive: true })]);
    initGitRepository(repoPath);
    initGitRepository(otherRepository);
    addGitWorktree(repoPath, externalWorktree, "feature");
    await symlink(externalWorktree, externalWorktreeAlias, "junction");
    const dependencies = {
      gitPort: createGitCliAdapter({
        readEnv: () => gitFixtureEnv,
        resolveCommand: () => Effect.succeed("git"),
      }),
      filesystem: { canonicalize: canonicalizePath },
      worktreeBases: createTestWorktreeBases({
        defaultWorktreeBasePath: () => join(root, "managed"),
        defaultRepoWorktreeBasePath: () => join(root, "legacy"),
      }),
      sessionFolders: createSessionFoldersTestDouble(),
      workspaceSettingsService: createWorkspaceSettingsServiceTestDouble({
        getLocalRepoConfig: () =>
          Effect.succeed(
            repoConfigFixture({
              workspaceId: "workspace",
              workspaceName: "Workspace",
              checkouts: [{ runnerId: TEST_RUNNER_ID, checkout: { repoPath } }],
            }),
          ),
      }),
    };
    const workspace = { runnerId: TEST_RUNNER_ID, workspaceId: "workspace" };

    await Effect.runPromise(
      requireRuntimeWorkingDirectory(dependencies, {
        ...workspace,
        workingDirectory: externalWorktreeAlias,
      }),
    );
    const otherRepositoryError = await Effect.runPromise(
      Effect.flip(
        requireRuntimeWorkingDirectory(dependencies, {
          ...workspace,
          workingDirectory: otherRepository,
        }),
      ),
    );
    expect(otherRepositoryError).toBeInstanceOf(HostValidationError);
  } finally {
    await removeTestDirectory(temporaryDirectory);
  }
}, 15_000);

for (const base of ["/workspace", "/legacy"]) {
  test(`preserves EACCES from allowed base ${base}`, async () => {
    const failure = new HostOperationError({
      operation: "filesystem.canonicalize",
      message: `Cannot resolve ${base}`,
      cause: Object.assign(new Error("EACCES"), { code: "EACCES" }),
    });
    const paths: string[] = [];
    const error = await Effect.runPromise(
      Effect.flip(
        requireRuntimeWorkingDirectory(
          {
            gitPort: createGitPortTestDouble({}),
            filesystem: {
              canonicalize: (path) => {
                paths.push(path);
                return path === base ? Effect.fail(failure) : Effect.succeed(path);
              },
            },
            worktreeBases: createTestWorktreeBases({
              defaultWorktreeBasePath: () => "/workspace",
              defaultRepoWorktreeBasePath: () => "/legacy",
            }),
            sessionFolders: createSessionFoldersTestDouble(),
            workspaceSettingsService: createWorkspaceSettingsServiceTestDouble({
              getLocalRepoConfig: () =>
                Effect.succeed(
                  repoConfigFixture({
                    workspaceId: "workspace",
                    workspaceName: "Workspace",
                  }),
                ),
            }),
          },
          {
            runnerId: TEST_RUNNER_ID,
            workspaceId: "workspace",
            workingDirectory: "/legacy/task",
          },
        ),
      ),
    );
    expect(error).toBe(failure);
    expect(paths).toEqual(
      base === "/workspace"
        ? ["/repo", "/legacy/task", "/workspace"]
        : ["/repo", "/legacy/task", "/workspace", "/legacy"],
    );
  });
}

test.each(["workflow", "repository"] as const)(
  "uses the selected %s workspace for live and recorded directories",
  async (kind) => {
    const sessionScope: AgentSessionScope =
      kind === "workflow"
        ? { kind, workspaceId: "selected", taskId: "task", role: "build" }
        : { kind, workspaceId: "selected" };
    const dependencies: RuntimeHistoryWorkingDirectoryDependencies = {
      gitPort: createGitPortTestDouble({ readCheckout: () => Effect.succeed(null) }),
      filesystem: { canonicalize: (path) => Effect.succeed(path) },
      worktreeBases: createTestWorktreeBases({
        defaultRepoWorktreeBasePath: () => "/legacy",
        defaultWorktreeBasePath: () => "/unselected",
        resolveConfiguredPath: (path) => path,
      }),
      sessionFolders: createSessionFoldersTestDouble(),
      workspaceSettingsService: createWorkspaceSettingsServiceTestDouble({
        // The resolver reads the workspace of the input. A workspace without a checkout is in an
        // incomplete removal.
        getLocalRepoConfig: (workspaceId) => {
          // The resolver reads a workspace by its ID.
          if (!(workspaceId === "selected" || workspaceId === "removed"))
            return Effect.die(new Error("unexpected workspace read"));
          return Effect.succeed(
            repoConfigFixture({
              workspaceId,
              workspaceName: workspaceId,
              checkouts:
                workspaceId === "removed"
                  ? []
                  : [
                      {
                        runnerId: TEST_RUNNER_ID,
                        checkout: {
                          repoPath: "/repo",
                          worktreeBasePath: `/worktrees/${workspaceId}`,
                        },
                      },
                    ],
            }),
          );
        },
      }),
      worktreeFiles: {
        resolvePathWithinRoot: (root, candidate) =>
          Effect.succeed({
            canonicalPath: candidate,
            cleanupPath: candidate,
            isSymlink: false,
            kind: candidate.startsWith(`${root}/`) ? "descendant" : "outside",
          }),
      },
    };
    const selected = {
      runnerId: TEST_RUNNER_ID,
      workspaceId: "selected",
      workingDirectory: "/worktrees/selected/task",
      sessionScope,
    };
    await Effect.runPromise(requireRuntimeWorkingDirectory(dependencies, selected));
    await Effect.runPromise(requireManagedHistoryDirectory(dependencies, selected));
    await expect(
      Effect.runPromise(
        requireRuntimeWorkingDirectory(dependencies, {
          ...selected,
          workingDirectory: "/worktrees/foreign/task",
        }),
      ),
    ).rejects.toThrow("outside the selected workspace");
    await expect(
      Effect.runPromise(
        requireManagedHistoryDirectory(dependencies, {
          ...selected,
          workingDirectory: "/worktrees/foreign/task",
        }),
      ),
    ).rejects.toThrow("outside the managed worktrees");
    await expect(
      Effect.runPromise(
        requireRuntimeWorkingDirectory(dependencies, {
          ...selected,
          workspaceId: "removed",
          workingDirectory: "/repo",
        }),
      ),
    ).rejects.toThrow("has no checkout");
    await expect(
      Effect.runPromise(
        requireManagedHistoryDirectory(dependencies, {
          ...selected,
          workspaceId: "removed",
          workingDirectory: "/worktrees/selected/task",
        }),
      ),
    ).rejects.toThrow("has no checkout");
  },
);
