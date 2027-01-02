import { createSessionFoldersTestDouble } from "../../../test-support/session-folders";
import { mkdtemp, realpath, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { Effect } from "effect";
import { createFilesystemAdapter } from "../../../adapters/filesystem/filesystem-adapter";
import { createMachinePaths } from "../../../adapters/filesystem/machine-paths-adapter";
import { createWorktreeFileAdapter } from "../../../adapters/filesystem/worktree-file-adapter";
import { createGitCliAdapter } from "../../../adapters/git/git-cli-adapter";
import type { MachineGitPort } from "../../../ports/git-port";
import type { WorktreeStartPort } from "../../../ports/worktree-start-port";
import {
  gitFixtureCommand,
  gitFixtureEnv,
  runFixtureGit,
} from "../../../test-support/git-repository-fixture";
import { disabledNamingService } from "../../../test-support/naming-test-doubles";
import { repoConfigFixture } from "../../../test-support/repo-config-fixture";
import { createTestRunnerRegistry } from "../../../test-support/runner-registry";
import { createWorkspaceCheckoutsTestDouble } from "../../../test-support/runner-store-test-doubles";
import { assignedTaskPlacement } from "../../../test-support/task-placement-test-double";
import {
  createTaskBranchClaimsTestDouble,
  createTaskStoreTestDouble,
} from "../../../test-support/task-store-test-double";
import { builtinTaskWorkflows } from "../../../test-support/task-workflows";
import { removeTestDirectory } from "../../../test-support/temp-directory";
import { createTestRunnerConnection, serviceOnTestRunner } from "../../../test-support/test-runner";
import type { WorktreeActionRun, WorktreeActionRunner } from "../../actions/worktree-action-runner";
import { createWorktreeStart } from "../../runner-steps/git/worktree-start";
import {
  createWorktreeBases,
  createWorktreeLocations,
} from "../../runner-steps/worktrees/worktree-locations";
import {
  createBuildStartRuntimeRegistry,
  createBuildWorkspaceSettingsService,
  createRuntimeDefinitionsService,
  task,
} from "../../tasks/test-support/task-workflow-harness";
import {
  createTaskSessionLifecycleCoordinator,
  createWorktreeGates,
} from "../../tasks/worktrees/task-session-lifecycle-coordinator";
import { createTaskSessionStartPreparationService } from "../../tasks/worktrees/task-session-start-preparation-service";
import { createRemoteFetchService } from "../remote-fetch-service";

export const runGit = (cwd: string, args: string[]): string =>
  runFixtureGit(cwd, "-c", "maintenance.auto=false", ...args);

export const commitFile = async (
  cwd: string,
  fileName: string,
  content: string,
  message: string,
) => {
  await writeFile(path.join(cwd, fileName), content, "utf8");
  runGit(cwd, ["add", fileName]);
  runGit(cwd, ["commit", "-m", message]);
  return runGit(cwd, ["rev-parse", "HEAD"]);
};

export const createTempDirectoryTracker = () => {
  const dirs: string[] = [];
  return {
    async createRoot() {
      const dir = await realpath(await mkdtemp(path.join(tmpdir(), "odt-worktree-fetch-")));
      dirs.push(dir);
      return dir;
    },
    async cleanup() {
      for (const dir of dirs.splice(0)) {
        await removeTestDirectory(dir);
      }
    },
  };
};

/** Adapts `MachineWorktreeStart` (runner implementation) directly to `WorktreeStartPort` for real Git tests. */
const asWorktreeStartPort = (
  machine: ReturnType<typeof createWorktreeStart>,
): WorktreeStartPort => ({
  resolveTaskWorktree: machine.resolveTaskWorktree,
  resolveTaskTarget: machine.resolveTaskTarget,
  inspectTask: machine.inspectTask,
  prepareTask: (input) =>
    machine.prepareTask(input).pipe(Effect.flatMap(({ prepared }) => Effect.fromResult(prepared))),
  rollbackTask: machine.rollbackTask,
  inspectWorkspaceRepository: machine.inspectWorkspaceRepository,
  inspectWorkspaceWorktree: machine.inspectWorkspaceWorktree,
  prepareWorkspace: (input) =>
    machine
      .prepareWorkspace(input)
      .pipe(Effect.flatMap(({ prepared }) => Effect.fromResult(prepared))),
  rollbackWorkspace: machine.rollbackWorkspace,
  restoreWorkspace: (input) =>
    machine
      .restoreWorkspace(input)
      .pipe(Effect.flatMap(({ prepared }) => Effect.fromResult(prepared))),
  rollbackRestoredWorkspace: machine.rollbackRestoredWorkspace,
});

const noOpWorktreeActions = {
  createRun: (): WorktreeActionRun => ({
    run: () => Effect.void,
    terminalIds: () => [],
    results: Effect.void,
  }),
  stopTerminals: () => Effect.void,
} satisfies WorktreeActionRunner;

export const createTwoCloneFixture = async (
  tracker: ReturnType<typeof createTempDirectoryTracker>,
) => {
  const root = await tracker.createRoot();
  const bareRemote = path.join(root, "remote.git");
  const cloneA = path.join(root, "runner-a-clone");
  const cloneB = path.join(root, "runner-b-clone");
  const worktreeBaseB = path.join(root, "runner-b-worktrees");

  runGit(root, ["init", "--bare", "--initial-branch=main", bareRemote]);
  runGit(root, ["clone", bareRemote, cloneA]);
  const initialMain = await commitFile(cloneA, "README.md", "v1\n", "initial main");
  runGit(cloneA, ["push", "-u", "origin", "main"]);

  // Create beta and develop branches on the remote as well.
  runGit(cloneA, ["checkout", "-b", "beta"]);
  const initialBeta = await commitFile(cloneA, "beta.txt", "beta v1\n", "initial beta");
  runGit(cloneA, ["push", "-u", "origin", "beta"]);

  runGit(cloneA, ["checkout", "-b", "develop", "main"]);
  const initialDevelop = await commitFile(cloneA, "develop.txt", "dev v1\n", "initial develop");
  runGit(cloneA, ["push", "-u", "origin", "develop"]);

  runGit(cloneA, ["checkout", "main"]);
  runGit(root, ["clone", bareRemote, cloneB]);
  runGit(cloneB, ["checkout", "-b", "develop", "origin/develop"]);

  return {
    root,
    bareRemote,
    cloneA,
    cloneB,
    worktreeBaseB,
    initialMain,
    initialBeta,
    initialDevelop,
  };
};

export const createRunnerEnvironment = (
  repoPath: string,
  worktreeBasePath: string,
  runnerId: string,
  displayName: string,
  options?: {
    gitWrap?: (git: MachineGitPort) => MachineGitPort;
    branchClaims?: ReturnType<typeof createTaskBranchClaimsTestDouble>;
  },
) => {
  const baseGit = createGitCliAdapter({
    resolveCommand: () => Effect.succeed(gitFixtureCommand),
    readEnv: () => gitFixtureEnv,
  });
  const git = options?.gitWrap ? options.gitWrap(baseGit) : baseGit;
  const filesystem = createFilesystemAdapter();
  const worktreeFiles = createWorktreeFileAdapter();
  const paths = createMachinePaths(path.join(worktreeBasePath, "config"));
  const checkouts = createWorkspaceCheckoutsTestDouble([
    { workspaceId: "repo", repoPath, worktreeBasePath },
  ]);
  const bases = createWorktreeBases(paths);
  const locations = createWorktreeLocations({ checkouts, bases, git, filesystem });
  const remoteFetch = createRemoteFetchService(git);
  const worktreeStart = asWorktreeStartPort(
    createWorktreeStart({
      git,
      remoteFetch,
      filesystem,
      worktreeFiles,
      branchClaims: options?.branchClaims ?? createTaskBranchClaimsTestDouble(),
      worktreeActions: noOpWorktreeActions,
      locations,
    }),
  );
  const runners = createTestRunnerRegistry([{ runnerId, workspaceId: "repo" }], undefined, () => ({
    displayName,
    kind: "remote",
  }));
  const lifecycle = createTaskSessionLifecycleCoordinator(createWorktreeGates());
  return {
    git,
    filesystem,
    worktreeFiles,
    remoteFetch,
    worktreeStart,
    sessionFolders: createSessionFoldersTestDouble(),
    runners,
    lifecycle,
    runnerId,
    displayName,
  };
};

export const createTaskPrep = (
  env: ReturnType<typeof createRunnerEnvironment>,
  repoPath: string,
  options?: {
    defaultTargetBranch?: { remote?: string; branch: string };
    taskTargetBranch?: { remote?: string; branch: string } | undefined;
    taskId?: string;
  },
) => {
  const taskId = options?.taskId ?? "task-1";
  const connection = createTestRunnerConnection(env.runnerId);
  return serviceOnTestRunner(
    createTaskSessionStartPreparationService({
      placement: assignedTaskPlacement,
      naming: disabledNamingService,
      taskWorkflows: builtinTaskWorkflows,
      taskStore: createTaskStoreTestDouble({
        getTask: () =>
          Effect.succeed(
            task({
              id: taskId,
              status: "ready_for_dev",
              runnerId: null,
              ...(options?.taskTargetBranch !== undefined && {
                targetBranch: options.taskTargetBranch,
              }),
            }),
          ),
      }),
      worktreeStart: env.worktreeStart,
      workspaceSettingsService: createBuildWorkspaceSettingsService({
        workspaceId: "repo",
        workspaceName: "DemoRepo",
        repoPath,
        defaultTargetBranch: options?.defaultTargetBranch ?? { remote: "origin", branch: "main" },
        hooks: { beforeWorktreeRemoval: [] },
      }),
      runtimeDefinitionsService: createRuntimeDefinitionsService(),
      runtimeRegistry: createBuildStartRuntimeRegistry([]),
      taskSessionLifecycleCoordinator: env.lifecycle,
      runners: env.runners.registry,
    }),
    connection,
  );
};

export const createWorkspaceRepoConfig = (repoPath: string, runnerId: string) =>
  repoConfigFixture({
    workspaceName: "DemoRepo",
    branchPrefix: "odt",
    worktreeCopyPaths: [],
    checkouts: [{ runnerId, checkout: { repoPath, worktreeBasePath: null } }],
  });
