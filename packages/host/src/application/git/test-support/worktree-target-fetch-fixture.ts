import { execFileSync } from "node:child_process";
import { mkdtemp, realpath, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { repoConfigSchema } from "@openducktor/contracts";
import { Effect } from "effect";
import { createFilesystemAdapter } from "../../../adapters/filesystem/filesystem-adapter";
import { createMachinePaths } from "../../../adapters/filesystem/machine-paths-adapter";
import { createWorktreeFileAdapter } from "../../../adapters/filesystem/worktree-file-adapter";
import { createGitCliAdapter } from "../../../adapters/git/git-cli-adapter";
import type { MachineGitPort } from "../../../ports/git-port";
import type { WorktreeStartPort } from "../../../ports/worktree-start-port";
import { gitFixtureCommand, gitFixtureEnv } from "../../../test-support/git-repository-fixture";
import { disabledNamingService } from "../../../test-support/naming-test-doubles";
import { createWorkspaceCheckoutsTestDouble } from "../../../test-support/runner-store-test-doubles";
import { unexpectedEffectCall } from "../../../test-support/service-test-doubles";
import { assignedTaskPlacement } from "../../../test-support/task-placement-test-double";
import {
  createTaskBranchClaimsTestDouble,
  createTaskStoreTestDouble,
} from "../../../test-support/task-store-test-double";
import { builtinTaskWorkflows } from "../../../test-support/task-workflows";
import { createTestRunnerConnection, serviceOnTestRunner } from "../../../test-support/test-runner";
import type { WorktreeActionRun, WorktreeActionRunner } from "../../actions/worktree-action-runner";
import { createWorktreeStart } from "../../runner-steps/git/worktree-start";
import {
  createWorktreeBases,
  createWorktreeLocations,
} from "../../runner-steps/worktrees/worktree-locations";
import { createRunnerRegistry } from "../../runners/runner-registry";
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

const commitIdentity = [
  "-c",
  "maintenance.auto=false",
  "-c",
  "user.name=OpenDucktor Test",
  "-c",
  "user.email=test@openducktor.local",
];

export const runGit = (cwd: string, args: string[]): string =>
  execFileSync(gitFixtureCommand, [...commitIdentity, ...args], {
    cwd,
    env: gitFixtureEnv,
    encoding: "utf8",
    stdio: ["ignore", "pipe", "pipe"],
  }).trim();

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
        await rm(dir, { recursive: true, force: true });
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
      branchClaims: createTaskBranchClaimsTestDouble(),
      worktreeActions: noOpWorktreeActions,
      locations,
    }),
  );
  const registration = {
    runnerId,
    kind: "remote" as const,
    displayName,
    appVersion: "1.6.0",
    platform: "darwin",
    revokedAtMs: null,
  };
  const bindings = [{ runnerId, workspaceId: "repo" }];
  const unused = unexpectedEffectCall("registry", "registration change");
  const runners = createRunnerRegistry({
    serverId: crypto.randomUUID(),
    hostInstanceId: "test",
    publish: () => {},
    notify: () => Effect.void,
    store: {
      list: () => Effect.succeed([registration]),
      listBindings: ({ workspaceId, runnerId: targetRunnerId } = {}) =>
        Effect.succeed(
          bindings.filter(
            (row) =>
              (workspaceId === undefined || row.workspaceId === workspaceId) &&
              (targetRunnerId === undefined || row.runnerId === targetRunnerId),
          ),
        ),
      describe: () => Effect.void,
      authorize: () => Effect.void,
      authenticate: unused,
      redeem: unused,
      rename: unused,
      revoke: unused,
      issueToken: unused,
      listTokens: unused,
      revokeToken: unused,
    },
  });
  const initialConn = createTestRunnerConnection(runnerId);
  Effect.runSync(runners.attach(initialConn, { appVersion: "1.6.0", platform: "darwin" }));
  Effect.runSync(runners.setStatus(initialConn, "online"));
  const lifecycle = createTaskSessionLifecycleCoordinator(createWorktreeGates());
  return {
    git,
    filesystem,
    worktreeFiles,
    remoteFetch,
    worktreeStart,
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
              runnerId: env.runnerId,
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
  repoConfigSchema.parse({
    workspaceId: "repo",
    workspaceName: "DemoRepo",
    defaultTargetBranch: { remote: "origin", branch: "main" },
    branchPrefix: "odt",
    worktreeCopyPaths: [],
    checkouts: [{ runnerId, checkout: { repoPath, worktreeBasePath: null } }],
  });
