import { afterEach, describe, expect, test } from "bun:test";
import { execFileSync } from "node:child_process";
import { mkdtemp, realpath, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { repoConfigSchema } from "@openducktor/contracts";
import { Deferred, Effect, Fiber } from "effect";
import { createFilesystemAdapter } from "../../adapters/filesystem/filesystem-adapter";
import { createMachinePaths } from "../../adapters/filesystem/machine-paths-adapter";
import { createWorktreeFileAdapter } from "../../adapters/filesystem/worktree-file-adapter";
import { createGitCliAdapter } from "../../adapters/git/git-cli-adapter";
import {
  createTaskSessionLifecycleCoordinator,
  createWorktreeGates,
} from "../tasks/worktrees/task-session-lifecycle-coordinator";
import { createTaskSessionStartPreparationService } from "../tasks/worktrees/task-session-start-preparation-service";
import { createWorktreeStart } from "../runner-steps/git/worktree-start";
import {
  createWorktreeLocations,
  createWorktreeBases,
} from "../runner-steps/worktrees/worktree-locations";
import { createWorktreeActionRunner } from "../actions/worktree-action-runner";
import { withWorkspaceSessionTarget } from "../workspaces/workspace-session-target";
import { withRestoredWorkspaceSessionWorktree } from "../workspaces/workspace-session-worktree-lifecycle";
import { createRemoteFetchService } from "./remote-fetch-service";
import { createRunnerGitRefreshService } from "./runner-git-refresh-service";
import { gitFixtureCommand, gitFixtureEnv } from "../../test-support/git-repository-fixture";
import { createRunnerRegistry } from "../runners/runner-registry";
import { unexpectedEffectCall } from "../../test-support/service-test-doubles";
import { createTestRunnerConnection, serviceOnTestRunner } from "../../test-support/test-runner";
import { createWorkspaceCheckoutsTestDouble } from "../../test-support/runner-store-test-doubles";
import {
  createTaskBranchClaimsTestDouble,
  createTaskStoreTestDouble,
} from "../../test-support/task-store-test-double";
import { assignedTaskPlacement } from "../../test-support/task-placement-test-double";
import { disabledNamingService } from "../../test-support/naming-test-doubles";
import { builtinTaskWorkflows } from "../../test-support/task-workflows";
import {
  createBuildStartRuntimeRegistry,
  createBuildWorkspaceSettingsService,
  createRuntimeDefinitionsService,
  task,
} from "../tasks/test-support/task-workflow-harness";
import { selectedRunnerId, withRunner } from "../../ports/runner-registry-port";
import type { MachineGitPort } from "../../ports/git-port";
import type { WorktreeStartPort } from "../../ports/worktree-start-port";
import type { WorktreeActionRun } from "../actions/worktree-action-runner";

const commitIdentity = [
  "-c",
  "maintenance.auto=false",
  "-c",
  "user.name=OpenDucktor Test",
  "-c",
  "user.email=test@openducktor.local",
];

const runGit = (cwd: string, args: string[]): string =>
  execFileSync(gitFixtureCommand, [...commitIdentity, ...args], {
    cwd,
    env: gitFixtureEnv,
    encoding: "utf8",
    stdio: ["ignore", "pipe", "pipe"],
  }).trim();

const commitFile = async (cwd: string, fileName: string, content: string, message: string) => {
  await writeFile(path.join(cwd, fileName), content, "utf8");
  runGit(cwd, ["add", fileName]);
  runGit(cwd, ["commit", "-m", message]);
  return runGit(cwd, ["rev-parse", "HEAD"]);
};

const tempDirs: string[] = [];

afterEach(async () => {
  for (const dir of tempDirs.splice(0)) {
    await rm(dir, { recursive: true, force: true });
  }
});

const createTempRoot = async () => {
  const dir = await realpath(await mkdtemp(path.join(tmpdir(), "odt-worktree-fetch-")));
  tempDirs.push(dir);
  return dir;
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
} satisfies ReturnType<typeof createWorktreeActionRunner>;

const createTwoCloneFixture = async () => {
  const root = await createTempRoot();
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

const createRunnerEnvironment = (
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

const createTaskPrep = (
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

const createWorkspaceRepoConfig = (repoPath: string, runnerId: string) =>
  repoConfigSchema.parse({
    workspaceId: "repo",
    workspaceName: "DemoRepo",
    defaultTargetBranch: { remote: "origin", branch: "main" },
    branchPrefix: "odt",
    worktreeCopyPaths: [],
    checkouts: [{ runnerId, checkout: { repoPath, worktreeBasePath: null } }],
  });

describe("worktree target fetch integration (real Git)", () => {
  test("two clones: advancing remote while runner is offline starts new task at latest commit immediately on reconnect", async () => {
    const fixture = await createTwoCloneFixture();
    const runnerBId = "00000000-0000-4000-8000-0000000000b1";
    const env = createRunnerEnvironment(
      fixture.cloneB,
      fixture.worktreeBaseB,
      runnerBId,
      "Runner B",
    );

    // Existing worktree on Runner B must not move when remote advances or new tasks start.
    const existingWt = path.join(fixture.root, "existing-wt");
    runGit(fixture.cloneB, [
      "worktree",
      "add",
      "-b",
      "existing-feature",
      existingWt,
      "origin/main",
    ]);
    const existingWtHeadBefore = runGit(existingWt, ["rev-parse", "HEAD"]);

    // Runner B goes offline.
    const initialConn = await Effect.runPromise(
      env.runners.registry.resolve({ runnerId: runnerBId }),
    );
    await Effect.runPromise(env.runners.detached(initialConn));

    // Advance origin/main from Clone A while Runner B is offline.
    runGit(fixture.cloneA, ["checkout", "main"]);
    const latestMain = await commitFile(fixture.cloneA, "README.md", "v2\n", "advance main");
    runGit(fixture.cloneA, ["push", "origin", "main"]);

    // Confirm Runner B's clone is still stale before reconnect.
    expect(runGit(fixture.cloneB, ["rev-parse", "refs/remotes/origin/main"])).toBe(
      fixture.initialMain,
    );

    // Start background ref refresh service and reconnect Runner B.
    const refresh = createRunnerGitRefreshService({
      runners: env.runners,
      runnerSettings: {
        readValues: () =>
          Effect.gen(function* () {
            const id = yield* selectedRunnerId;
            return {
              runnerId: id,
              checkouts: new Map([
                [
                  "repo",
                  {
                    repoPath: fixture.cloneB,
                    worktreeBasePath: fixture.worktreeBaseB,
                    defaultWorktreeBasePath: fixture.worktreeBaseB,
                    effectiveWorktreeBasePath: fixture.worktreeBaseB,
                  },
                ],
              ]),
              runtimes: new Map(),
            };
          }),
      },
      git: env.git,
      remoteFetch: env.remoteFetch,
      settingsConfig: {
        readWorkspaceCatalogSnapshot: () =>
          Effect.succeed({
            catalogRevision: 1,
            workspaceOrder: ["repo"],
            activeWorkspace: "repo",
            workspaces: [{ workspaceId: "repo", workspaceName: "DemoRepo" }],
          }),
      },
      logFailure: () => Effect.void,
    });
    await Effect.runPromise(refresh.start());

    try {
      const reconnected = createTestRunnerConnection(runnerBId);
      await Effect.runPromise(
        env.runners.attach(reconnected, { appVersion: "1.6.0", platform: "darwin" }),
      );
      await Effect.runPromise(env.runners.setStatus(reconnected, "online"));

      // Immediately start a task on Runner B (workspace default target origin/main).
      const prep = createTaskPrep(env, fixture.cloneB, { taskId: "task-reconnect" });
      const prepared = await Effect.runPromise(
        prep.prepare({
          workspaceId: "repo",
          taskId: "task-reconnect",
          role: "build",
          runtimeKind: "opencode",
        }),
      );

      expect(runGit(prepared.workingDirectory, ["rev-parse", "HEAD"])).toBe(latestMain);
      expect(runGit(existingWt, ["rev-parse", "HEAD"])).toBe(existingWtHeadBefore);
      expect(runGit(fixture.cloneB, ["rev-parse", "--abbrev-ref", "HEAD"])).toBe("develop");
    } finally {
      await Effect.runPromise(refresh.shutdown());
    }
  });

  test("Workspace Session on develop checkout targeting origin/beta fetches past the 5-minute cache window and preserves uncommitted changes", async () => {
    const fixture = await createTwoCloneFixture();
    const runnerBId = "00000000-0000-4000-8000-0000000000b2";
    const env = createRunnerEnvironment(
      fixture.cloneB,
      fixture.worktreeBaseB,
      runnerBId,
      "Runner B",
    );

    // Put staged, unstaged, and untracked changes in Runner B's develop checkout.
    await writeFile(path.join(fixture.cloneB, "staged.txt"), "staged\n", "utf8");
    runGit(fixture.cloneB, ["add", "staged.txt"]);
    await writeFile(path.join(fixture.cloneB, "develop.txt"), "dirty unstaged\n", "utf8");
    await writeFile(path.join(fixture.cloneB, "untracked.txt"), "untracked\n", "utf8");

    // Warm the 5-minute fetch cache right before advancing origin/beta.
    const warmup = await Effect.runPromise(
      env.remoteFetch.fetch({ repoPath: fixture.cloneB, remote: "origin", force: false }),
    );
    expect(warmup.outcome).toBe("fetched");

    // Advance origin/beta within the 5-minute cache window.
    runGit(fixture.cloneA, ["checkout", "beta"]);
    const latestBeta = await commitFile(fixture.cloneA, "beta.txt", "beta v2\n", "advance beta");
    runGit(fixture.cloneA, ["push", "origin", "beta"]);

    // Verify a non-forced fetch would have considered origin fresh (stale cache).
    const cachedCheck = await Effect.runPromise(
      env.remoteFetch.fetch({ repoPath: fixture.cloneB, remote: "origin", force: false }),
    );
    expect(cachedCheck.outcome).toBe("fresh");
    expect(runGit(fixture.cloneB, ["rev-parse", "refs/remotes/origin/beta"])).toBe(
      fixture.initialBeta,
    );

    // Start Workspace Session targeting origin/beta from the develop checkout.
    const repoConfig = createWorkspaceRepoConfig(fixture.cloneB, runnerBId);
    const created = await Effect.runPromise(
      withWorkspaceSessionTarget(
        {
          git: env.git,
          filesystem: env.filesystem,
          worktreeFiles: env.worktreeFiles,
          lifecycle: env.lifecycle,
          worktreeStart: env.worktreeStart,
          runners: env.runners.registry,
        },
        {
          owner: { workspaceId: "repo", sessionId: "session-beta" },
          destination: {
            location: "local_worktree",
            worktree: { mode: "from_name", name: "beta-work", branchName: "odt/beta-work" },
          },
          repoConfig,
          targetBranch: { remote: "origin", branch: "beta" },
          runnerId: runnerBId,
        },
        (target, retain) => {
          retain();
          return Effect.succeed(target);
        },
      ),
    );

    expect(created.kind).toBe("local_worktree");
    expect(runGit(created.workingDirectory, ["rev-parse", "HEAD"])).toBe(latestBeta);

    // Main checkout stays on develop with all local changes preserved.
    expect(runGit(fixture.cloneB, ["rev-parse", "--abbrev-ref", "HEAD"])).toBe("develop");
    expect(runGit(fixture.cloneB, ["rev-parse", "HEAD"])).toBe(fixture.initialDevelop);
    const statusRaw = execFileSync(gitFixtureCommand, ["status", "--porcelain"], {
      cwd: fixture.cloneB,
      env: gitFixtureEnv,
      encoding: "utf8",
      stdio: ["ignore", "pipe", "pipe"],
    });
    const statusLines = statusRaw.trimEnd().split("\n").sort();
    expect(statusLines).toEqual([" M develop.txt", "?? untracked.txt", "A  staged.txt"]);

    // Now advance beta again, remove the worktree + branch, and restore it -> also fetches fresh!
    const betaV3 = await commitFile(fixture.cloneA, "beta.txt", "beta v3\n", "advance beta v3");
    runGit(fixture.cloneA, ["push", "origin", "beta"]);
    runGit(fixture.cloneB, ["worktree", "remove", "--force", created.workingDirectory]);
    runGit(fixture.cloneB, ["branch", "-D", "odt/beta-work"]);

    const restored = await Effect.runPromise(
      withRestoredWorkspaceSessionWorktree(
        {
          checkoutReads: {
            validateSessionTarget: () => Effect.die(new Error("unused")),
          },
          sessionWorktrees: {
            readLeftover: () => Effect.die(new Error("unused")),
            removeSessionWorktree: () => Effect.die(new Error("unused")),
          },
          git: env.git,
          filesystem: env.filesystem,
          worktreeFiles: env.worktreeFiles,
          worktreeStart: env.worktreeStart,
          runners: env.runners.registry,
        },
        { workspaceId: "repo", sessionId: "session-beta" },
        { ...repoConfig, repoPath: fixture.cloneB },
        {
          kind: "local_worktree",
          workingDirectory: created.workingDirectory,
          branchName: "odt/beta-work",
          worktreeState: "removed",
        },
        { remote: "origin", branch: "beta" },
        (target) => Effect.succeed(target),
        runnerBId,
      ),
    );
    expect(runGit(restored.workingDirectory, ["rev-parse", "HEAD"])).toBe(betaV3);
  });

  test("concurrent starts share one fetch and both start at the latest remote commit", async () => {
    const fixture = await createTwoCloneFixture();
    const runnerBId = "00000000-0000-4000-8000-0000000000b3";
    let fetchCount = 0;
    const firstFetchEntered = Deferred.makeUnsafe<void>();
    const releaseFetch = Deferred.makeUnsafe<void>();

    const env = createRunnerEnvironment(
      fixture.cloneB,
      fixture.worktreeBaseB,
      runnerBId,
      "Runner B",
      {
        gitWrap: (git) => ({
          ...git,
          fetchRemote: (repoPath, remote) =>
            Effect.gen(function* () {
              fetchCount += 1;
              yield* Deferred.succeed(firstFetchEntered, undefined);
              yield* Deferred.await(releaseFetch);
              return yield* git.fetchRemote(repoPath, remote);
            }),
        }),
      },
    );

    runGit(fixture.cloneA, ["checkout", "main"]);
    const latestMain = await commitFile(
      fixture.cloneA,
      "README.md",
      "concurrent\n",
      "concurrent main",
    );
    runGit(fixture.cloneA, ["push", "origin", "main"]);

    const prep1 = createTaskPrep(env, fixture.cloneB, { taskId: "task-c1" });
    const prep2 = createTaskPrep(env, fixture.cloneB, { taskId: "task-c2" });

    const [first, second] = await Effect.runPromise(
      Effect.gen(function* () {
        const fiber1 = yield* Effect.forkChild(
          prep1.prepare({
            workspaceId: "repo",
            taskId: "task-c1",
            role: "build",
            runtimeKind: "opencode",
          }),
        );
        yield* Deferred.await(firstFetchEntered);
        const fiber2 = yield* Effect.forkChild(
          prep2.prepare({
            workspaceId: "repo",
            taskId: "task-c2",
            role: "build",
            runtimeKind: "opencode",
          }),
        );
        // Yield so fiber2 joins the in-flight fetch before releasing it.
        for (let i = 0; i < 8; i += 1) yield* Effect.yieldNow;
        yield* Deferred.succeed(releaseFetch, undefined);
        return [yield* Fiber.join(fiber1), yield* Fiber.join(fiber2)] as const;
      }),
    );

    expect(fetchCount).toBe(1);
    expect(runGit(first.workingDirectory, ["rev-parse", "HEAD"])).toBe(latestMain);
    expect(runGit(second.workingDirectory, ["rev-parse", "HEAD"])).toBe(latestMain);
  });

  test("failed authentication stops before creating branch or worktree and reports runner, repository, target, and reason", async () => {
    const fixture = await createTwoCloneFixture();
    const runnerBId = "00000000-0000-4000-8000-0000000000b4";
    // Configure an SSH remote with a non-interactive SSH command that fails authentication.
    runGit(fixture.cloneB, ["remote", "set-url", "origin", "ssh://example.invalid/repo.git"]);
    runGit(fixture.cloneB, [
      "config",
      "core.sshCommand",
      "sh -c 'echo \"Permission denied (publickey).\" >&2; exit 128'",
    ]);
    // Local `main` already exists in the clone; prove it is never silently used when fetch fails.

    const env = createRunnerEnvironment(
      fixture.cloneB,
      fixture.worktreeBaseB,
      runnerBId,
      "Auth Runner",
    );
    const prep = createTaskPrep(env, fixture.cloneB, { taskId: "task-auth" });

    const taskFailure = await Effect.runPromise(
      Effect.flip(
        prep.prepare({
          workspaceId: "repo",
          taskId: "task-auth",
          role: "build",
          runtimeKind: "opencode",
        }),
      ),
    );

    expect(taskFailure.message).toContain("Auth Runner");
    expect(taskFailure.message).toContain(`DemoRepo (${fixture.cloneB})`);
    expect(taskFailure.message).toContain("origin/main");
    expect(taskFailure.message).toContain("Permission denied (publickey)");
    expect(taskFailure.message).toContain("Retry or select another target branch.");
    // No worktree or task branch created.
    expect(runGit(fixture.cloneB, ["worktree", "list", "--porcelain"])).not.toContain("task-auth");
    expect(runGit(fixture.cloneB, ["branch", "--list", "odt/*"])).toBe("");
  });

  test("unreachable remote stops before creating branch or worktree and never uses stale refs or local branches", async () => {
    const fixture = await createTwoCloneFixture();
    const runnerBId = "00000000-0000-4000-8000-0000000000b5";
    runGit(fixture.cloneB, [
      "remote",
      "set-url",
      "origin",
      path.join(fixture.root, "missing-remote.git"),
    ]);
    runGit(fixture.cloneB, ["branch", "beta", fixture.initialBeta]);

    const env = createRunnerEnvironment(
      fixture.cloneB,
      fixture.worktreeBaseB,
      runnerBId,
      "Offline Box",
    );
    const repoConfig = createWorkspaceRepoConfig(fixture.cloneB, runnerBId);

    const failure = await Effect.runPromise(
      Effect.flip(
        withWorkspaceSessionTarget(
          {
            git: env.git,
            filesystem: env.filesystem,
            worktreeFiles: env.worktreeFiles,
            lifecycle: env.lifecycle,
            worktreeStart: env.worktreeStart,
            runners: env.runners.registry,
          },
          {
            owner: { workspaceId: "repo", sessionId: "session-unreachable" },
            destination: {
              location: "local_worktree",
              worktree: { mode: "from_name", name: "should-not-exist", branchName: "odt/nope" },
            },
            repoConfig,
            targetBranch: { remote: "origin", branch: "beta" },
            runnerId: runnerBId,
          },
          () => Effect.die(new Error("must not reach use")),
        ),
      ),
    );

    expect(failure.message).toContain("Offline Box");
    expect(failure.message).toContain(`DemoRepo (${fixture.cloneB})`);
    expect(failure.message).toContain("origin/beta");
    expect(failure.message).toContain("git fetch origin failed");
    expect(failure.message).toContain("Retry or select another target branch.");
    expect(runGit(fixture.cloneB, ["branch", "--list", "odt/nope"])).toBe("");
  });

  test("deleted remote target prunes stale tracking ref and refuses to fall back to local branch of the same name", async () => {
    const fixture = await createTwoCloneFixture();
    const runnerBId = "00000000-0000-4000-8000-0000000000b6";

    // Create a local branch `beta` on Runner B while stale refs/remotes/origin/beta still exists.
    runGit(fixture.cloneB, ["branch", "beta", fixture.initialBeta]);
    // Delete `beta` on the remote.
    runGit(fixture.cloneA, ["push", "origin", "--delete", "beta"]);

    const env = createRunnerEnvironment(
      fixture.cloneB,
      fixture.worktreeBaseB,
      runnerBId,
      "Prune Runner",
    );

    // Task start with explicit deleted target origin/beta fails cleanly.
    const prep = createTaskPrep(env, fixture.cloneB, {
      taskId: "task-deleted",
      taskTargetBranch: { remote: "origin", branch: "beta" },
    });
    const taskError = await Effect.runPromise(
      Effect.flip(
        prep.prepare({
          workspaceId: "repo",
          taskId: "task-deleted",
          role: "build",
          runtimeKind: "opencode",
        }),
      ),
    );

    expect(taskError.message).toContain("Prune Runner");
    expect(taskError.message).toContain(`DemoRepo (${fixture.cloneB})`);
    expect(taskError.message).toContain("origin/beta");
    expect(taskError.message).toContain("no longer exists on remote origin");
    expect(taskError.message).toContain("Retry or select another target branch.");
    expect(runGit(fixture.cloneB, ["branch", "--list", "odt/*"])).toBe("");

    // Workspace Session targeting origin/beta also stops cleanly without using local `beta`.
    const wsError = await Effect.runPromise(
      Effect.flip(
        withWorkspaceSessionTarget(
          {
            git: env.git,
            filesystem: env.filesystem,
            worktreeFiles: env.worktreeFiles,
            lifecycle: env.lifecycle,
            worktreeStart: env.worktreeStart,
            runners: env.runners.registry,
          },
          {
            owner: { workspaceId: "repo", sessionId: "session-deleted" },
            destination: {
              location: "local_worktree",
              worktree: { mode: "from_name", name: "deleted-beta", branchName: "odt/deleted-beta" },
            },
            repoConfig: createWorkspaceRepoConfig(fixture.cloneB, runnerBId),
            targetBranch: { remote: "origin", branch: "beta" },
            runnerId: runnerBId,
          },
          () => Effect.die(new Error("must not reach use")),
        ),
      ),
    );

    expect(wsError.message).toContain("Prune Runner");
    expect(wsError.message).toContain(`DemoRepo (${fixture.cloneB})`);
    expect(wsError.message).toContain("origin/beta");
    expect(wsError.message).toContain("no longer exists on remote origin");
    expect(wsError.message).toContain("Retry or select another target branch.");
    expect(runGit(fixture.cloneB, ["branch", "--list", "odt/deleted-beta"])).toBe("");
  });

  test("local-only target, existing branch selection, pinned commits, and reused task worktrees do not fetch", async () => {
    const fixture = await createTwoCloneFixture();
    const runnerBId = "00000000-0000-4000-8000-0000000000b7";
    // Make origin unreachable so any accidental fetch fails loudly!
    runGit(fixture.cloneB, [
      "remote",
      "set-url",
      "origin",
      path.join(fixture.root, "unreachable.git"),
    ]);
    runGit(fixture.cloneB, ["branch", "local-only", fixture.initialDevelop]);
    runGit(fixture.cloneB, ["branch", "existing-local", fixture.initialMain]);

    let fetchAttempts = 0;
    const env = createRunnerEnvironment(
      fixture.cloneB,
      fixture.worktreeBaseB,
      runnerBId,
      "Local Runner",
      {
        gitWrap: (git) => ({
          ...git,
          fetchRemote: (repoPath, remote) =>
            Effect.suspend(() => {
              fetchAttempts += 1;
              return git.fetchRemote(repoPath, remote);
            }),
        }),
      },
    );
    const repoConfig = createWorkspaceRepoConfig(fixture.cloneB, runnerBId);

    // 1. Task with local-only target creates worktree from refs/heads/local-only without fetching.
    const prep = createTaskPrep(env, fixture.cloneB, {
      taskId: "task-local",
      taskTargetBranch: { branch: "local-only" },
    });
    const preparedTask = await Effect.runPromise(
      prep.prepare({
        workspaceId: "repo",
        taskId: "task-local",
        role: "build",
        runtimeKind: "opencode",
      }),
    );
    expect(runGit(preparedTask.workingDirectory, ["rev-parse", "HEAD"])).toBe(
      fixture.initialDevelop,
    );
    expect(fetchAttempts).toBe(0);

    // 2. Reusing an existing task worktree does not fetch even if target is remote.
    const reusePrep = createTaskPrep(env, fixture.cloneB, {
      taskId: "task-local",
      taskTargetBranch: { remote: "origin", branch: "main" },
    });
    const reused = await Effect.runPromise(
      reusePrep.prepare({
        workspaceId: "repo",
        taskId: "task-local",
        role: "build",
        runtimeKind: "opencode",
      }),
    );
    expect(reused.workingDirectory).toBe(preparedTask.workingDirectory);
    expect(fetchAttempts).toBe(0);

    // 3. Workspace Session with local-only target does not fetch.
    const localSession = await Effect.runPromise(
      withWorkspaceSessionTarget(
        {
          git: env.git,
          filesystem: env.filesystem,
          worktreeFiles: env.worktreeFiles,
          lifecycle: env.lifecycle,
          worktreeStart: env.worktreeStart,
          runners: env.runners.registry,
        },
        {
          owner: { workspaceId: "repo", sessionId: "session-local" },
          destination: {
            location: "local_worktree",
            worktree: { mode: "from_name", name: "local-ws", branchName: "odt/local-ws" },
          },
          repoConfig,
          targetBranch: { branch: "local-only" },
          runnerId: runnerBId,
        },
        (target, retain) => {
          retain();
          return Effect.succeed(target);
        },
      ),
    );
    expect(runGit(localSession.workingDirectory, ["rev-parse", "HEAD"])).toBe(
      fixture.initialDevelop,
    );
    expect(fetchAttempts).toBe(0);

    // 4. Workspace Session with existing branch selection does not fetch.
    const existingBranchSession = await Effect.runPromise(
      withWorkspaceSessionTarget(
        {
          git: env.git,
          filesystem: env.filesystem,
          worktreeFiles: env.worktreeFiles,
          lifecycle: env.lifecycle,
          worktreeStart: env.worktreeStart,
          runners: env.runners.registry,
        },
        {
          owner: { workspaceId: "repo", sessionId: "session-existing-branch" },
          destination: {
            location: "local_worktree",
            worktree: { mode: "from_branch", name: "existing-br", branchName: "existing-local" },
          },
          repoConfig,
          targetBranch: { remote: "origin", branch: "main" },
          runnerId: runnerBId,
        },
        (target, retain) => {
          retain();
          return Effect.succeed(target);
        },
      ),
    );
    expect(runGit(existingBranchSession.workingDirectory, ["rev-parse", "HEAD"])).toBe(
      fixture.initialMain,
    );
    expect(fetchAttempts).toBe(0);

    // 5. Workspace Session fork with a pinned commit does not fetch.
    const pinnedSession = await Effect.runPromise(
      withWorkspaceSessionTarget(
        {
          git: env.git,
          filesystem: env.filesystem,
          worktreeFiles: env.worktreeFiles,
          lifecycle: env.lifecycle,
          worktreeStart: env.worktreeStart,
          runners: env.runners.registry,
        },
        {
          owner: { workspaceId: "repo", sessionId: "session-pinned" },
          destination: {
            location: "local_worktree",
            worktree: { mode: "from_name", name: "pinned-fork", branchName: "odt/pinned-fork" },
          },
          repoConfig,
          targetBranch: { remote: "origin", branch: "main" },
          startPoint: fixture.initialBeta,
          runnerId: runnerBId,
        },
        (target, retain) => {
          retain();
          return Effect.succeed(target);
        },
      ),
    );
    expect(runGit(pinnedSession.workingDirectory, ["rev-parse", "HEAD"])).toBe(fixture.initialBeta);
    expect(fetchAttempts).toBe(0);

    // Make sure withRunner import is exercised cleanly with the runner connection.
    const conn = await Effect.runPromise(env.runners.registry.resolve({ runnerId: runnerBId }));
    expect(await Effect.runPromise(withRunner(conn, selectedRunnerId))).toBe(runnerBId);
  });

  test("restricted refspec preserves non-head mappings, updates and stops on deleted targets, and single-branch clone checks upstream before creation", async () => {
    const fixture = await createTwoCloneFixture();
    const runnerBId = "00000000-0000-4000-8000-0000000000b8";

    // Add a live non-head pull request ref on the remote (`refs/pull/42/head`) with no matching
    // branch `refs/heads/pr/42`, and configure cloneB with restricted branch refspecs + PR mapping.
    runGit(fixture.cloneA, ["checkout", "main"]);
    runGit(fixture.cloneA, ["push", "origin", "HEAD:refs/pull/42/head"]);
    const pr42Oid = runGit(fixture.cloneA, ["rev-parse", "HEAD"]);

    runGit(fixture.cloneB, [
      "config",
      "--replace-all",
      "remote.origin.fetch",
      "+refs/heads/main:refs/remotes/origin/main",
    ]);
    runGit(fixture.cloneB, [
      "config",
      "--add",
      "remote.origin.fetch",
      "+refs/heads/odt/*:refs/remotes/origin/odt/*",
    ]);
    runGit(fixture.cloneB, [
      "config",
      "--add",
      "remote.origin.fetch",
      "+refs/pull/*/head:refs/remotes/origin/pr/*",
    ]);

    const env = createRunnerEnvironment(
      fixture.cloneB,
      fixture.worktreeBaseB,
      runnerBId,
      "Restricted Runner",
    );

    // 1. Shared refresh preserves configured non-head PR mapping (never prunes origin/pr/42).
    const sharedRefresh = await Effect.runPromise(
      env.remoteFetch.fetch({ repoPath: fixture.cloneB, remote: "origin", force: true }),
    );
    expect(sharedRefresh.outcome).toBe("fetched");
    expect(runGit(fixture.cloneB, ["rev-parse", "refs/remotes/origin/pr/42"])).toBe(pr42Oid);

    // Advance `beta` on remote from cloneA while cloneB still has an old refs/remotes/origin/beta.
    runGit(fixture.cloneA, ["checkout", "beta"]);
    const latestBeta = await commitFile(
      fixture.cloneA,
      "beta.txt",
      "restricted beta v2\n",
      "advance beta under restricted refspec",
    );
    runGit(fixture.cloneA, ["push", "origin", "beta"]);

    // 2. Task targeting origin/beta updates refs/remotes/origin/beta despite restricted refspecs
    // and keeps refs/remotes/origin/pr/42 alive.
    const prep = createTaskPrep(env, fixture.cloneB, {
      taskId: "task-restricted",
      taskTargetBranch: { remote: "origin", branch: "beta" },
    });
    const prepared = await Effect.runPromise(
      prep.prepare({
        workspaceId: "repo",
        taskId: "task-restricted",
        role: "build",
        runtimeKind: "opencode",
      }),
    );
    expect(runGit(prepared.workingDirectory, ["rev-parse", "HEAD"])).toBe(latestBeta);
    expect(runGit(fixture.cloneB, ["rev-parse", "refs/remotes/origin/pr/42"])).toBe(pr42Oid);

    // 3. Deleting `beta` on the remote stops creation even though a stale local tracking ref still
    // exists under restricted refspecs, and still keeps refs/remotes/origin/pr/42 alive.
    runGit(fixture.cloneA, ["push", "origin", "--delete", "beta"]);
    const prepDeleted = createTaskPrep(env, fixture.cloneB, {
      taskId: "task-restricted-deleted",
      taskTargetBranch: { remote: "origin", branch: "beta" },
    });
    const deletedError = await Effect.runPromise(
      Effect.flip(
        prepDeleted.prepare({
          workspaceId: "repo",
          taskId: "task-restricted-deleted",
          role: "build",
          runtimeKind: "opencode",
        }),
      ),
    );
    expect(deletedError.message).toContain("Restricted Runner");
    expect(deletedError.message).toContain("origin/beta");
    expect(deletedError.message).toContain("no longer exists on remote origin");
    expect(runGit(fixture.cloneB, ["rev-parse", "refs/remotes/origin/pr/42"])).toBe(pr42Oid);

    // 4. Pure single-branch clone of `main` (without `develop` or `odt/*` mapped) reports the exact
    // upstream refspec requirement BEFORE creating any branch or worktree, keeping config untouched.
    const singleClone = path.join(fixture.root, "single-branch-clone");
    const singleWorktreeBase = path.join(fixture.root, "single-branch-worktrees");
    runGit(fixture.root, [
      "clone",
      "--single-branch",
      "--branch",
      "main",
      fixture.bareRemote,
      singleClone,
    ]);
    const originalFetchConfig = runGit(singleClone, ["config", "--get-all", "remote.origin.fetch"]);
    expect(originalFetchConfig).toBe("+refs/heads/main:refs/remotes/origin/main");
    const singleRunnerId = "00000000-0000-4000-8000-0000000000b9";
    const singleEnv = createRunnerEnvironment(
      singleClone,
      singleWorktreeBase,
      singleRunnerId,
      "Single Branch Runner",
    );
    const singleTaskPrep = createTaskPrep(singleEnv, singleClone, {
      taskId: "task-single-branch",
      taskTargetBranch: { remote: "origin", branch: "develop" },
    });
    const singleTaskError = await Effect.runPromise(
      Effect.flip(
        singleTaskPrep.prepare({
          workspaceId: "repo",
          taskId: "task-single-branch",
          role: "build",
          runtimeKind: "opencode",
        }),
      ),
    );
    expect(singleTaskError.message).toContain("remote.origin.fetch");
    expect(singleTaskError.message).toContain("config --add remote.origin.fetch");
    // No branch or worktree was created and user's fetch config stayed intact.
    expect(runGit(singleClone, ["branch", "--list", "odt/*"])).toBe("");
    expect(runGit(singleClone, ["worktree", "list", "--porcelain"])).not.toContain(
      "task-single-branch",
    );
    expect(runGit(singleClone, ["config", "--get-all", "remote.origin.fetch"])).toBe(
      originalFetchConfig,
    );

    // 5. Adding only `odt/*` mapping (still NOT mapping `develop`) lets full task AND Workspace
    // Session preparation succeed against `origin/develop` with verified upstreams!
    runGit(singleClone, [
      "config",
      "--add",
      "remote.origin.fetch",
      "+refs/heads/odt/*:refs/remotes/origin/odt/*",
    ]);
    const singlePreparedTask = await Effect.runPromise(
      singleTaskPrep.prepare({
        workspaceId: "repo",
        taskId: "task-single-branch",
        role: "build",
        runtimeKind: "opencode",
      }),
    );
    expect(runGit(singlePreparedTask.workingDirectory, ["rev-parse", "HEAD"])).toBe(
      fixture.initialDevelop,
    );
    const taskBranchName = runGit(singlePreparedTask.workingDirectory, [
      "rev-parse",
      "--abbrev-ref",
      "HEAD",
    ]);
    expect(
      runGit(singlePreparedTask.workingDirectory, [
        "rev-parse",
        "--abbrev-ref",
        "--symbolic-full-name",
        "@{upstream}",
      ]),
    ).toBe(`origin/${taskBranchName}`);

    const singleWs = await Effect.runPromise(
      withWorkspaceSessionTarget(
        {
          git: singleEnv.git,
          filesystem: singleEnv.filesystem,
          worktreeFiles: singleEnv.worktreeFiles,
          lifecycle: singleEnv.lifecycle,
          worktreeStart: singleEnv.worktreeStart,
          runners: singleEnv.runners.registry,
        },
        {
          owner: { workspaceId: "repo", sessionId: "session-single-branch" },
          destination: {
            location: "local_worktree",
            worktree: { mode: "from_name", name: "single-ws", branchName: "odt/single-ws" },
          },
          repoConfig: createWorkspaceRepoConfig(singleClone, singleRunnerId),
          targetBranch: { remote: "origin", branch: "develop" },
          runnerId: singleRunnerId,
        },
        (target, retain) => {
          retain();
          return Effect.succeed(target);
        },
      ),
    );
    expect(runGit(singleWs.workingDirectory, ["rev-parse", "HEAD"])).toBe(fixture.initialDevelop);
    expect(
      runGit(singleWs.workingDirectory, [
        "rev-parse",
        "--abbrev-ref",
        "--symbolic-full-name",
        "@{upstream}",
      ]),
    ).toBe("origin/odt/single-ws");
  });

  test("@{upstream} fetches remote tracked upstream including renamed tracking refs, skips local upstream and existing worktree, and stops on unmapped upstream", async () => {
    const fixture = await createTwoCloneFixture();
    const runnerBId = "00000000-0000-4000-8000-0000000000ba";
    let fetchAttempts = 0;

    const env = createRunnerEnvironment(
      fixture.cloneB,
      fixture.worktreeBaseB,
      runnerBId,
      "Upstream Runner",
      {
        gitWrap: (git) => ({
          ...git,
          fetchRemote: (repoPath, remote) =>
            Effect.suspend(() => {
              fetchAttempts += 1;
              return git.fetchRemote(repoPath, remote);
            }),
        }),
      },
    );

    // Clone B currently has `develop` checked out tracking `origin/develop`. Advance `develop` on remote.
    runGit(fixture.cloneA, ["checkout", "develop"]);
    const latestDevelop = await commitFile(
      fixture.cloneA,
      "develop.txt",
      "develop v2\n",
      "advance develop for upstream",
    );
    runGit(fixture.cloneA, ["push", "origin", "develop"]);

    // 1. Task with @{upstream} fetches origin and starts at the latest origin/develop commit.
    const upstreamPrep = createTaskPrep(env, fixture.cloneB, {
      taskId: "task-upstream-remote",
      taskTargetBranch: { branch: "@{upstream}" },
    });
    const preparedRemote = await Effect.runPromise(
      upstreamPrep.prepare({
        workspaceId: "repo",
        taskId: "task-upstream-remote",
        role: "build",
        runtimeKind: "opencode",
      }),
    );
    expect(fetchAttempts).toBe(1);
    expect(runGit(preparedRemote.workingDirectory, ["rev-parse", "HEAD"])).toBe(latestDevelop);

    // 2. Existing task worktree with @{upstream} stays offline-safe (no fetch even if remote is broken).
    runGit(fixture.cloneB, [
      "remote",
      "set-url",
      "origin",
      path.join(fixture.root, "unreachable-upstream.git"),
    ]);
    const reused = await Effect.runPromise(
      upstreamPrep.prepare({
        workspaceId: "repo",
        taskId: "task-upstream-remote",
        role: "build",
        runtimeKind: "opencode",
      }),
    );
    expect(reused.workingDirectory).toBe(preparedRemote.workingDirectory);
    expect(fetchAttempts).toBe(1);

    // 3. New task with @{upstream} fails clearly when the tracked remote is unreachable.
    const unreachablePrep = createTaskPrep(env, fixture.cloneB, {
      taskId: "task-upstream-unreachable",
      taskTargetBranch: { branch: "@{upstream}" },
    });
    const unreachableError = await Effect.runPromise(
      Effect.flip(
        unreachablePrep.prepare({
          workspaceId: "repo",
          taskId: "task-upstream-unreachable",
          role: "build",
          runtimeKind: "opencode",
        }),
      ),
    );
    expect(unreachableError.message).toContain("Upstream Runner");
    expect(unreachableError.message).toContain("@{upstream}");
    expect(unreachableError.message).toContain("git fetch origin failed");
    expect(fetchAttempts).toBe(2);

    // 4. Renamed tracking ref: `remote.origin.fetch` maps `refs/heads/main` -> `refs/remotes/origin/stable`,
    // while the remote ALSO has a distinct `refs/heads/stable` branch on a different commit!
    // `@{upstream}` must fetch remote `refs/heads/main` into `refs/remotes/origin/stable` and NEVER `refs/heads/stable`.
    runGit(fixture.cloneB, ["remote", "set-url", "origin", fixture.bareRemote]);
    runGit(fixture.cloneA, ["checkout", "-b", "stable", "main"]);
    const stableBranchCommit = await commitFile(
      fixture.cloneA,
      "stable.txt",
      "wrong stable branch\n",
      "create distinct remote stable branch",
    );
    runGit(fixture.cloneA, ["push", "origin", "stable"]);
    runGit(fixture.cloneA, ["checkout", "main"]);
    const mainLatestForRenamed = await commitFile(
      fixture.cloneA,
      "README.md",
      "main renamed tracking\n",
      "advance main for renamed tracking ref",
    );
    runGit(fixture.cloneA, ["push", "origin", "main"]);
    expect(mainLatestForRenamed).not.toBe(stableBranchCommit);

    runGit(fixture.cloneB, [
      "config",
      "--replace-all",
      "remote.origin.fetch",
      "+refs/heads/main:refs/remotes/origin/stable",
    ]);
    runGit(fixture.cloneB, ["config", "branch.develop.remote", "origin"]);
    runGit(fixture.cloneB, ["config", "branch.develop.merge", "refs/heads/main"]);
    const renamedPrep = createTaskPrep(env, fixture.cloneB, {
      taskId: "task-upstream-renamed",
      taskTargetBranch: { branch: "@{upstream}" },
    });
    const preparedRenamed = await Effect.runPromise(
      renamedPrep.prepare({
        workspaceId: "repo",
        taskId: "task-upstream-renamed",
        role: "build",
        runtimeKind: "opencode",
      }),
    );
    expect(runGit(preparedRenamed.workingDirectory, ["rev-parse", "HEAD"])).toBe(
      mainLatestForRenamed,
    );
    expect(fetchAttempts).toBe(3);

    // 5. Unmapped remote upstream (`branch.develop.merge = refs/heads/develop` not mapped by remote.origin.fetch)
    // stops before creation and explains why.
    runGit(fixture.cloneB, ["config", "branch.develop.merge", "refs/heads/develop"]);
    const unmappedPrep = createTaskPrep(env, fixture.cloneB, {
      taskId: "task-upstream-unmapped",
      taskTargetBranch: { branch: "@{upstream}" },
    });
    const unmappedError = await Effect.runPromise(
      Effect.flip(
        unmappedPrep.prepare({
          workspaceId: "repo",
          taskId: "task-upstream-unmapped",
          role: "build",
          runtimeKind: "opencode",
        }),
      ),
    );
    expect(unmappedError.message).toContain("Upstream Runner");
    expect(unmappedError.message).toContain("@{upstream}");
    expect(unmappedError.message).toContain("not mapped to a remote-tracking ref");
    expect(fetchAttempts).toBe(3);

    // 6. Local tracked upstream (`remote = "."`) does not fetch even when origin is unreachable.
    runGit(fixture.cloneB, [
      "remote",
      "set-url",
      "origin",
      path.join(fixture.root, "still-unreachable.git"),
    ]);
    runGit(fixture.cloneB, ["branch", "local-base", fixture.initialMain]);
    runGit(fixture.cloneB, ["branch", "--set-upstream-to=local-base", "develop"]);
    const localUpstreamPrep = createTaskPrep(env, fixture.cloneB, {
      taskId: "task-upstream-local",
      taskTargetBranch: { branch: "@{upstream}" },
    });
    const preparedLocal = await Effect.runPromise(
      localUpstreamPrep.prepare({
        workspaceId: "repo",
        taskId: "task-upstream-local",
        role: "build",
        runtimeKind: "opencode",
      }),
    );
    expect(fetchAttempts).toBe(3);
    expect(runGit(preparedLocal.workingDirectory, ["rev-parse", "HEAD"])).toBe(fixture.initialMain);
  });
});
