import {
  mergeActionSettingsConfig,
  unconfiguredGitProviderResolver,
} from "../../test-support/pull-request-sync-test-doubles";
import { workspaceLaunchModels } from "./test-support/workspace-launch-models";
import { invokeHostCommand } from "../../test-support/invoke-host-command";
import { createLocalSessionWorktreeRemoval } from "../runner-steps/workspaces/workspace-session-worktree-removal";
import { savedRepoSettingsReads } from "../../test-support/repo-settings-test-doubles";
import { createTestRunnerPorts } from "../../test-support/test-runner-ports";
import { admitProcessStarts } from "../../test-support/runner-link-stubs";
import {
  createCommandPtyTestDouble,
  createRunnerWorkspaceToolsTestDouble,
} from "../../test-support/runner-machine-test-ports";
import { passthroughSessionMcpService } from "../../test-support/agent-asset-test-doubles";
import { workspaceSessionOwnership } from "../../test-support/workspace-session-ownership";
import { TEST_RUNNER_ID } from "../../test-support/runner-id";
import { createDefaultGlobalConfig } from "../../config/global-config";
import { workspaceCheckoutCatalog } from "./test-support/workspace-checkout-catalog";
import { gitFixtureCommand, gitFixtureEnv } from "../../test-support/git-repository-fixture";
import { HostOperationError, HostValidationError } from "../../effect/host-errors";
import {
  withWorkspaceSessionTarget,
  type WorkspaceSessionDestination,
} from "./workspace-session-target";
import { createWorkspaceSessionImportService } from "./workspace-session-import-service";
import { createLiveSessionAdapterRegistry } from "../../adapters/agent-sessions/live-session-adapter-registry";
import {
  createAgentSessionRuntimeAdapterTestDouble,
  createClaudeSessionMetadataTestDouble,
} from "../../test-support/service-test-doubles";
import { removeWorkspaceSessionWorktree } from "./workspace-session-worktree-lifecycle";
import {
  createTaskSessionLifecycleCoordinator,
  createWorktreeGates,
} from "../tasks/worktrees/task-session-lifecycle-coordinator";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, test } from "bun:test";
import { execFileSync } from "node:child_process";
import {
  cp,
  lstat,
  mkdir,
  mkdtemp,
  readFile,
  realpath,
  readlink,
  rm,
  symlink,
  unlink,
  writeFile,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import {
  OPENCODE_RUNTIME_DESCRIPTOR,
  repoConfigSchema,
  type WorkspaceSession,
} from "@openducktor/contracts";
import { Deferred, Effect } from "effect";
import { z } from "zod";
import { createFilesystemAdapter } from "../../adapters/filesystem/filesystem-adapter";
import { createWorktreeFileAdapter } from "../../adapters/filesystem/worktree-file-adapter";
import { createGitCliAdapter } from "../../adapters/git/git-cli-adapter";
import {
  createSqliteTaskStoreHarness,
  type SqliteTaskStoreTestHarness,
} from "../../adapters/sqlite/sqlite-task-store-test-support";
import { createSqliteWorkspaceSessionStore } from "../../adapters/sqlite/sqlite-workspace-session-store";
import { createWorkspaceSessionCommandHandlers } from "../../interface/commands/workspace-session-command-handlers";
import {
  createEffectHostCommandRouter,
  toPromiseHostCommandRouter,
} from "../../interface/router/host-command-router";
import {
  createWorkspaceSessionService,
  type WorkspaceSessionServiceDependencies,
} from "./workspace-session-service";
import { createWorkspaceSessionOperationGate } from "./workspace-session-operation-gate";
import {
  createRunnerStoreTestPorts,
  createWorkspaceCheckoutsTestDouble,
} from "../../test-support/runner-store-test-doubles";
import { createMachinePaths } from "../../adapters/filesystem/machine-paths-adapter";
import { serviceOnTestRunner } from "../../test-support/test-runner";

// Without automatic maintenance, a commit starts one Git process instead of two.
const commitIdentity = [
  "-c",
  "maintenance.auto=false",
  "-c",
  "user.name=Workspace Test",
  "-c",
  "user.email=test@example.invalid",
  "-c",
  "commit.gpgsign=false",
];

const runGit = (cwd: string, ...args: string[]) =>
  execFileSync(gitFixtureCommand, args, {
    cwd,
    encoding: "utf8",
    env: gitFixtureEnv,
    stdio: ["ignore", "pipe", "pipe"],
  }).trim();

/**
 * Waits until `promise` settles, then checks that it failed with `expected`. The `rejects` matcher
 * holds the event loop while it waits, and Bun can then sleep after a `setImmediate` callback until
 * the next timer is due. Effect schedules its fibers with `setImmediate`, so a command that fails
 * after its last Git process can stall until the time limit of the test.
 */
const expectRejection = async (
  promise: Promise<unknown>,
  expected: string | RegExp,
): Promise<void> => {
  const [outcome] = await Promise.allSettled([promise]);
  expect(() => {
    if (outcome.status === "rejected") throw outcome.reason;
  }).toThrow(expected);
};

/** The error text of a rejected promise, or null when it resolves. */
const settle = (work: Promise<unknown>): Promise<string | null> => work.then(() => null, String);

const missingPathErrorSchema = z.object({ code: z.literal("ENOENT") });

describe("Workspace Session commands with real Git and SQLite", () => {
  let fixtureRoot: string;
  let fixtureRepoPath: string;
  let initialHead: string;
  let fixtureHead: string;
  let root: string;
  let repoPath: string;
  let database: SqliteTaskStoreTestHarness;
  const gitCommand = (...args: string[]) => runGit(repoPath, ...args);
  const registeredWorktreePaths = () =>
    runGit(repoPath, "worktree", "list", "--porcelain", "-z")
      .split("\0")
      .filter((field) => field.startsWith("worktree "))
      .map((field) => path.resolve(field.slice("worktree ".length)));
  // Git initialization and two commits spawn several processes on Windows.
  beforeAll(async () => {
    fixtureRoot = await realpath(
      await mkdtemp(path.join(tmpdir(), "odt-workspace-session-git-fixture-")),
    );
    fixtureRepoPath = path.join(fixtureRoot, "repository");
    await mkdir(fixtureRepoPath);
    runGit(fixtureRepoPath, "init", "--template=", "-b", "main");
    runGit(fixtureRepoPath, "config", "core.autocrlf", "false");
    runGit(fixtureRepoPath, "config", "core.eol", "lf");
    await writeFile(path.join(fixtureRepoPath, "tracked.txt"), "committed\n");
    await writeFile(path.join(fixtureRepoPath, ".gitignore"), ".env\n");
    runGit(fixtureRepoPath, "add", ".");
    runGit(fixtureRepoPath, ...commitIdentity, "commit", "-m", "Initial fixture");
    runGit(fixtureRepoPath, ...commitIdentity, "commit", "--allow-empty", "-m", "Current checkout");
    // SAFETY: rev-parse prints two full 40-character hashes in the requested order.
    [fixtureHead, initialHead] = runGit(fixtureRepoPath, "rev-parse", "HEAD", "HEAD~1").split(
      "\n",
    ) as [string, string];
  }, 10_000);
  afterAll(async () => {
    await rm(fixtureRoot, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
  });
  beforeEach(async () => {
    root = await realpath(await mkdtemp(path.join(tmpdir(), "odt-workspace-session-git-")));
    repoPath = path.join(root, "repository");
    await cp(fixtureRepoPath, repoPath, { recursive: true });
    database = await createSqliteTaskStoreHarness({ repoPath });
  });
  afterEach(async () => {
    await database.cleanup();
    // Windows keeps a junction locked during a recursive delete. Remove the link first.
    const aliasPath = path.join(root, "native-alias");
    try {
      if ((await lstat(aliasPath)).isSymbolicLink()) await unlink(aliasPath);
    } catch (error) {
      if (!missingPathErrorSchema.safeParse(error).success) throw error;
    }
    await rm(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
  });

  const setup = ({ actions = true } = {}) => {
    // Each action records the copied `.env` that the worktree held when it started.
    const actionRuns: Array<{ worktreePath: string; env: string | null }> = [];
    // The exit code of each action command.
    const actionCommand = { exit: (): Effect.Effect<number> => Effect.succeed(0) };
    const config = repoConfigSchema.parse({
      workspaceId: "fairnest",
      workspaceName: "Test",
      environment: {},
      checkouts: [
        {
          runnerId: TEST_RUNNER_ID,
          checkout: { repoPath, worktreeBasePath: path.join(root, "worktrees") },
        },
      ],
      defaultTargetBranch: { remote: null, branch: "main" },
      branchPrefix: "odt",
      worktreeCopyPaths: [".env"],
      hooks: { beforeWorktreeRemoval: [] },
      actions: actions
        ? {
            items: [
              {
                id: "install",
                icon: "build",
                name: "Install",
                command: "bun install",
                runOnWorktreeCreate: true,
                waitBeforeAgentStart: true,
              },
            ],
            defaultActionId: "install",
          }
        : { items: [], defaultActionId: null },
    });
    const git = createGitCliAdapter({
      resolveCommand: () => Effect.succeed(gitFixtureCommand),
      readEnv: () => gitFixtureEnv,
    });
    const worktreeFiles = createWorktreeFileAdapter();
    const filesystem = createFilesystemAdapter();
    const runner = createTestRunnerPorts(
      {
        git,
        filesystem,
        // The runner keeps its worktrees below the config root of the test.
        paths: createMachinePaths(root),
        // The runner keeps the checkout of the settings.
        store: createRunnerStoreTestPorts({
          checkouts: createWorkspaceCheckoutsTestDouble([
            { workspaceId: "fairnest", repoPath, worktreeBasePath: path.join(root, "worktrees") },
          ]),
        }),
        worktreeFiles,
        workspaceTools: createRunnerWorkspaceToolsTestDouble({
          terminalPty: createCommandPtyTestDouble(({ cwd }) =>
            Effect.promise(async () => {
              const env = await readFile(path.join(cwd, ".env"), "utf8").catch(() => null);
              actionRuns.push({ worktreePath: cwd, env });
            }).pipe(Effect.andThen(actionCommand.exit())),
          ),
        }),
      },
      admitProcessStarts,
    );
    const targetDependencies = {
      git,
      filesystem,
      checkoutReads: runner.checkoutReads,
      worktreeStart: runner.worktreeStart,
      sessionWorktrees: runner.sessionWorktrees,
      ownerPaths: runner.taskCleanup,
      worktreeFiles,
    };
    const store = createSqliteWorkspaceSessionStore(database);
    const dependencies: WorkspaceSessionServiceDependencies = {
      ...workspaceLaunchModels(),
      gitProviderResolver: unconfiguredGitProviderResolver,
      settingsConfig: mergeActionSettingsConfig("archive_and_remove_worktree"),
      hasQueuedMessages: () => false,
      sessionMcp: passthroughSessionMcpService(),
      taskOwnership: database.taskOwnership,
      checkoutSettings: {
        readConfig: () =>
          Effect.succeed({
            ...createDefaultGlobalConfig(),
            workspaces: { [config.workspaceId]: config },
          }),
      },
      claudeSessionMetadata: createClaudeSessionMetadataTestDouble(),
      runtimeAdmission: { admit: (_kind, work) => work },
      runForkSourceOperation: (_target, work) => work,
      browserTabs: { closeOwnerTabs: () => Effect.succeed(false) },
      terminalService: {
        acquireWorkspaceSessionCleanup: () => Effect.succeed({ closedTerminalIds: [] }),
      },
      lifecycle: createTaskSessionLifecycleCoordinator(createWorktreeGates()),
      operationGate: createWorkspaceSessionOperationGate(),
      hasUnresolvedHandoff: () => false,
      sessionTitleGate: createWorkspaceSessionOperationGate(),
      isTitleSyncPending: () => false,
      markTitleSyncPending: () => {},
      ...targetDependencies,
      store,
      settings: {
        ...savedRepoSettingsReads(config),
        getWorkspaceCatalog: () => Effect.succeed(workspaceCheckoutCatalog("fairnest", repoPath)),
        listCustomAgentRoles: () => Effect.succeed([]),
      },
      runtime: {
        requireReady: () =>
          Effect.succeed({
            kind: "opencode",
            runtimeId: "test-runtime",
            runtimeRoute: { type: "local_http", endpoint: "http://localhost:1234" },
            startedAt: "2026-09-07T00:00:00Z",
            descriptor: OPENCODE_RUNTIME_DESCRIPTOR,
          }),
      },
      live: {
        hasScheduledAutoResume: () => Effect.succeed(false),
        forkSession: () => Effect.die(new Error("unexpected fork")),
        resumeSession: (request) =>
          Effect.succeed({
            runnerId: request.runnerId,
            externalSessionId: request.externalSessionId,
            runtimeKind: request.runtimeKind,
            workingDirectory: request.workingDirectory,
            startedAt: "2026-09-07T00:00:00Z",
            status: "idle" as const,
          }),
        startSession: (input) =>
          Effect.succeed({
            runnerId: input.runnerId,
            externalSessionId: "native-1",
            runtimeKind: input.runtimeKind,
            workingDirectory: input.workingDirectory,
            startedAt: "2026-09-07T00:00:00Z",
            status: "idle",
          }),
        releaseSession: () => Effect.void,
        stopSession: () => Effect.die(new Error("Idle sessions must not be stopped")),
        updateSessionTitle: () => Effect.die(new Error("Unexpected live session title update")),
        read: (ref) => Effect.succeed({ type: "missing", ref }),
      },
    };
    const service = createWorkspaceSessionService(dependencies);
    const router = toPromiseHostCommandRouter(
      createEffectHostCommandRouter({
        runnerId: TEST_RUNNER_ID,
        handlers: createWorkspaceSessionCommandHandlers(service, () => Effect.void),
      }),
    );
    type SeedInput = {
      workspaceId: string;
      runtimeKind: "opencode";
      selectedModel: { runtimeKind: "opencode"; providerId: string; modelId: string };
      customAgentRoleId: string | null;
      manualTitle: string | null;
      targetBranch: { remote?: string; branch: string };
    } & WorkspaceSessionDestination;
    const createInput: Extract<SeedInput, { location: "local_worktree" }> = {
      workspaceId: "fairnest",
      runtimeKind: "opencode",
      selectedModel: { runtimeKind: "opencode", providerId: "provider", modelId: "model" },
      customAgentRoleId: null,
      location: "local_worktree",
      worktree: { mode: "from_name", name: "named-chat", branchName: null },
      manualTitle: null,
      targetBranch: { branch: "main" },
    };
    const create = (input: SeedInput) => {
      const sessionId = crypto.randomUUID();
      const now = Date.now();
      return Effect.runPromise(
        withWorkspaceSessionTarget(
          dependencies,
          {
            owner: { workspaceId: input.workspaceId, sessionId },
            destination: input,
            repoConfig: config,
            targetBranch: input.targetBranch,
          },
          (executionTarget, retainTarget) =>
            store
              .create({
                workspaceId: input.workspaceId,
                session: {
                  id: sessionId,
                  runnerId: TEST_RUNNER_ID,
                  runtimeKind: input.runtimeKind,
                  selectedModel: input.selectedModel,
                  externalSessionId: null,
                  executionTarget,
                  targetBranch: input.targetBranch,
                  roleSnapshot: null,
                  manualTitle: input.manualTitle,
                  generatedTitle: null,
                  createdAt: now,
                  lastActivityAt: now,
                  updatedAt: now,
                  archivedAt: null,
                },
              })
              .pipe(
                Effect.tap(() => Effect.sync(retainTarget)),
                Effect.map((session) => ({ session })),
              ),
        ),
      );
    };
    return {
      router,
      create,
      createInput,
      targetDependencies,
      dependencies,
      actionRuns,
      actionCommand,
      config,
    };
  };

  /** Holds the first worktree creation from `entered` until `release`. */
  const holdFirstWorktreeCreation = ({ targetDependencies: { git } }: ReturnType<typeof setup>) => {
    const entered = Effect.runSync(Deferred.make<void>());
    const release = Effect.runSync(Deferred.make<void>());
    const createWorktree = git.createWorktree;
    let first = true;
    git.createWorktree = (...args) =>
      Effect.gen(function* () {
        if (first) {
          first = false;
          yield* Deferred.succeed(entered, undefined);
          yield* Deferred.await(release);
        }
        yield* createWorktree(...args);
      });
    return { entered, release };
  };

  // This case creates two real worktrees and commits in the source checkout.
  test("forks a worktree at the source committed HEAD with configured setup", async () => {
    await writeFile(path.join(repoPath, ".env"), "ROOT_ENV=1\n");
    const h = setup();
    gitCommand("branch", "release", "main~1");
    const targetBranch = { branch: "release" };
    const draft = await h.create({
      ...h.createInput,
      targetBranch,
    });
    await invokeHostCommand(h.router, "workspace_session_start", {
      workspaceId: "fairnest",
      sessionId: draft.session.id,
    });
    const source = draft.session.executionTarget.workingDirectory;
    await writeFile(path.join(source, "tracked.txt"), "source commit\n");
    runGit(source, ...commitIdentity, "commit", "-am", "Source checkout change");
    const sourceHead = runGit(source, "rev-parse", "HEAD");
    await writeFile(path.join(source, "tracked.txt"), "uncommitted source change\n");
    await writeFile(path.join(source, ".env"), "SOURCE_ENV=1\n");
    const service = createWorkspaceSessionService({
      ...h.dependencies,
      live: {
        ...h.dependencies.live,
        forkSession: (request) =>
          Effect.gen(function* () {
            expect(request.sourceWorkingDirectory).toBe(source);
            const destination = yield* h.dependencies.git.canonicalizePath(
              request.workingDirectory,
            );
            // Runtime directory reads use a separate fiber at the native Promise boundary.
            yield* Effect.promise(() =>
              Effect.runPromise(h.dependencies.lifecycle.runWorktreeRead(destination, Effect.void)),
            );
            return {
              runnerId: request.runnerId,
              externalSessionId: "fork-native",
              runtimeKind: request.runtimeKind,
              workingDirectory: destination,
              startedAt: "2026-10-22T12:00:00Z",
              status: "idle" as const,
            };
          }),
      },
    });
    const fork = await Effect.runPromise(
      service.fork({
        workspaceId: "fairnest",
        sessionId: draft.session.id,
        forkPoint: { messageId: "completed-reply" },
        destination: { kind: "new_worktree", name: "forked-chat", branchName: "odt/forked-chat" },
      }),
    );
    const destination = fork.record.executionTarget.workingDirectory;
    expect(fork.record.targetBranch).toEqual(targetBranch);
    expect(runGit(destination, "rev-parse", "HEAD")).toBe(sourceHead);
    expect(runGit(repoPath, "rev-parse", "HEAD")).toBe(fixtureHead);
    expect(await readFile(path.join(destination, "tracked.txt"), "utf8")).toBe("source commit\n");
    expect(await readFile(path.join(source, "tracked.txt"), "utf8")).toBe(
      "uncommitted source change\n",
    );
    expect(h.actionRuns.at(-1)).toEqual({ worktreePath: destination, env: "ROOT_ENV=1\n" });
    expect(
      (
        await Effect.runPromise(
          service.get({ workspaceId: "fairnest", sessionId: draft.session.id }),
        )
      ).executionTarget,
    ).toEqual(draft.session.executionTarget);
  }, 10_000);

  // This case copies a real repository and creates a worktree with Git on Windows.
  test("creates from_branch at the selected branch HEAD instead of the source checkout HEAD", async () => {
    await writeFile(path.join(repoPath, ".env"), "TEST_VALUE=local\n");
    const h = setup({ actions: false });
    gitCommand("branch", "feature/existing", "main~1");
    const { session } = await h.create({
      ...h.createInput,
      worktree: { mode: "from_branch", name: "existing-review", branchName: "feature/existing" },
    });
    const directory = session.executionTarget.workingDirectory;
    expect(
      gitCommand("-C", directory, "rev-parse", "HEAD", "--symbolic-full-name", "HEAD").split("\n"),
    ).toEqual([initialHead, "refs/heads/feature/existing"]);
    expect(session.executionTarget).toMatchObject({
      kind: "local_worktree",
      branchName: "feature/existing",
      worktreeState: "present",
    });
    expect(directory).toBe(path.join(root, "worktrees", "workspace-sessions", "existing-review"));
  }, 10_000);

  const existingWorktreeInput = (h: ReturnType<typeof setup>, workingDirectory: string) => {
    const { worktree: _worktree, ...fields } = h.createInput;
    return {
      ...fields,
      location: "existing_worktree" as const,
      existingWorktree: { workingDirectory },
    };
  };

  // Each case adds real worktrees with several Git processes.
  test("lists worktrees and preserves a shared checkout through chat creation and archive", async () => {
    const h = setup();
    const external = path.join(root, "external");
    const detached = path.join(root, "detached");
    const gone = path.join(root, "gone");
    gitCommand("worktree", "add", "-b", "external", external, "main");
    gitCommand("worktree", "add", "--detach", detached, "main");
    gitCommand("worktree", "add", "-b", "gone", gone, "main");
    await rm(gone, { recursive: true, force: true });

    expect(
      await invokeHostCommand(h.router, "workspace_session_worktrees_list", {
        runnerId: TEST_RUNNER_ID,
        workspaceId: "fairnest",
      }),
    ).toEqual({
      worktrees: [
        { workingDirectory: detached, branchName: null },
        { workingDirectory: external, branchName: "external" },
      ],
    });

    await writeFile(path.join(external, "tracked.txt"), "local change\n");
    await writeFile(path.join(external, "notes.txt"), "untracked\n");
    // A branch change after selection is valid. The chat saves the branch present at creation.
    runGit(external, "switch", "-c", "renamed");
    const before = registeredWorktreePaths();
    const input = existingWorktreeInput(h, external);
    const first = await h.create(input);
    const second = await h.create(input);

    for (const created of [first, second])
      expect(created.session.executionTarget).toEqual({
        kind: "local_worktree",
        workingDirectory: external,
        branchName: "renamed",
        worktreeState: "present",
      });
    expect(first.session.id).not.toBe(second.session.id);
    expect(first.session.externalSessionId).toBeNull();
    const ref = { workspaceId: "fairnest", sessionId: first.session.id };

    expect(
      await invokeHostCommand(h.router, "workspace_session_archive_preview", ref),
    ).toMatchObject({
      branchName: "renamed",
      sharedWith: [{ workspaceId: "fairnest", sessionId: second.session.id }],
      taskOwners: [],
    });
    await expectRejection(
      invokeHostCommand(h.router, "workspace_session_archive", {
        ...ref,
        removeWorktree: true,
        worktreeConfirmation: { workingDirectory: external, branchName: "renamed" },
      }),
      "Saved sessions work in a removed worktree",
    );
    const archived = await invokeHostCommand(h.router, "workspace_session_archive", ref);

    expect(archived.archivedAt).not.toBeNull();
    expect(archived.executionTarget).toEqual(first.session.executionTarget);
    expect(registeredWorktreePaths()).toEqual(before);
    expect(runGit(external, "branch", "--show-current")).toBe("renamed");
    expect(await readFile(path.join(external, "tracked.txt"), "utf8")).toBe("local change\n");
    expect(await readFile(path.join(external, "notes.txt"), "utf8")).toBe("untracked\n");
    expect(h.actionRuns).toEqual([]);
    expect(gitCommand("branch", "--list", "odt/*")).toBe("");
  }, 15_000);

  test("rejects a stale existing worktree choice and keeps the directory", async () => {
    const h = setup();
    const other = path.join(root, "other-repository");
    await mkdir(other);
    runGit(other, "init", "-b", "main");
    const create = (workingDirectory: string) =>
      settle(h.create(existingWorktreeInput(h, workingDirectory)));

    expect(await create(path.join(root, "missing"))).toContain("Worktree directory is missing");
    expect(await create(other)).toContain("is not a registered worktree of this repository");
    expect(await create(repoPath)).toContain("is the current checkout");
    expect(runGit(other, "rev-parse", "--is-inside-work-tree")).toBe("true");
    expect(
      await invokeHostCommand(h.router, "workspace_session_list_active", {
        workspaceId: "fairnest",
      }),
    ).toEqual([]);
  }, 15_000);

  test("an existing worktree chat waits for setup at that path and reports its rollback", async () => {
    await writeFile(path.join(repoPath, ".env"), "TEST_VALUE=local\n");
    const h = setup();
    const entered = Effect.runSync(Deferred.make<void>());
    const release = Effect.runSync(Deferred.make<void>());
    h.actionCommand.exit = () =>
      Deferred.succeed(entered, undefined).pipe(
        Effect.andThen(Deferred.await(release)),
        Effect.as(1),
      );
    const settingUp = settle(h.create(h.createInput));
    await Effect.runPromise(Deferred.await(entered));
    const directory = path.join(root, "worktrees", "workspace-sessions", "named-chat");
    expect(registeredWorktreePaths()).toContain(directory);
    // The existing worktree chat resolves its guard path just before it waits for the setup.
    const guarding = Effect.runSync(Deferred.make<void>());
    const { worktreeFiles } = h.targetDependencies;
    const resolveRemovalPath = worktreeFiles.resolveWorktreeRemovalPath;
    worktreeFiles.resolveWorktreeRemovalPath = (value) =>
      resolveRemovalPath(value).pipe(Effect.tap(() => Deferred.succeed(guarding, undefined)));
    const adopting = settle(h.create(existingWorktreeInput(h, directory)));
    await Effect.runPromise(Deferred.await(guarding));
    await Effect.runPromise(Deferred.succeed(release, undefined));

    expect(await settingUp).toContain('"Install" stopped with exit code 1.');
    expect(await adopting).toContain("Worktree directory is missing");
    expect(registeredWorktreePaths()).not.toContain(directory);
    expect(
      await invokeHostCommand(h.router, "workspace_session_list_active", {
        workspaceId: "fairnest",
      }),
    ).toEqual([]);
  }, 15_000);

  // Competing requests run two real Git worktree operations and SQLite writes on Windows.
  test("a failed create leaves a competing chat's real worktree and files intact", async () => {
    await writeFile(path.join(repoPath, ".env"), "TEST_VALUE=local\n");
    const h = setup({ actions: false });
    const { entered, release } = holdFirstWorktreeCreation(h);
    const loser = settle(h.create(h.createInput));
    try {
      await Effect.runPromise(Deferred.await(entered));
      const winner = await h.create(h.createInput);
      const directory = winner.session.executionTarget.workingDirectory;
      expect(winner.session.executionTarget).toMatchObject({
        kind: "local_worktree",
        branchName: "odt/named-chat",
      });
      await writeFile(path.join(directory, "owned.txt"), "Keep the winning request's file.");
      await Effect.runPromise(Deferred.succeed(release, undefined));
      expect(await loser).toContain("Git did not confirm worktree creation");
      expect(await readFile(path.join(directory, "owned.txt"), "utf8")).toBe(
        "Keep the winning request's file.",
      );
      expect(registeredWorktreePaths()).toContain(directory);
      expect(runGit(directory, "symbolic-ref", "HEAD")).toBe("refs/heads/odt/named-chat");
      expect(
        await invokeHostCommand(h.router, "workspace_session_list_active", {
          workspaceId: "fairnest",
        }),
      ).toEqual([winner.session]);
    } finally {
      await Effect.runPromise(Deferred.succeed(release, undefined));
      await loser;
    }
  }, 15_000);

  test("a new chat waits for a restore of the same directory and then leaves it intact", async () => {
    await writeFile(path.join(repoPath, ".env"), "TEST_VALUE=local\n");
    const h = setup({ actions: false });
    const archived = await saveWorktreeSession({
      kind: "local_worktree",
      workingDirectory: path.join(root, "worktrees", "workspace-sessions", "named-chat"),
      branchName: "odt/named-chat",
      worktreeState: "removed",
    });
    const ref = { workspaceId: "fairnest", sessionId: archived.id };
    const { entered, release } = holdFirstWorktreeCreation(h);
    const restore = invokeHostCommand(h.router, "workspace_session_restore", ref);
    await Effect.runPromise(Deferred.await(entered));
    // The new chat resolves its guard path just before it waits for the restore guard.
    const guarding = Effect.runSync(Deferred.make<void>());
    const { worktreeFiles } = h.targetDependencies;
    const resolveRemovalPath = worktreeFiles.resolveWorktreeRemovalPath;
    worktreeFiles.resolveWorktreeRemovalPath = (value) =>
      resolveRemovalPath(value).pipe(Effect.tap(() => Deferred.succeed(guarding, undefined)));
    const competing = settle(h.create(h.createInput));
    await Effect.runPromise(Deferred.await(guarding));
    await Effect.runPromise(Deferred.succeed(release, undefined));
    const restored = await restore;
    const directory = restored.executionTarget.workingDirectory;
    await writeFile(path.join(directory, "owned.txt"), "Keep the restored chat's file.");
    expect(await competing).toContain("Worktree directory already exists");
    expect(await readFile(path.join(directory, "owned.txt"), "utf8")).toBe(
      "Keep the restored chat's file.",
    );
    expect(registeredWorktreePaths()).toContain(directory);
    expect(gitCommand("branch", "--list", "odt/named-chat")).toContain("odt/named-chat");
    expect(restored.archivedAt).toBeNull();
    expect(
      await invokeHostCommand(h.router, "workspace_session_list_active", {
        workspaceId: "fairnest",
      }),
    ).toEqual([restored]);
  }, 15_000);

  // Real Git worktree commands and SQLite writes can exceed the host suite limit on Windows.
  test("creates a named worktree from the selected branch and preserves the dirty checkout", async () => {
    await writeFile(path.join(repoPath, ".env"), "TEST_VALUE=local\n");
    await writeFile(path.join(repoPath, "tracked.txt"), "uncommitted\n");
    await writeFile(path.join(repoPath, "staged.txt"), "staged\n");
    gitCommand("add", "staged.txt");
    await writeFile(path.join(repoPath, "untracked.txt"), "untracked\n");
    const sourceStatus = gitCommand("status", "--porcelain");
    const h = setup();
    gitCommand("branch", "release", initialHead);
    // A tag with the same name points to a different commit.
    gitCommand("tag", "release", fixtureHead);
    const targetBranch = { branch: "release" };
    const branchName = "feature/archive-review";
    const { session } = await h.create({
      ...h.createInput,
      targetBranch,
      worktree: { mode: "from_name", name: "different-directory-name", branchName },
    });
    const directory = session.executionTarget.workingDirectory;
    expect(session.targetBranch).toEqual(targetBranch);
    expect(await readFile(path.join(directory, "tracked.txt"), "utf8")).toBe("committed\n");
    expect(await readFile(path.join(repoPath, "tracked.txt"), "utf8")).toBe("uncommitted\n");
    expect(gitCommand("status", "--porcelain")).toBe(sourceStatus);
    for (const file of ["staged.txt", "untracked.txt"]) {
      await expect(readFile(path.join(directory, file), "utf8")).rejects.toThrow("ENOENT");
    }
    expect(await readFile(path.join(directory, ".env"), "utf8")).toBe("TEST_VALUE=local\n");
    expect(h.actionRuns).toEqual([{ worktreePath: directory, env: "TEST_VALUE=local\n" }]);
    expect(
      gitCommand("-C", directory, "rev-parse", "HEAD", "--symbolic-full-name", "HEAD").split("\n"),
    ).toEqual([initialHead, `refs/heads/${branchName}`]);
    expect(directory).toBe(await realpath(directory));
    expect(directory).toBe(
      path.join(root, "worktrees", "workspace-sessions", "different-directory-name"),
    );
  }, 15_000);

  const saveWorktreeSession = (
    executionTarget: Extract<WorkspaceSession["executionTarget"], { kind: "local_worktree" }>,
    externalSessionId: string | null = null,
  ) =>
    Effect.runPromise(
      createSqliteWorkspaceSessionStore(database).create({
        ...database.scope,
        ...(externalSessionId !== null && {
          ownershipScope: workspaceSessionOwnership(database.scope),
        }),
        session: {
          id: crypto.randomUUID(),
          runnerId: TEST_RUNNER_ID,
          runtimeKind: "opencode",
          externalSessionId,
          executionTarget,
          roleSnapshot: null,
          selectedModel: null,
          generatedTitle: null,
          manualTitle: null,
          targetBranch: null,
          createdAt: 1,
          updatedAt: 2,
          archivedAt: executionTarget.worktreeState === "removed" ? 2 : null,
        },
      }),
    );

  // The archive and restore use real Git worktrees, commits, and SQLite on Windows.
  test("archives a named worktree and restores it from the advanced default branch", async () => {
    const h = setup();
    const branchName = "feature/archive-review";
    const directory = path.join(root, "worktrees", "workspace-sessions", "archive-review");
    gitCommand("worktree", "add", "-b", branchName, directory);
    gitCommand(
      "-C",
      directory,
      ...commitIdentity,
      "commit",
      "--allow-empty",
      "-m",
      "Branch-only commit",
    );
    await writeFile(path.join(directory, "tracked.txt"), "discard this edit\n");
    await writeFile(path.join(directory, "untracked.txt"), "discard this file\n");
    const session = await saveWorktreeSession({
      kind: "local_worktree",
      workingDirectory: directory,
      branchName,
      worktreeState: "present",
    });
    const ref = { workspaceId: "fairnest", sessionId: session.id };
    const archived = await invokeHostCommand(h.router, "workspace_session_archive", {
      ...ref,
      confirmStop: true,
      removeWorktree: true,
      worktreeConfirmation: { workingDirectory: directory, branchName },
    });
    expect(archived.executionTarget).toMatchObject({
      kind: "local_worktree",
      branchName,
      worktreeState: "removed",
    });
    expect(registeredWorktreePaths()).not.toContain(directory);
    expect(gitCommand("branch", "--list", branchName)).toBe("");
    await expect(readFile(path.join(directory, "tracked.txt"), "utf8")).rejects.toThrow();
    expect(
      await invokeHostCommand(h.router, "workspace_session_list_archived", {
        workspaceId: "fairnest",
      }),
    ).toEqual([archived]);
    expect(
      await invokeHostCommand(h.router, "workspace_session_ids_list", {
        workspaceId: "fairnest",
      }),
    ).toEqual([archived.id]);
    await expectRejection(
      invokeHostCommand(h.router, "workspace_session_ids_list", {}),
      "workspaceId",
    );

    await writeFile(path.join(repoPath, ".env"), "TEST_VALUE=local\n");
    const sibling = await Effect.runPromise(
      createSqliteWorkspaceSessionStore(database).create({
        workspaceId: "fairnest",
        session: { ...archived, id: crypto.randomUUID() },
      }),
    );
    await writeFile(path.join(repoPath, "tracked.txt"), "new default branch content\n");
    gitCommand(...commitIdentity, "commit", "-a", "-m", "Advance default branch");
    const defaultHead = gitCommand("rev-parse", "main");
    gitCommand("checkout", "-b", "other-checkout", "main~1");
    const restored = await invokeHostCommand(h.router, "workspace_session_restore", ref);
    expect(restored.executionTarget).toMatchObject({
      kind: "local_worktree",
      branchName,
      worktreeState: "present",
    });
    expect(restored.archivedAt).toBeNull();
    expect(
      gitCommand("-C", directory, "rev-parse", "HEAD", "--symbolic-full-name", "HEAD").split("\n"),
    ).toEqual([defaultHead, `refs/heads/${branchName}`]);
    expect(await readFile(path.join(directory, "tracked.txt"), "utf8")).toBe(
      "new default branch content\n",
    );
    expect(await readFile(path.join(directory, ".env"), "utf8")).toBe("TEST_VALUE=local\n");
    expect(h.actionRuns).toEqual([{ worktreePath: directory, env: "TEST_VALUE=local\n" }]);
    await expect(readFile(path.join(directory, "untracked.txt"), "utf8")).rejects.toThrow();
    await writeFile(path.join(directory, "tracked.txt"), "Keep the restored chat's edit.\n");
    gitCommand("-C", directory, "checkout", "-b", "feature/current-chat");
    await writeFile(path.join(repoPath, ".env"), "CHANGED_SOURCE=1\n");
    const restoredSibling = await invokeHostCommand(h.router, "workspace_session_restore", {
      workspaceId: "fairnest",
      sessionId: sibling.id,
    });
    expect(restoredSibling.archivedAt).toBeNull();
    expect(restoredSibling.executionTarget).toEqual(restored.executionTarget);
    expect(await readFile(path.join(directory, "tracked.txt"), "utf8")).toBe(
      "Keep the restored chat's edit.\n",
    );
    expect(await readFile(path.join(directory, ".env"), "utf8")).toBe("TEST_VALUE=local\n");
    expect(h.actionRuns).toHaveLength(1);
    expect(gitCommand("-C", directory, "rev-parse", "HEAD")).toBe(defaultHead);
    expect(gitCommand("-C", directory, "branch", "--show-current")).toBe("feature/current-chat");
  }, 15_000);

  // The repository fixture and the restore use real Git and SQLite on Windows.
  test.each(["unrelated repository", "plain directory"] as const)(
    "restore keeps a replacement %s and its archived record unchanged",
    async (replacement) => {
      const h = setup({ actions: false });
      const directory = path.join(root, "replacement-checkout");
      const archived = await saveWorktreeSession({
        kind: "local_worktree",
        workingDirectory: directory,
        branchName: "odt/named-chat",
        worktreeState: "removed",
      });
      const ref = { workspaceId: "fairnest", sessionId: archived.id };
      await mkdir(directory);
      if (replacement === "unrelated repository") runGit(directory, "init", "-b", "main");
      const retainedFile = path.join(directory, "retained.txt");
      await writeFile(retainedFile, "Keep this replacement checkout.\n");

      await expectRejection(
        invokeHostCommand(h.router, "workspace_session_restore", ref),
        replacement === "plain directory" ? "is not a Git checkout" : "not a registered worktree",
      );

      expect(await invokeHostCommand(h.router, "workspace_session_get", ref)).toEqual(archived);
      expect(await readFile(retainedFile, "utf8")).toBe("Keep this replacement checkout.\n");
    },
    15_000,
  );

  // Each case creates one real worktree.
  test.each([
    { local: "the merged commits", removed: true },
    { local: "fewer commits than the pull request", removed: true },
    { local: "a commit after the merge", removed: false },
    { local: "another branch checked out", removed: false },
    { local: "a detached HEAD", removed: false },
    { local: "a merged commit that Git never fetched", removed: false },
    { local: "no known merged commit", removed: false },
  ])("an archive after a merge loses no commit with $local", async ({ local, removed }) => {
    await writeFile(path.join(repoPath, ".env"), "ROOT_ENV=1\n");
    const h = setup({ actions: false });
    const { session } = await h.create(h.createInput);
    const { workingDirectory } = session.executionTarget;
    const branch = "odt/named-chat";
    const commit = (message: string) => {
      runGit(workingDirectory, ...commitIdentity, "commit", "--allow-empty", "-m", message);
      return runGit(workingDirectory, "rev-parse", "HEAD");
    };
    let mergedHeadOid: string | null = commit("Pull request work");
    let tip = mergedHeadOid;
    let keptBranch = branch;
    if (local === "fewer commits than the pull request") {
      // The provider commit is not in the branch, so create it without a checkout and a reset.
      mergedHeadOid = runGit(
        workingDirectory,
        ...commitIdentity,
        "commit-tree",
        "HEAD^{tree}",
        "-p",
        "HEAD",
        "-m",
        "Update from the provider",
      );
    } else if (local === "a commit after the merge") {
      tip = commit("Late work");
    } else if (local === "another branch checked out") {
      keptBranch = "other-work";
      runGit(workingDirectory, "switch", "-c", keptBranch);
      tip = commit("Other work");
    } else if (local === "a detached HEAD") {
      runGit(workingDirectory, "switch", "--detach");
    } else if (local === "a merged commit that Git never fetched") {
      mergedHeadOid = "a".repeat(40);
    } else if (local === "no known merged commit") {
      mergedHeadOid = null;
    }

    const result = await Effect.runPromise(
      createWorkspaceSessionService(h.dependencies).archiveOnMergedPullRequest({
        workspaceId: "fairnest",
        sessionId: session.id,
        action: "archive_and_remove_worktree",
        mergedHeadOid,
      }),
    );

    expect(result).toMatchObject({
      outcome: "archived",
      session: { executionTarget: { worktreeState: removed ? "removed" : "present" } },
    });
    expect(registeredWorktreePaths().includes(path.resolve(workingDirectory))).toBe(!removed);
    expect(gitCommand("branch", "--list", branch) === "").toBe(removed);
    if (!removed) expect(gitCommand("rev-parse", keptBranch)).toBe(tip);
  });

  // Each case creates one real worktree.
  test.each([
    { local: "no commit", removed: true },
    { local: "a commit on the remote branch", removed: true },
    { local: "a commit in the merged pull request", removed: true },
    { local: "a commit that exists only here", removed: false },
    { local: "uncommitted changes", removed: false },
    { local: "a reused worktree", removed: false },
    { local: "a runner that cannot check the last commit", removed: false },
  ])("the cleanup of a Routine loses no work with $local", async ({ local, removed }) => {
    await writeFile(path.join(repoPath, ".env"), "ROOT_ENV=1\n");
    const h = setup({ actions: false });
    const { session } = await h.create(h.createInput);
    const { workingDirectory } = session.executionTarget;
    const branch = "odt/named-chat";
    let mergedHead: string | null = null;
    if (local.startsWith("a commit")) {
      runGit(workingDirectory, ...commitIdentity, "commit", "--allow-empty", "-m", "Work");
      const tip = runGit(workingDirectory, "rev-parse", "HEAD");
      if (local === "a commit on the remote branch")
        gitCommand("update-ref", `refs/remotes/origin/${branch}`, tip);
      if (local === "a commit in the merged pull request") mergedHead = tip;
    }
    if (local === "uncommitted changes")
      await writeFile(path.join(workingDirectory, "notes.txt"), "keep");
    const { store } = h.dependencies;
    const dependencies: typeof h.dependencies = {
      ...h.dependencies,
      store: {
        ...store,
        readWorktreeOrigin: () =>
          Effect.succeed(local === "a reused worktree" ? "reused" : "created_for_session"),
      },
      sessionWorktrees: {
        ...h.dependencies.sessionWorktrees,
        checksProvedHead: () =>
          Effect.succeed(local !== "a runner that cannot check the last commit"),
      },
    };
    const service = createWorkspaceSessionService(dependencies);
    const input = {
      workspaceId: "fairnest",
      sessionId: session.id,
      readMergedHead: () => Effect.succeed(mergedHead),
      hasOtherWork: Effect.succeed(false),
    };
    // A session with planned work, or with work that only another host sees, stays.
    expect(
      await Effect.runPromise(
        service.archiveFinished({ ...input, hasOtherWork: Effect.succeed(true) }),
      ),
    ).toBeNull();
    expect(
      await Effect.runPromise(
        createWorkspaceSessionService({
          ...dependencies,
          // The plan belongs to an agent that started.
          store: {
            ...dependencies.store,
            get: (ref) =>
              dependencies.store
                .get(ref)
                .pipe(Effect.map((saved) => ({ ...saved, externalSessionId: "native" }))),
          },
          live: {
            ...dependencies.live,
            read: (ref) => Effect.succeed({ type: "missing", ref }),
            hasScheduledAutoResume: () => Effect.succeed(true),
          },
        }).archiveFinished(input),
      ),
    ).toBeNull();
    const archived = await Effect.runPromise(service.archiveFinished(input));

    expect(archived).toMatchObject({
      archivedAt: expect.any(Number),
      executionTarget: { worktreeState: removed ? "removed" : "present" },
    });
    expect(registeredWorktreePaths().includes(path.resolve(workingDirectory))).toBe(!removed);
    expect(gitCommand("branch", "--list", branch) === "").toBe(removed);
  });

  // Each case creates one real worktree.
  test.each([
    { change: "a new file", at: "the second check" },
    { change: "a new file", at: "the removal" },
    { change: "a new commit", at: "the removal" },
    { change: "another branch", at: "the second check" },
    { change: "another branch", at: "the removal" },
  ])("an archive without a user keeps $change that comes before $at", async ({ change, at }) => {
    await writeFile(path.join(repoPath, ".env"), "ROOT_ENV=1\n");
    const h = setup({ actions: false });
    const { session } = await h.create(h.createInput);
    const { workingDirectory } = session.executionTarget;
    const branch = "odt/named-chat";
    runGit(workingDirectory, ...commitIdentity, "commit", "--allow-empty", "-m", "Work");
    const mergedHead = runGit(workingDirectory, "rev-parse", "HEAD");
    const notes = path.join(workingDirectory, "notes.txt");
    const steps: string[] = [];
    const changeWorktree = (step: string) =>
      Effect.promise(async () => {
        steps.push(step);
        if (step !== at) return;
        if (change === "another branch") {
          runGit(workingDirectory, "switch", "-C", "other-work");
          return;
        }
        await writeFile(notes, "keep");
        if (change === "a new file") return;
        runGit(workingDirectory, "add", "notes.txt");
        runGit(workingDirectory, ...commitIdentity, "commit", "-m", "Late work");
      });
    const { lifecycle, sessionWorktrees, store } = h.dependencies;
    const service = createWorkspaceSessionService({
      ...h.dependencies,
      lifecycle: {
        ...lifecycle,
        acquireWorktreeLifecycle: (paths) =>
          changeWorktree("the second check").pipe(
            Effect.andThen(lifecycle.acquireWorktreeLifecycle(paths)),
          ),
      },
      sessionWorktrees: {
        ...sessionWorktrees,
        removeSessionWorktree: (removal) =>
          changeWorktree("the removal").pipe(
            Effect.andThen(sessionWorktrees.removeSessionWorktree(removal)),
          ),
      },
    });
    const ref = { workspaceId: "fairnest", sessionId: session.id };

    // The session waits for a later pass. A change is no failure.
    expect(
      await Effect.runPromise(
        service.archiveOnMergedPullRequest({
          ...ref,
          action: "archive_and_remove_worktree",
          mergedHeadOid: mergedHead,
        }),
      ),
    ).toEqual({ outcome: "waiting", reason: "worktree_changed" });
    // The server sees an early change before it stops the agent or the terminals.
    expect(steps.at(-1)).toBe(at);
    if (change !== "another branch") expect(await readFile(notes, "utf8")).toBe("keep");
    expect(registeredWorktreePaths()).toContain(path.resolve(workingDirectory));
    expect(gitCommand("rev-parse", branch)).toBe(
      change === "a new commit" ? runGit(workingDirectory, "rev-parse", "HEAD") : mergedHead,
    );
    expect((await Effect.runPromise(store.get(ref))).archivedAt).toBeNull();
  });

  /** Creates a session, then leaves its folder as a removal that failed after Git dropped it. */
  const createLeftoverSession = async (h: ReturnType<typeof setup>, files: readonly string[]) => {
    await writeFile(path.join(repoPath, ".env"), "ROOT_ENV=1\n");
    const { session } = await h.create(h.createInput);
    const { workingDirectory } = session.executionTarget;
    gitCommand("worktree", "remove", "--force", workingDirectory);
    await mkdir(workingDirectory);
    for (const file of files) await writeFile(path.join(workingDirectory, file), "keep");
    return { session, workingDirectory, branchName: "odt/named-chat" };
  };

  test.each([{ files: [] }, { files: ["notes.txt", "todo.txt"] }])(
    "archives a session and removes its folder after an incomplete removal left $files",
    async ({ files }) => {
      const h = setup({ actions: false });
      const { session, workingDirectory, branchName } = await createLeftoverSession(h, files);
      const ref = { workspaceId: "fairnest", sessionId: session.id };

      expect(await invokeHostCommand(h.router, "workspace_session_archive_preview", ref)).toEqual(
        expect.objectContaining({
          branchName,
          worktreeExists: true,
          hasUncommittedChanges: files.length > 0,
          leftoverFileCount: files.length,
        }),
      );
      const archived = await invokeHostCommand(h.router, "workspace_session_archive", {
        ...ref,
        confirmStop: true,
        removeWorktree: true,
        worktreeConfirmation: { workingDirectory, branchName },
      });

      expect(archived.executionTarget).toMatchObject({ worktreeState: "removed" });
      await expect(lstat(workingDirectory)).rejects.toThrow("ENOENT");
      expect(gitCommand("branch", "--list", branchName)).toBe("");
    },
  );

  test("archives a session and keeps the files that an incomplete removal left", async () => {
    const h = setup({ actions: false });
    const { session, workingDirectory, branchName } = await createLeftoverSession(h, ["notes.txt"]);

    const archived = await invokeHostCommand(h.router, "workspace_session_archive", {
      workspaceId: "fairnest",
      sessionId: session.id,
      confirmStop: true,
      removeWorktree: false,
    });

    expect(archived.archivedAt).not.toBeNull();
    expect(await readFile(path.join(workingDirectory, "notes.txt"), "utf8")).toBe("keep");
    expect(gitCommand("branch", "--list", branchName)).toContain(branchName);
  });

  test("never deletes a dropped folder outside the worktree folder of the workspace", async () => {
    const h = setup({ actions: false });
    const outside = path.join(root, "outside");
    gitCommand("worktree", "add", "-b", "feature/outside", outside);
    const { session } = await h.create({
      ...h.createInput,
      location: "existing_worktree",
      existingWorktree: { workingDirectory: outside },
    });
    gitCommand("worktree", "remove", "--force", outside);
    await mkdir(outside);
    await writeFile(path.join(outside, "notes.txt"), "keep");
    const ref = { workspaceId: "fairnest", sessionId: session.id };

    await expectRejection(
      invokeHostCommand(h.router, "workspace_session_archive_preview", ref),
      "Turn off worktree removal to archive this session.",
    );
    const archived = await invokeHostCommand(h.router, "workspace_session_archive", {
      ...ref,
      confirmStop: true,
      removeWorktree: false,
    });

    expect(archived.archivedAt).not.toBeNull();
    expect(await readFile(path.join(outside, "notes.txt"), "utf8")).toBe("keep");
  });

  test.each([
    { files: [], state: "removed" as const },
    { files: ["notes.txt"], state: "present" as const },
  ])(
    "an archive after a merge deletes a dropped folder only without files: $files",
    async ({ files, state }) => {
      const h = setup({ actions: false });
      const { session, workingDirectory, branchName } = await createLeftoverSession(h, files);

      const result = await Effect.runPromise(
        createWorkspaceSessionService(h.dependencies).archiveOnMergedPullRequest({
          workspaceId: "fairnest",
          sessionId: session.id,
          action: "archive_and_remove_worktree",
          mergedHeadOid: gitCommand("rev-parse", branchName),
        }),
      );

      expect(result).toMatchObject({
        outcome: "archived",
        session: { executionTarget: { worktreeState: state } },
      });
      expect(
        await lstat(workingDirectory).then(
          () => "present",
          () => "removed",
        ),
      ).toBe(state);
    },
  );

  // Real Git worktree commands and SQLite writes can exceed the host suite limit on Windows.
  test("reports a linked checkout on its branch field and leaves both worktrees untouched", async () => {
    const h = setup();
    const occupied = path.join(
      root,
      process.platform === "win32" ? "other checkout" : "other | checkout\nwith newline ",
    );
    const occupiedGitPath = occupied.split(path.sep).join("/");
    gitCommand("worktree", "add", "-b", "feature/occupied", occupied);
    await writeFile(path.join(occupied, "owned.txt"), "keep this");
    expect(await Effect.runPromise(h.targetDependencies.git.listBranches(repoPath))).toContainEqual(
      {
        name: "feature/occupied",
        isCurrent: false,
        isRemote: false,
        worktreePath: occupiedGitPath,
      },
    );
    const error = await h
      .create({
        ...h.createInput,
        worktree: { mode: "from_branch", name: "different-name", branchName: "feature/occupied" },
      })
      .catch((cause: unknown) => cause);
    expect(error).toBeInstanceOf(HostValidationError);
    expect(error).toMatchObject({
      field: "worktree.branchName",
      message: `Branch feature/occupied is already checked out at ${occupiedGitPath}. Choose another branch or use Current checkout.`,
    });
    expect(await readFile(path.join(occupied, "owned.txt"), "utf8")).toBe("keep this");
    expect(gitCommand("branch", "--show-current")).toBe("main");
    expect(
      await invokeHostCommand(h.router, "workspace_session_list_active", {
        workspaceId: "fairnest",
      }),
    ).toEqual([]);
  }, 15_000);

  const externalAliasId = "external-alias";

  const importNativeAlias = async (h: ReturnType<typeof setup>, alias: string) => {
    const registry = createLiveSessionAdapterRegistry();
    const metadata = {
      externalSessionId: externalAliasId,
      runtimeKind: "opencode" as const,
      workingDirectory: alias,
      title: "Native alias",
      updatedAt: 123,
    };
    await Effect.runPromise(
      registry.register(
        createAgentSessionRuntimeAdapterTestDouble(
          { runtimeId: "test-runtime", runtimeKind: "opencode", runtimeProfileId: "opencode" },
          {
            sessionImport: {
              scanSessions: () => {
                let read = false;
                return {
                  next: () =>
                    Effect.sync(() => {
                      if (read) return { done: true as const, value: undefined };
                      read = true;
                      return { done: false as const, value: [metadata] };
                    }),
                };
              },
              inspectSession: (ref) => {
                expect(ref.workingDirectory).toBe(alias);
                return Effect.succeed({
                  metadata,
                  selectedModel: null,
                  attach: Effect.void,
                });
              },
            },
          },
        ),
      ),
    );
    const importer = serviceOnTestRunner(
      createWorkspaceSessionImportService({
        ...h.dependencies,
        registry,
        publishUpdated: () => Effect.void,
      }),
    );
    try {
      const catalogRequestId = crypto.randomUUID();
      await Effect.runPromise(
        importer.list({
          runnerId: TEST_RUNNER_ID,
          workspaceId: "fairnest",
          catalogRequestId,
          runtimeKind: "opencode",
          search: "",
          pageSize: 50,
        }),
      );
      const { session } = await Effect.runPromise(
        importer.importSession({
          runnerId: TEST_RUNNER_ID,
          workspaceId: "fairnest",
          catalogRequestId,
          runtimeKind: "opencode",
          externalSessionId: metadata.externalSessionId,
          workingDirectory: alias,
        }),
      );
      return session;
    } finally {
      await Effect.runPromise(importer.shutdown());
    }
  };

  // Each case uses real Git worktrees and SQLite across archive or restore.
  test.each([
    { scenario: "import", behavior: "archives and restores the imported path" },
    {
      scenario: "alias cleanup",
      behavior: "preserves dangling aliases until the user repairs the path",
    },
    { scenario: "archive save", behavior: "finishes archiving after the save fails" },
    {
      scenario: "renamed branch",
      behavior: "recovers from snapshot and deletion failures and restores the renamed branch",
    },
  ] as const)(
    "native worktree alias $behavior",
    async ({ scenario }) => {
      const directory = path.join(root, "external-worktree");
      const alias = path.join(root, "native-alias");
      const originalTarget = {
        kind: "local_worktree",
        workingDirectory: alias,
        branchName: "feature/external",
        worktreeState: "present",
      } as const;
      gitCommand("worktree", "add", "-b", originalTarget.branchName, directory);
      await symlink(directory, alias, "junction");
      const h = setup({ actions: false });
      const session =
        scenario === "import"
          ? await importNativeAlias(h, alias)
          : await saveWorktreeSession(originalTarget, externalAliasId);
      expect(session.executionTarget).toEqual(originalTarget);

      const renamed = scenario === "renamed branch";
      const branchName = renamed ? "feature/renamed" : originalTarget.branchName;
      if (renamed) gitCommand("-C", alias, "branch", "-m", branchName);
      const confirmedTarget = { ...originalTarget, branchName };
      const ref = { workspaceId: "fairnest", sessionId: session.id };
      const restore = scenario === "import" || renamed;
      if (restore) {
        await writeFile(path.join(repoPath, ".env"), "TEST_VALUE=restored\n");
        const preview = await invokeHostCommand(h.router, "workspace_session_archive_preview", ref);
        expect(preview).toMatchObject({ branchName, worktreeExists: true });
      }
      const archiveInput = {
        ...ref,
        confirmStop: true,
        removeWorktree: true,
        worktreeConfirmation: { workingDirectory: alias, branchName },
      };
      const failureStages = {
        import: [],
        "alias cleanup": ["alias cleanup"],
        "archive save": ["archive save"],
        "renamed branch": ["branch snapshot save", "branch deletion"],
      } as const;
      for (const stage of failureStages[scenario]) {
        const failure = Effect.fail(
          new HostOperationError({
            operation: "test.archive",
            message: `Injected ${stage} failure`,
          }),
        );
        // The runner removes the worktree, so the failures go into its machine ports.
        const failingSessionWorktrees = createLocalSessionWorktreeRemoval({
          filesystem: h.targetDependencies.filesystem,
          locations: { managedBase: () => Effect.succeed(path.join(root, "worktrees")) },
          git: {
            ...h.targetDependencies.git,
            deleteLocalBranch: (...args) =>
              stage === "branch deletion"
                ? failure
                : h.targetDependencies.git.deleteLocalBranch(...args),
          },
          worktreeFiles: {
            ...h.targetDependencies.worktreeFiles,
            prepareWorktreeAliasRemoval: (aliasPath, canonicalPath) =>
              h.targetDependencies.worktreeFiles
                .prepareWorktreeAliasRemoval(aliasPath, canonicalPath)
                .pipe(
                  Effect.map((prepared) => ({
                    remove: stage === "alias cleanup" ? failure : prepared.remove,
                  })),
                ),
          },
        });
        const failingService = createWorkspaceSessionService({
          ...h.dependencies,
          sessionWorktrees: failingSessionWorktrees,
          store: {
            ...h.dependencies.store,
            setExecutionTarget: (input) =>
              stage === "branch snapshot save"
                ? failure
                : h.dependencies.store.setExecutionTarget(input),
            archive: (input) =>
              stage === "archive save" ? failure : h.dependencies.store.archive(input),
          },
        });
        await expectRejection(
          Effect.runPromise(failingService.archive(archiveInput)),
          stage === "archive save"
            ? "Could not save the archived session"
            : `Injected ${stage} failure`,
        );
        if (stage === "branch snapshot save") {
          expect(registeredWorktreePaths()).toContain(directory);
          expect(await realpath(alias)).toBe(directory);
        } else {
          expect(registeredWorktreePaths()).not.toContain(directory);
        }
        if (stage === "branch deletion") {
          expect(gitCommand("branch", "--list", branchName)).toContain(branchName);
          await expect(lstat(alias)).rejects.toThrow("ENOENT");
        }
        expect(await invokeHostCommand(h.router, "workspace_session_get", ref)).toEqual({
          ...session,
          executionTarget: stage === "branch snapshot save" ? originalTarget : confirmedTarget,
        });
      }

      const retryRouter = toPromiseHostCommandRouter(
        createEffectHostCommandRouter({
          runnerId: TEST_RUNNER_ID,
          handlers: createWorkspaceSessionCommandHandlers(
            createWorkspaceSessionService(h.dependencies),
            () => Effect.void,
          ),
        }),
      );
      if (scenario === "alias cleanup") {
        await expectRejection(
          invokeHostCommand(retryRouter, "workspace_session_archive", archiveInput),
          "Cannot verify dangling worktree alias",
        );
        expect(await readlink(alias)).toBe(directory);
        expect(gitCommand("branch", "--list", branchName)).toContain(branchName);

        const replacement = path.join(root, "unrelated-missing");
        await unlink(alias);
        await symlink(replacement, alias, "junction");
        await expectRejection(
          invokeHostCommand(retryRouter, "workspace_session_archive", archiveInput),
          "Cannot verify dangling worktree alias",
        );
        expect(await readlink(alias)).toBe(replacement);
        expect(gitCommand("branch", "--list", branchName)).toContain(branchName);
        expect(await invokeHostCommand(h.router, "workspace_session_get", ref)).toEqual(session);
        // Model the explicit user repair requested by the error, then retry.
        await unlink(alias);
      }
      const archived = await invokeHostCommand(
        retryRouter,
        "workspace_session_archive",
        archiveInput,
      );
      expect(archived).toEqual({
        ...session,
        archivedAt: expect.any(Number),
        executionTarget: { ...confirmedTarget, worktreeState: "removed" },
      });
      expect(registeredWorktreePaths()).not.toContain(directory);
      expect(gitCommand("branch", "--list", branchName)).toBe("");
      await expect(realpath(alias)).rejects.toThrow("ENOENT");
      expect(await invokeHostCommand(h.router, "workspace_session_get", ref)).toEqual(archived);
      if (!restore) return;

      const restored = await invokeHostCommand(h.router, "workspace_session_restore", ref);
      expect(restored.executionTarget).toEqual(confirmedTarget);
      expect(restored.externalSessionId).toBe(externalAliasId);
      expect(restored.archivedAt).toBeNull();
      expect(registeredWorktreePaths()).toContain(await realpath(alias));
      expect(runGit(alias, "branch", "--show-current")).toBe(branchName);
      expect(await readFile(path.join(alias, ".env"), "utf8")).toBe("TEST_VALUE=restored\n");
      expect(await invokeHostCommand(h.router, "workspace_session_get", ref)).toEqual(restored);
    },
    15_000,
  );

  // Real Git worktree commands and SQLite writes can exceed the host suite limit on Windows.
  test("keeps the protected default branch with and without its session worktree", async () => {
    await writeFile(path.join(repoPath, ".env"), "TEST_VALUE=local\n");
    gitCommand("checkout", "-b", "other-checkout");
    const h = setup({ actions: false });
    const { session } = await h.create({
      ...h.createInput,
      worktree: { mode: "from_branch", name: "main-review", branchName: "main" },
    });
    const ref = { workspaceId: "fairnest", sessionId: session.id };
    const directory = session.executionTarget.workingDirectory;
    const branchHead = gitCommand("rev-parse", "refs/heads/main");
    await expectRejection(
      invokeHostCommand(h.router, "workspace_session_archive", { ...ref, removeWorktree: true }),
      "protected branch main",
    );
    expect(registeredWorktreePaths()).toContain(directory);

    gitCommand("worktree", "remove", "--force", directory);
    await expectRejection(
      invokeHostCommand(h.router, "workspace_session_archive_preview", ref),
      "protected branch main",
    );
    if (session.executionTarget.kind !== "local_worktree") throw new Error("Expected worktree");
    await expectRejection(
      Effect.runPromise(
        removeWorkspaceSessionWorktree(
          h.targetDependencies,
          { ...h.config, repoPath },
          session.executionTarget,
          directory,
        ),
      ),
      "protected branch main",
    );
    await expectRejection(
      invokeHostCommand(h.router, "workspace_session_archive", {
        ...ref,
        removeWorktree: true,
        worktreeConfirmation: { workingDirectory: directory, branchName: "main" },
      }),
      "protected branch main",
    );
    expect(await invokeHostCommand(h.router, "workspace_session_get", ref)).toEqual(session);

    const archived = await invokeHostCommand(h.router, "workspace_session_archive", {
      ...ref,
      removeWorktree: false,
    });
    expect(archived.executionTarget).toEqual(session.executionTarget);
    expect(archived.archivedAt).not.toBeNull();
    await expectRejection(
      invokeHostCommand(h.router, "workspace_session_restore", ref),
      "Cannot restore because branch main already exists",
    );
    expect(await invokeHostCommand(h.router, "workspace_session_get", ref)).toEqual(archived);
    expect(gitCommand("rev-parse", "refs/heads/main")).toBe(branchHead);
    expect(gitCommand("branch", "--show-current")).toBe("other-checkout");
    expect(registeredWorktreePaths()).not.toContain(directory);
  }, 15_000);
});
