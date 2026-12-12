import { describe, expect, test } from "bun:test";
import { createGitPortTestDouble } from "../../../test-support/service-test-doubles";
import type { RepoConfig } from "@openducktor/contracts";
import { TEST_RUNNER_ID } from "../../../test-support/runner-id";
import { Effect } from "effect";
import type { FilesystemPort } from "../../../ports/filesystem-port";
import type { MachinePathsPort } from "../../../ports/machine-paths-port";
import { createTaskWorktreeService as createEffectTaskWorktreeService } from "../../tasks/worktrees/task-worktree-service";
import { createWorkspaceCheckoutsTestDouble } from "../../../test-support/runner-store-test-doubles";
import { createTestWorktreeBases } from "../../../test-support/worktree-bases";
import { createWorktreeLocations } from "../worktrees/worktree-locations";
import { createLocalTaskWorktreeReads } from "./task-worktree-reads";

/**
 * The task worktree service of the runner: the runner resolves the task worktree from its checkout
 * record of `config`, and reads it with the path checks of its filesystem double.
 */
const createTaskWorktreeService = ({
  filesystem,
  paths,
  config,
}: {
  filesystem: Pick<FilesystemPort, "canonicalize" | "exists">;
  paths: Partial<MachinePathsPort>;
  config: RepoConfig;
}) =>
  createEffectTaskWorktreeService({
    savedRepoConfigs: {
      readRepoConfig: (workspaceId) =>
        Effect.succeed(workspaceId === config.workspaceId ? config : null),
    },
    worktreeReads: createLocalTaskWorktreeReads(
      filesystem,
      createWorktreeLocations({
        checkouts: createWorkspaceCheckoutsTestDouble(
          config.checkout
            ? [
                {
                  workspaceId: config.workspaceId,
                  repoPath: config.checkout.repoPath,
                  worktreeBasePath: config.checkout.worktreeBasePath ?? null,
                },
              ]
            : [],
        ),
        bases: createTestWorktreeBases(paths),
        git: createGitPortTestDouble({}),
        filesystem,
      }),
    ),
  });
const repoConfig = ({
  worktreeBasePath,
  ...overrides
}: Partial<RepoConfig> & { worktreeBasePath?: string } = {}): RepoConfig => ({
  workspaceId: "repo",
  workspaceName: "Repo",
  checkout:
    worktreeBasePath === undefined
      ? { runnerId: TEST_RUNNER_ID, repoPath: "/repo" }
      : { runnerId: TEST_RUNNER_ID, repoPath: "/repo", worktreeBasePath },
  branchPrefix: "odt",
  defaultTargetBranch: { remote: "origin", branch: "main" },
  git: {},
  hooks: { beforeWorktreeRemoval: [] },
  actions: { items: [], defaultActionId: null },
  worktreeCopyPaths: [],
  promptOverrides: {},
  promptAppends: {},
  agentDefaults: {},
  agentStudioState: { openTaskIds: [] },
  ...overrides,
});
/** The settings and the path checks of a machine with `existingPaths`. */
const createPathPorts = ({
  existingPaths = new Set<string>(),
  canonicalPaths = {},
}: {
  existingPaths?: Set<string>;
  canonicalPaths?: Record<string, string>;
} = {}) => ({
  filesystem: {
    canonicalize: (path: string) =>
      Effect.succeed(canonicalPaths[path] ?? (path === "/repo" ? "/canonical/repo" : path)),
    exists: (path: string) => Effect.succeed(existingPaths.has(path)),
  } satisfies Pick<FilesystemPort, "canonicalize" | "exists">,
  paths: {
    defaultWorktreeBasePath: (workspaceId) => `/home/dev/.openducktor/worktrees/${workspaceId}`,
    resolveConfiguredPath: (rawPath) =>
      rawPath === "~/worktrees" ? "/home/dev/worktrees" : rawPath,
    join: (...paths) => paths.join("/").replaceAll(/\/+/g, "/"),
  } satisfies Partial<MachinePathsPort>,
});
describe("task worktree reads of the runner", () => {
  test("returns a deterministic task worktree when the directory exists", async () => {
    const service = createTaskWorktreeService({
      ...createPathPorts({
        existingPaths: new Set(["/home/dev/worktrees/task-1"]),
      }),
      config: repoConfig({ worktreeBasePath: "~/worktrees" }),
    });
    await expect(
      Effect.runPromise(service.getTaskWorktree({ workspaceId: "repo", taskId: "task-1" })),
    ).resolves.toEqual({
      workingDirectory: "/home/dev/worktrees/task-1",
    });
  });
  test("preserves the configured worktree path used by sessions and cleanup", async () => {
    const service = createTaskWorktreeService({
      ...createPathPorts({
        existingPaths: new Set(["/home/dev/worktrees/task-1"]),
        canonicalPaths: { "/home/dev/worktrees/task-1": "/canonical/worktrees/task-1" },
      }),
      config: repoConfig({ worktreeBasePath: "~/worktrees" }),
    });
    await expect(
      Effect.runPromise(service.getTaskWorktree({ workspaceId: "repo", taskId: "task-1" })),
    ).resolves.toEqual({ workingDirectory: "/home/dev/worktrees/task-1" });
  });
  test("returns null when the deterministic task worktree is absent", async () => {
    const service = createTaskWorktreeService({
      ...createPathPorts(),
      config: repoConfig(),
    });
    await expect(
      Effect.runPromise(service.getTaskWorktree({ workspaceId: "repo", taskId: "task-1" })),
    ).resolves.toBeNull();
  });
  test("rejects worktree paths that canonicalize to the repository root", async () => {
    const service = createTaskWorktreeService({
      ...createPathPorts({
        existingPaths: new Set(["/home/dev/.openducktor/worktrees/repo/task-1"]),
        canonicalPaths: {
          "/home/dev/.openducktor/worktrees/repo/task-1": "/canonical/repo",
        },
      }),
      config: repoConfig(),
    });
    await expect(
      Effect.runPromise(service.getTaskWorktree({ workspaceId: "repo", taskId: "task-1" })),
    ).rejects.toThrow(
      "The worktree path of task task-1 is the repository root. Change the worktree base path in the repository settings.",
    );
  });

  test("rejects a workspace whose checkout a removal forgot", async () => {
    const service = createTaskWorktreeService({
      ...createPathPorts({
        existingPaths: new Set(["/home/dev/.openducktor/worktrees/repo/task-1"]),
      }),
      config: repoConfig({ checkout: null }),
    });
    await expect(
      Effect.runPromise(service.getTaskWorktree({ workspaceId: "repo", taskId: "task-1" })),
    ).rejects.toThrow("Workspace repo has no checkout on its runner.");
  });

  test("rejects a workspace that the server does not save, before the runner reads", async () => {
    const service = createTaskWorktreeService({
      ...createPathPorts({
        existingPaths: new Set(["/home/dev/.openducktor/worktrees/other/task-1"]),
      }),
      config: repoConfig(),
    });
    await expect(
      Effect.runPromise(service.getTaskWorktree({ workspaceId: "other", taskId: "task-1" })),
    ).rejects.toThrow("Workspace is not configured: other");
  });
});
