import {
  gitProviderTestDouble,
  pullRequestProviderTestDouble,
  mergeActionSettingsConfig,
  unconfiguredGitProviderResolver,
} from "../../test-support/pull-request-sync-test-doubles";
import { workspaceLaunchModels } from "./test-support/workspace-launch-models";
import { invokeHostCommand } from "../../test-support/invoke-host-command";
import { createLocalSessionWorktreeRemoval } from "../runner-steps/workspaces/workspace-session-worktree-removal";
import { createMachinePathsTestDouble } from "../../test-support/worktree-bases";
import type { FilesystemPort } from "../../ports/filesystem-port";
import type { MachineGitPort } from "../../ports/git-port";
import type { MachineWorktreeFilePort } from "../../ports/worktree-file-port";
import { createSqliteSideChatStore } from "../../adapters/sqlite/sqlite-side-chat-store";
import { requireShared } from "./shared-repo-settings-reads";
import { SHARED_SETTING_NAMES } from "@openducktor/contracts";
import { savedRepoSettingsReads } from "../../test-support/repo-settings-test-doubles";
import { passthroughSessionMcpService } from "../../test-support/agent-asset-test-doubles";
import { createTaskStoreTestDouble } from "../../test-support/task-store-test-double";
import { workspaces } from "../../adapters/sqlite/sqlite-host-settings-schema";
import { createDefaultGlobalConfig } from "../../config/global-config";
import { workspaceSessionOwnership } from "../../test-support/workspace-session-ownership";
import { createRuntimeOrchestrator, planSettingsChange } from "@openducktor/runtime-orchestration";
import {
  readWorkspaceSessionArchivePreview,
  removeWorkspaceSessionWorktree,
} from "./workspace-session-worktree-lifecycle";
import { createTestRunnerPorts } from "../../test-support/test-runner-ports";
import { admitProcessStarts } from "../../test-support/runner-link-stubs";
import {
  createCommandPtyTestDouble,
  createRunnerWorkspaceToolsTestDouble,
} from "../../test-support/runner-machine-test-ports";
import type { TerminalPtyPort } from "../../ports/terminal-pty-port";
import {
  createTaskSessionLifecycleCoordinator,
  createWorktreeGates,
} from "../tasks/worktrees/task-session-lifecycle-coordinator";
import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { Database } from "bun:sqlite";
import path from "node:path";
import { BUILTIN_WORKFLOW_DESIGNER_ROLE } from "@openducktor/workflows";
import {
  BUILTIN_WORKFLOW_DESIGNER_ROLE_ID,
  OPENCODE_RUNTIME_DESCRIPTOR,
  type AgentSessionControlStartInput,
  type AgentSessionControlForkInput,
  type AgentSessionControlResumeInput,
  type AgentSessionLiveReadResult,
  type AgentSessionModelSelection,
  type GitTargetBranch,
  type RuntimeKind,
  type WorkspaceSession,
  globalConfigSchema,
} from "@openducktor/contracts";
import { Cause, Deferred, Effect, Exit, Fiber } from "effect";
import type { StartupOperationSnapshot } from "@openducktor/contracts";
import {
  withStartupProgress,
  createStartupProgressRecorder,
} from "../agent-sessions/session-startup-progress";
import { BrowserServiceError } from "../browser/browser-service-error";
import {
  createBackgroundOperationProgress,
  CurrentBackgroundOperation,
} from "../operation-progress/background-operation-progress";
import { TestClock } from "effect/testing";
import { createRuntimeRegistryPort } from "../runtimes/host-runtime-ports";
import {
  createTestRuntimeDrivers,
  testRuntimeHandle,
  testRuntimeProfiles,
} from "../../test-support/runtime-orchestrator-test-support";
import {
  createSqliteTaskStoreHarness,
  type SqliteTaskStoreTestHarness,
} from "../../adapters/sqlite/sqlite-task-store-test-support";
import { createSqliteWorkspaceSessionStore } from "../../adapters/sqlite/sqlite-workspace-session-store";
import { type HostError, HostOperationError, HostResourceError } from "../../effect/host-errors";
import type { AgentSessionTitleUpdateOutcome } from "../../ports/agent-session-live-adapter-port";
import { hostInvokeFailureFromError } from "../../interface/router/host-invoke-failure";
import { createWorkspaceSessionCommandHandlers } from "../../interface/commands/workspace-session-command-handlers";
import { createNodeSessionStartupTracker } from "../../composition/node/server/node-session-startup-progress";
import { builtinTaskWorkflows } from "../../test-support/task-workflows";
import {
  createEffectHostCommandRouter,
  toPromiseHostCommandRouter,
} from "../../interface/router/host-command-router";
import { createWorkspaceSessionOperationGate } from "./workspace-session-operation-gate";
import { TerminalServiceError } from "../terminals/terminal-service";
import {
  createClaudeSessionMetadataTestDouble,
  createFilesystemPortTestDouble,
  createGitPortTestDouble,
  createWorktreeFilePortTestDouble,
  unexpectedEffectCall,
} from "../../test-support/service-test-doubles";
import {
  createWorkspaceSessionService,
  type WorkspaceSessionServiceDependencies,
} from "./workspace-session-service";
import { createSessionMcpService } from "../agent-assets/session-mcp-service";
import type { AgentSessionLiveMcpLaunchOptions } from "../agent-sessions/agent-session-live-state-service.types";
import type { RuntimeAgentAssetPort } from "../../ports/runtime-agent-asset-port";
import {
  withWorkspaceSessionTarget,
  type WorkspaceSessionDestination,
} from "./workspace-session-target";
import { repoConfigFixture } from "../../test-support/repo-config-fixture";
import { TEST_RUNNER_ID } from "../../test-support/runner-id";
import { workspaceCheckoutCatalog } from "./test-support/workspace-checkout-catalog";
import type { MachinePathsPort } from "../../ports/machine-paths-port";

type SeedSessionInput = {
  workspaceId: string;
  runtimeKind: RuntimeKind;
  selectedModel: AgentSessionModelSelection | null;
  customAgentRoleId: string | null;
  manualTitle: string | null;
  targetBranch: GitTargetBranch;
} & WorkspaceSessionDestination;

const seedSession =
  (dependencies: WorkspaceSessionServiceDependencies) => (input: SeedSessionInput) =>
    Effect.gen(function* () {
      const config = yield* requireShared(
        yield* dependencies.settings.readRepoSettings(input.workspaceId),
        SHARED_SETTING_NAMES,
      );
      const roles = yield* dependencies.settings.listCustomAgentRoles();
      const role = input.customAgentRoleId
        ? (roles.find((entry) => entry.id === input.customAgentRoleId) ?? null)
        : null;
      const sessionId = crypto.randomUUID();
      const now = Date.now();
      const destination: WorkspaceSessionDestination =
        input.location === "local_worktree"
          ? { location: "local_worktree", worktree: input.worktree }
          : input.location === "existing_worktree"
            ? { location: "existing_worktree", existingWorktree: input.existingWorktree }
            : { location: "local_repo_root" };
      return yield* withWorkspaceSessionTarget(
        dependencies,
        {
          owner: { workspaceId: input.workspaceId, sessionId },
          destination,
          repoConfig: config,
          targetBranch: input.targetBranch,
        },
        (executionTarget, retainTarget) =>
          dependencies.store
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
                roleSnapshot: role
                  ? { id: role.id, name: role.name, systemPrompt: role.systemPrompt }
                  : null,
                manualTitle: input.manualTitle?.trim().replace(/\s+/g, " ") || null,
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
      );
    });

/** The machine ports of a test runner, which the server also uses. */
type TestMachine = {
  git: MachineGitPort;
  filesystem: FilesystemPort;
  worktreeFiles: MachineWorktreeFilePort;
  paths: MachinePathsPort;
};
type TestDependencies = WorkspaceSessionServiceDependencies & TestMachine;

/**
 * Adds the runner steps of a test runner core with the machine ports of `dependencies`. Its
 * terminals use `terminalPty`.
 */
const withRunnerSteps = (
  terminalPty: TerminalPtyPort,
  dependencies: Omit<
    TestDependencies,
    "checkoutReads" | "worktreeStart" | "sessionWorktrees" | "ownerPaths"
  >,
): TestDependencies => {
  const runner = createTestRunnerPorts(
    {
      git: dependencies.git,
      filesystem: dependencies.filesystem,
      worktreeFiles: dependencies.worktreeFiles,
      paths: dependencies.paths,
      workspaceTools: createRunnerWorkspaceToolsTestDouble({ terminalPty }),
    },
    admitProcessStarts,
  );
  return {
    ...dependencies,
    checkoutReads: runner.checkoutReads,
    worktreeStart: runner.worktreeStart,
    sessionWorktrees: runner.sessionWorktrees,
    ownerPaths: runner.taskCleanup,
  };
};

const createService = (dependencies: WorkspaceSessionServiceDependencies) => ({
  ...createWorkspaceSessionService(dependencies),
  create: seedSession(dependencies),
});

const input = (): Extract<SeedSessionInput, { location: "local_repo_root" }> => ({
  workspaceId: "fairnest",
  runtimeKind: "opencode",
  selectedModel: {
    runtimeKind: "opencode",
    providerId: "provider",
    modelId: "model",
    variant: "high",
    profileId: "profile",
  },
  customAgentRoleId: "role-1",
  location: "local_repo_root",
  manualTitle: "  My   session  ",
  targetBranch: { remote: "origin", branch: "main" },
});

/**
 * Waits for an effect to fail. The `rejects` matcher holds the event loop while it waits, so the
 * rollbacks of this file take many times longer with it and can time out on Windows.
 */
const failureOf = <Success, Failure>(effect: Effect.Effect<Success, Failure>): Promise<Failure> =>
  Effect.runPromise(Effect.flip(effect));

const worktreeInput = (): Extract<SeedSessionInput, { location: "local_worktree" }> => ({
  ...input(),
  location: "local_worktree",
  worktree: { mode: "from_name", name: "my-feature", branchName: null },
});

describe("host-owned Workspace Session lifecycle", () => {
  test("tracked start publication failure retains the exact saved session", async () => {
    const h = setup();
    const { session: savedSession } = await Effect.runPromise(h.service.create(input()));
    const router = toPromiseHostCommandRouter(
      createEffectHostCommandRouter({
        runnerId: TEST_RUNNER_ID,
        handlers: createWorkspaceSessionCommandHandlers(h.service, () =>
          Effect.fail(
            new HostOperationError({
              operation: "workspaceSession.publish",
              message: "Updates could not sync",
            }),
          ),
        ),
        trackCommand: createNodeSessionStartupTracker({
          hostInstanceId: "host",
          eventBus: undefined,
          taskWorkflows: builtinTaskWorkflows,
          taskReader: createTaskStoreTestDouble({}),
          settings: {
            ...h.dependencies.settings,
            getLocalRepoConfigByRepoPath: () =>
              h.dependencies.settings.getLocalRepoConfig("fairnest"),
          },
          finalize: () => Effect.die(new Error("Should not finalize after publish failure")),
          runtime: {
            probeSessionStatus: () => Effect.succeed({ supported: true, hasLiveSession: false }),
          },
        }),
      }),
    );
    let failed = false;
    try {
      await invokeHostCommand(router, "workspace_session_start", {
        workspaceId: "fairnest",
        sessionId: savedSession.id,
        startup: { startupAttemptId: "attempt", operationId: "start" },
      });
    } catch (error) {
      failed = true;
      const saved = await Effect.runPromise(h.service.listActive("fairnest"));
      expect(saved).toHaveLength(1);
      expect(hostInvokeFailureFromError(error)).toMatchObject({
        kind: "session_startup",
        startupProgress: {
          phase: "failed",
          ownership: {
            state: "saved",
            target: { kind: "workspace", record: { id: savedSession.id } },
          },
          steps: expect.arrayContaining([
            expect.objectContaining({ id: "publish", state: "failed" }),
          ]),
        },
      });
    }
    expect(failed).toBe(true);
    expect(h.starts).toHaveLength(1);
  });
  let database: SqliteTaskStoreTestHarness;
  beforeEach(async () => {
    database = await createSqliteTaskStoreHarness();
  });
  afterEach(async () => {
    await database.cleanup();
  });

  const setup = (options?: { sessionMcp?: WorkspaceSessionServiceDependencies["sessionMcp"] }) => {
    const calls: string[] = [];
    const starts: Array<AgentSessionControlStartInput & AgentSessionLiveMcpLaunchOptions> = [];
    const forks: Array<AgentSessionControlForkInput & AgentSessionLiveMcpLaunchOptions> = [];
    const actionRuns: Array<{ worktreePath: string }> = [];
    const titles: string[] = [];
    const paths = new Set<string>();
    const branches = new Set<string>();
    const registered = new Set<string>();
    const config = repoConfigFixture({
      workspaceId: "fairnest",
      workspaceName: "Fairnest",
      checkout: { runnerId: TEST_RUNNER_ID, repoPath: database.repoPath },
      branchPrefix: "odt",
      worktreeCopyPaths: [".env"],
      hooks: { beforeWorktreeRemoval: [] },
      actions: {
        items: [
          {
            id: "setup",
            icon: "configure",
            name: "Setup",
            command: "setup --local",
            runOnWorktreeCreate: true,
            waitBeforeAgentStart: true,
          },
        ],
        defaultActionId: "setup",
      },
    });
    const roles = [{ id: "role-1", name: "Reviewer", systemPrompt: "Original prompt." }];
    const state = {
      failStart: false,
      failSave: false,
      failBind: false,
      failStop: false,
      failRename: false,
      failRenameSave: false,
      failRenameRollback: false,
      titleNotAttached: false,
      failActions: false,
      failCleanup: false,
      failDelete: false,
      failArchive: false,
      failRestore: false,
      partialCreate: false,
      changed: false,
      collision: false,
      validGit: true,
      // SAFETY: The initial literal belongs to the union of states used by this test fake.
      observation: "missing" as "missing" | "idle" | "running" | "error",
      worktree: "",
      branch: "",
      createBranch: false,
      // SAFETY: The fake records the optional Git start point after creation.
      startPoint: undefined as string | undefined,
      // SAFETY: The fake records the upstream remote after upstream setup.
      upstreamRemote: null as string | null,
      // SAFETY: The fake reports a created tracking ref only when a test sets it.
      createdTrackingRef: null as string | null,
      // SAFETY: The fake records each deleted reference.
      deletedReferences: [] as string[],
    };
    const store = createSqliteWorkspaceSessionStore(database);
    const pendingTitles = new Set<string>();
    const failure = (message: string) =>
      Effect.fail(new HostOperationError({ operation: "test", message }));
    // The action terminals of the runner: each command records its start and ends at once.
    const terminalPty = createCommandPtyTestDouble(({ cwd }) =>
      Effect.sync(() => {
        calls.push("actions");
        actionRuns.push({ worktreePath: cwd });
        return state.failActions ? 1 : 0;
      }),
    );
    // The server and the test runner use the same machine ports.
    const dependencies = withRunnerSteps(terminalPty, {
      ...workspaceLaunchModels(),
      gitProviderResolver: unconfiguredGitProviderResolver,
      settingsConfig: mergeActionSettingsConfig(),
      hasQueuedMessages: () => false,
      sessionMcp: options?.sessionMcp ?? passthroughSessionMcpService(),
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
      isTitleSyncPending: (ref) => pendingTitles.has(ref.externalSessionId),
      markTitleSyncPending: (ref) => {
        pendingTitles.add(ref.externalSessionId);
      },
      taskOwnership: database.taskOwnership,
      store: {
        ...store,
        archive: (request) =>
          state.failArchive ? failure("database archive failed") : store.archive(request),
        restore: (request) =>
          state.failRestore ? failure("database restore failed") : store.restore(request),
        create: (request) => {
          calls.push("save");
          return state.failSave ? failure("database write failed") : store.create(request);
        },
        bindRuntimeSession: (request) => {
          calls.push("bind");
          return state.failBind
            ? failure("database bind failed")
            : store.bindRuntimeSession(request);
        },
        rename: (request) => {
          calls.push("rename");
          if (state.failRenameSave) return failure("database rename failed");
          return store.rename(request);
        },
        setPersistedTitle: (request) => {
          calls.push("setPersistedTitle");
          if (state.failRenameRollback) return failure("database rename rollback failed");
          return store.setPersistedTitle(request);
        },
      },
      settings: {
        ...savedRepoSettingsReads(config),
        getWorkspaceCatalog: () =>
          Effect.succeed(workspaceCheckoutCatalog("fairnest", database.repoPath)),
        listCustomAgentRoles: () => Effect.succeed(roles),
      },
      git: createGitPortTestDouble({
        canonicalizePath: (value) => Effect.succeed(value),
        isGitRepository: () => Effect.succeed(state.validGit),
        getCurrentBranch: (directory) =>
          Effect.succeed({
            name: directory === database.repoPath ? "main" : state.branch,
            detached: false,
          }),
        getStatus: () =>
          Effect.succeed(
            state.changed ? [{ path: "changed.ts", status: "modified", staged: false }] : [],
          ),
        referenceExists: (_repo, reference) =>
          Effect.succeed(
            reference === "refs/remotes/origin/main" || state.collision || branches.has(reference),
          ),
        listBranches: () =>
          Effect.succeed(
            [...branches].map((reference) => ({
              name: reference.replace(/^refs\/heads\//, ""),
              isCurrent: false,
              isRemote: false,
            })),
          ),
        readCheckout: (directory) =>
          Effect.succeed(
            state.validGit
              ? { root: directory, commonDirectory: `${database.repoPath}/.git` }
              : null,
          ),
        isRegisteredWorktree: (_repo, directory) => Effect.succeed(registered.has(directory)),
        createWorktree: (_repo, directory, branch, createBranch, startPoint) =>
          Effect.suspend(() => {
            calls.push("worktree");
            state.createBranch = createBranch;
            state.startPoint = startPoint;
            state.worktree = directory;
            state.branch = branch;
            branches.add(`refs/heads/${branch}`);
            paths.add(directory);
            registered.add(directory);
            return state.partialCreate ? failure("git add failed after creation") : Effect.void;
          }),
        configureBranchUpstream: (_repo, _directory, _branch, upstreamRemote) =>
          Effect.sync(() => {
            state.upstreamRemote = upstreamRemote;
            return state.createdTrackingRef === null
              ? null
              : { ref: state.createdTrackingRef, oid: "c0ffee" };
          }),
        deleteOwnedReference: (_repo, owned) =>
          Effect.sync(() => {
            state.deletedReferences.push(owned.ref);
          }),
        removeWorktree: (_repo, directory) =>
          Effect.suspend(() => {
            calls.push("remove-worktree");
            if (state.failCleanup) return failure("worktree removal failed");
            paths.delete(directory);
            registered.delete(directory);
            return Effect.void;
          }),
        deleteLocalBranch: (_repo, branch) =>
          Effect.suspend(() => {
            calls.push("delete-branch");
            if (state.failDelete) return failure("branch removal failed");
            branches.delete(`refs/heads/${branch}`);
            return Effect.void;
          }),
      }),
      filesystem: createFilesystemPortTestDouble({
        exists: (value) => Effect.succeed(paths.has(value)),
        join: path.join,
        // The action terminals of the runner open in the worktree.
        canonicalize: (value) => Effect.succeed(value),
        stat: (value) => Effect.succeed({ isDirectory: paths.has(value) }),
        homeDirectory: () => database.configDir,
      }),
      checkoutSettings: { readConfig: () => Effect.succeed(createDefaultGlobalConfig()) },
      paths: createMachinePathsTestDouble({
        defaultWorktreeBasePath: () => path.join(database.configDir, "worktrees"),
        resolveConfiguredPath: (value) => value,
        join: path.join,
      }),
      worktreeFiles: createWorktreeFilePortTestDouble({
        resolveWorktreeRemovalPath: (value) => Effect.succeed(value),
        ensureDirectory: () => Effect.void,
        copyConfiguredPaths: (_repo, _directory, copyPaths) =>
          Effect.sync(() => {
            expect(copyPaths).toEqual([".env"]);
            calls.push("copy");
          }),
        resolveWorktreePath: (_repo, value) => value,
        pathIsWithinRoot: (root, value) =>
          Effect.succeed(value === root || value.startsWith(`${root}${path.sep}`)),
        resolvePathWithinRoot: (root, value) =>
          Effect.succeed({
            canonicalPath: value,
            cleanupPath: value,
            isSymlink: false,
            kind: value.startsWith(`${root}${path.sep}`)
              ? ("descendant" as const)
              : ("outside" as const),
          }),
        removePathIfPresent: (value) =>
          Effect.sync(() => {
            paths.delete(value);
          }),
      }),
      runtime: {
        requireReady: () =>
          Effect.sync(() => {
            calls.push("require-runtime");
            return {
              kind: "opencode" as const,
              runtimeId: "runtime",
              runtimeRoute: { type: "local_http", endpoint: "http://localhost:1234" },
              startedAt: "2026-09-07T00:00:00Z",
              descriptor: OPENCODE_RUNTIME_DESCRIPTOR,
            };
          }),
      },
      live: {
        forkSession: (request) =>
          Effect.suspend(() => {
            calls.push("fork");
            forks.push(request);
            return Effect.succeed({
              runnerId: request.runnerId,
              externalSessionId: `forked-${forks.length}`,
              runtimeKind: request.runtimeKind,
              workingDirectory: request.workingDirectory,
              startedAt: "2026-09-07T10:00:00Z",
              status: "idle" as const,
            });
          }),
        resumeSession: (request) =>
          Effect.succeed({
            runnerId: request.runnerId,
            externalSessionId: request.externalSessionId,
            runtimeKind: request.runtimeKind,
            workingDirectory: request.workingDirectory,
            startedAt: "2026-09-07T00:00:00Z",
            status: "idle" as const,
          }),
        startSession: (request) =>
          Effect.suspend(() => {
            calls.push("start");
            starts.push(request);
            if (state.failStart) return failure("runtime start failed");
            return Effect.succeed({
              runnerId: request.runnerId,
              externalSessionId: `native-${starts.length}`,
              runtimeKind: request.runtimeKind,
              workingDirectory: request.workingDirectory,
              startedAt: "2026-09-07T00:00:00Z",
              status: "idle",
            });
          }),
        releaseSession: () =>
          Effect.sync(() => {
            calls.push("release");
          }),
        stopSession: () =>
          Effect.suspend(() => {
            calls.push("stop");
            return state.failStop ? failure("stop failed") : Effect.void;
          }),
        updateSessionTitle: (request) =>
          Effect.suspend((): Effect.Effect<AgentSessionTitleUpdateOutcome, HostError> => {
            calls.push("title");
            if (state.failRename) return failure("runtime rename failed");
            if (state.titleNotAttached) return Effect.succeed({ status: "not_attached" });
            titles.push(request.title);
            return Effect.succeed({ status: "renamed" });
          }),
        read: (ref) =>
          Effect.suspend(() => {
            if (state.observation === "error") return failure("observation failed");
            const observed: AgentSessionLiveReadResult =
              state.observation === "missing"
                ? { type: "missing", ref }
                : {
                    type: "live",
                    session: {
                      ref,
                      repositoryScope: { kind: "repository", workspaceId: "fairnest" },
                      activity: state.observation === "idle" ? "idle" : "running",
                      title: "Runtime title",
                      startedAt: "2026-09-07T00:00:00Z",
                      pendingApprovals: [],
                      pendingQuestions: [],
                      contextUsage: null,
                    },
                  };
            return Effect.succeed(observed);
          }),
      },
    });
    return {
      service: createService(dependencies),
      terminalPty,
      dependencies,
      calls,
      starts,
      forks,
      actionRuns,
      config,
      titles,
      state,
      roles,
      paths,
      branches,
      registered,
    };
  };

  const saveArchivedClaudeChild = (
    h: ReturnType<typeof setup>,
    source: WorkspaceSession,
    title: string,
  ) =>
    h.dependencies.store.create({
      workspaceId: h.config.workspaceId,
      ownershipScope: workspaceSessionOwnership({ workspaceId: h.config.workspaceId }),
      session: {
        ...source,
        id: crypto.randomUUID(),
        runtimeKind: "claude",
        runtimeProfileId: "claude",
        selectedModel: null,
        externalSessionId: "native-child",
        manualTitle: title,
        archivedAt: 2,
        executionTarget: {
          kind: "local_worktree",
          workingDirectory: path.join(database.configDir, "child-worktree"),
          branchName: "child",
          worktreeState: "removed",
        },
      },
    });

  test.each(["local_repo_root", "local_worktree"] as const)(
    "forks a running chat in its saved %s without changing its source",
    async (location) => {
      const h = setup();
      const draft = await Effect.runPromise(
        h.service.create(
          location === "local_worktree"
            ? { ...worktreeInput(), manualTitle: "a".repeat(112) + "💻" + "x".repeat(6) }
            : input(),
        ),
      );
      const ref = { workspaceId: "fairnest", sessionId: draft.session.id };
      const started = await Effect.runPromise(h.service.start(ref));
      const selectedModel = {
        ...input().selectedModel!,
        modelId: "current-model",
        variant: "current-variant",
        speed: "fast",
      };
      await Effect.runPromise(
        h.dependencies.store.setSelectedModel({
          ...ref,
          selectedModel,
        }),
      );
      const source = await Effect.runPromise(h.service.get(ref));
      h.roles.length = 0;
      h.state.observation = "running";
      h.calls.length = 0;
      const requests: AgentSessionControlForkInput[] = [];
      const service = createService({
        ...h.dependencies,
        live: {
          ...h.dependencies.live,
          forkSession: (request) =>
            Effect.sync(() => {
              requests.push(request);
              return {
                runnerId: request.runnerId,
                externalSessionId: "fork-native",
                runtimeKind: request.runtimeKind,
                workingDirectory: request.workingDirectory,
                startedAt: "2026-10-22T12:00:00Z",
                status: "idle" as const,
              };
            }),
        },
      });
      const result = await Effect.runPromise(
        service.fork({
          ...ref,
          forkPoint: { messageId: "completed-reply" },
          destination: { kind: "same_folder" },
        }),
      );
      expect(requests).toHaveLength(1);
      expect(requests[0]).toMatchObject({
        parentExternalSessionId: started.session.externalSessionId,
        sourceWorkingDirectory: source.executionTarget.workingDirectory,
        workingDirectory: source.executionTarget.workingDirectory,
        model: selectedModel,
        systemPrompt: "Original prompt.",
        forkPoint: { messageId: "completed-reply" },
      });
      expect(result.record).toMatchObject({
        externalSessionId: "fork-native",
        executionTarget: source.executionTarget,
        targetBranch: source.targetBranch,
        roleSnapshot: source.roleSnapshot,
        selectedModel,
        manualTitle:
          location === "local_worktree" ? "a".repeat(112) + " (fork)" : "My session (fork)",
        archivedAt: null,
      });
      expect(await Effect.runPromise(service.get(ref))).toEqual(source);
      expect(await Effect.runPromise(service.listActive("fairnest"))).toHaveLength(2);
      expect(h.calls).toEqual(["save"]);
    },
  );

  test("an excluded source model blocks a new fork before creating its worktree", async () => {
    const h = setup();
    const draft = await Effect.runPromise(h.service.create(input()));
    const ref = { workspaceId: "fairnest", sessionId: draft.session.id };
    await Effect.runPromise(h.service.start(ref));
    h.calls.length = 0;
    const service = createService({
      ...h.dependencies,
      ...workspaceLaunchModels(input().selectedModel!),
    });
    expect(
      (
        await failureOf(
          service.fork({
            ...ref,
            forkPoint: { messageId: "completed-reply" },
            destination: { kind: "new_worktree", name: "fork-chat", branchName: "odt/fork-chat" },
          }),
        )
      ).message,
    ).toMatch("No models are enabled");
    expect(h.calls).toEqual([]);
  });

  test("rejects a fork worktree with a tracked-upstream target before creating it", async () => {
    const h = setup();
    const draft = await Effect.runPromise(
      h.service.create({ ...input(), targetBranch: { branch: "@{upstream}" } }),
    );
    const ref = { workspaceId: "fairnest", sessionId: draft.session.id };
    await Effect.runPromise(h.service.start(ref));
    const source = await Effect.runPromise(h.service.get(ref));
    h.calls.length = 0;
    expect(
      (
        await failureOf(
          h.service.fork({
            ...ref,
            forkPoint: { messageId: "completed-reply" },
            destination: { kind: "new_worktree", name: "fork-chat", branchName: "odt/fork-chat" },
          }),
        )
      ).message,
    ).toMatch("Tracked upstream is available only for the current checkout.");
    expect(h.calls).toEqual([]);
    expect(await Effect.runPromise(h.service.get(ref))).toEqual(source);
  });

  test("removes fork resources after the fork save fails", async () => {
    const h = setup();
    const draft = await Effect.runPromise(h.service.create(input()));
    const ref = { workspaceId: "fairnest", sessionId: draft.session.id };
    await Effect.runPromise(h.service.start(ref));
    h.dependencies.git.getCurrentBranch = () =>
      Effect.succeed({ name: "main", detached: false, revision: "source-commit" });
    h.state.failSave = true;
    h.calls.length = 0;
    const service = createService({
      ...h.dependencies,
      live: {
        ...h.dependencies.live,
        forkSession: (request) =>
          Effect.succeed({
            runnerId: request.runnerId,
            externalSessionId: "fork-native",
            runtimeKind: request.runtimeKind,
            workingDirectory: request.workingDirectory,
            startedAt: "2026-10-22T12:00:00Z",
            status: "idle",
          }),
      },
    });
    const result = await Effect.runPromise(
      Effect.result(
        service.fork({
          ...ref,
          forkPoint: { messageId: "completed-reply" },
          destination: { kind: "new_worktree", name: "fork-chat", branchName: "odt/fork-chat" },
        }),
      ),
    );
    expect(result._tag).toBe("Failure");
    if (result._tag === "Failure") {
      expect(result.failure.message).toContain("database write failed");
      expect(result.failure.message).toContain(
        "Native history for runtime session 'fork-native' can remain.",
      );
    }
    expect(h.calls).toEqual([
      "worktree",
      "copy",
      "actions",
      "save",
      "stop",
      "release",
      "remove-worktree",
      "delete-branch",
    ]);
    expect(h.paths.has(h.state.worktree)).toBe(false);
    expect(h.branches.has("refs/heads/odt/fork-chat")).toBe(false);
    expect(await Effect.runPromise(service.listActive("fairnest"))).toHaveLength(1);
  });

  test.each(["typed", "defect", "throw"] as const)(
    "returns a committed workspace fork with a publication warning: %s",
    async (failure) => {
      const h = setup();
      const draft = await Effect.runPromise(h.service.create(input()));
      const ref = { workspaceId: "fairnest", sessionId: draft.session.id };
      await Effect.runPromise(h.service.start(ref));
      const service = createService({
        ...h.dependencies,
        live: {
          ...h.dependencies.live,
          forkSession: (request) =>
            Effect.succeed({
              runnerId: request.runnerId,
              externalSessionId: "fork-native",
              runtimeKind: request.runtimeKind,
              workingDirectory: request.workingDirectory,
              startedAt: "2026-10-22T12:00:00Z",
              status: "idle",
            }),
        },
      });
      const router = createEffectHostCommandRouter({
        runnerId: TEST_RUNNER_ID,
        handlers: createWorkspaceSessionCommandHandlers(service, () => {
          if (failure === "throw") throw new Error("event callback failed");
          return failure === "defect"
            ? Effect.die(new Error("event callback failed"))
            : Effect.fail(
                new HostOperationError({
                  operation: "test.publish",
                  message: "event bus unavailable",
                }),
              );
        }),
      });
      const result = await Effect.runPromise(
        invokeHostCommand(router, "workspace_session_fork", {
          ...ref,
          forkPoint: { messageId: "completed-reply" },
          destination: { kind: "same_folder" },
        }),
      );
      expect(result).toMatchObject({
        record: { externalSessionId: "fork-native" },
        syncWarning: expect.stringContaining("fork was saved"),
      });
      expect(await Effect.runPromise(service.listActive("fairnest"))).toHaveLength(2);
      expect(h.calls).not.toContain("stop");
      expect(h.calls).not.toContain("release");
    },
  );

  test("releases a failed fork even when stopping it fails and keeps the source worktree", async () => {
    const h = setup();
    const draft = await Effect.runPromise(h.service.create(worktreeInput()));
    const ref = { workspaceId: "fairnest", sessionId: draft.session.id };
    await Effect.runPromise(h.service.start(ref));
    const source = await Effect.runPromise(h.service.get(ref));
    h.calls.length = 0;
    h.state.failSave = true;
    h.state.failStop = true;
    const service = createService({
      ...h.dependencies,
      live: {
        ...h.dependencies.live,
        forkSession: (request) =>
          Effect.succeed({
            runnerId: request.runnerId,
            externalSessionId: "fork-native",
            runtimeKind: request.runtimeKind,
            workingDirectory: request.workingDirectory,
            startedAt: "2026-10-22T12:00:00Z",
            status: "idle",
          }),
      },
    });
    const result = await Effect.runPromise(
      Effect.result(
        service.fork({
          ...ref,
          forkPoint: { messageId: "completed-reply" },
          destination: { kind: "same_folder" },
        }),
      ),
    );
    expect(result._tag).toBe("Failure");
    if (result._tag === "Failure") {
      expect(result.failure.message).toContain("stop failed");
      expect(result.failure.message).toContain(
        "Native history for runtime session 'fork-native' can remain.",
      );
    }
    expect(h.calls).toEqual(["save", "stop", "release"]);
    expect(h.paths.has(source.executionTarget.workingDirectory)).toBe(true);
    expect(await Effect.runPromise(service.get(ref))).toEqual(source);
    expect(await Effect.runPromise(service.listActive("fairnest"))).toHaveLength(1);
  });

  test.each(["codex", "claude"] as const)(
    "keeps a fresh %s manual rename until the first turn ends",
    async (runtimeKind) => {
      const h = setup();
      const draft = await Effect.runPromise(
        h.service.create({
          ...input(),
          runtimeKind,
          selectedModel: { ...input().selectedModel!, runtimeKind },
        }),
      );
      const ref = { workspaceId: "fairnest", sessionId: draft.session.id };
      await Effect.runPromise(h.service.start(ref));

      const renamed = await Effect.runPromise(
        h.service.rename({ ...ref, manualTitle: "New title" }),
      );
      expect(renamed.manualTitle).toBe("New title");
      expect(h.titles).toEqual([]);
    },
  );

  test.each(["default target", "checkout"] as const)(
    "protects the %s branch when the stored worktree is missing",
    async (protectedBy) => {
      const h = setup();
      const { session } = await Effect.runPromise(h.service.create(worktreeInput()));
      if (session.executionTarget.kind !== "local_worktree") throw new Error("Expected worktree");
      const target = session.executionTarget;
      const branchName = target.branchName;
      if (branchName === null) throw new Error("Expected named branch");
      h.paths.clear();
      h.registered.clear();
      const config = await Effect.runPromise(
        h.dependencies.settings
          .readRepoSettings("fairnest")
          .pipe(Effect.flatMap((read) => requireShared(read, SHARED_SETTING_NAMES))),
      );
      const protectedConfig = {
        ...config,
        repoPath: database.repoPath,
        defaultTargetBranch: {
          branch: protectedBy === "default target" ? branchName : "other",
        },
      };
      const git = {
        ...h.dependencies.git,
        getCurrentBranch: () =>
          Effect.succeed({
            name: protectedBy === "checkout" ? branchName : "other",
            detached: false,
          }),
      };
      const dependencies = {
        ...h.dependencies,
        settings: {
          ...h.dependencies.settings,
          ...savedRepoSettingsReads(protectedConfig),
        },
        git,
        sessionWorktrees: createLocalSessionWorktreeRemoval({
          git,
          filesystem: h.dependencies.filesystem,
          locations: { managedBase: () => Effect.succeed("/worktrees") },
          worktreeFiles: h.dependencies.worktreeFiles,
        }),
      };
      const service = createWorkspaceSessionService(dependencies);
      h.calls.length = 0;
      expect(
        (await failureOf(readWorkspaceSessionArchivePreview(dependencies, protectedConfig, target)))
          .message,
      ).toMatch("Cannot delete protected branch");
      expect(
        (
          await failureOf(
            removeWorkspaceSessionWorktree(
              dependencies,
              protectedConfig,
              target,
              target.workingDirectory,
            ),
          )
        ).message,
      ).toMatch("Cannot delete protected branch");
      expect(
        (
          await failureOf(
            service.archive({
              workspaceId: "fairnest",
              sessionId: session.id,
              confirmStop: true,
              removeWorktree: true,
              worktreeConfirmation: {
                workingDirectory: target.workingDirectory,
                branchName,
              },
            }),
          )
        ).message,
      ).toMatch("Cannot delete protected branch");
      expect(h.calls).not.toContain("delete-branch");
      expect(h.branches.has(`refs/heads/${target.branchName}`)).toBe(true);
      expect(
        await Effect.runPromise(service.get({ workspaceId: "fairnest", sessionId: session.id })),
      ).toEqual(session);
    },
  );

  test("archives a detached import after its worktree is removed outside the app", async () => {
    const h = setup();
    const session: WorkspaceSession = {
      id: "detached-import",
      runnerId: TEST_RUNNER_ID,
      runtimeKind: "opencode",
      externalSessionId: "native-detached",
      executionTarget: {
        kind: "local_worktree",
        workingDirectory: "/missing-detached-worktree",
        branchName: null,
        worktreeState: "present",
      },
      roleSnapshot: null,
      selectedModel: null,
      generatedTitle: null,
      manualTitle: "Detached import",
      targetBranch: null,
      createdAt: 1,
      updatedAt: 1,
      archivedAt: null,
    };
    await Effect.runPromise(
      h.dependencies.store.create({
        workspaceId: "fairnest",
        ownershipScope: workspaceSessionOwnership({ workspaceId: "fairnest" }),
        session,
      }),
    );

    const archived = await Effect.runPromise(
      h.service.archive({
        workspaceId: "fairnest",
        sessionId: session.id,
        confirmStop: true,
        removeWorktree: false,
      }),
    );
    expect(archived.archivedAt).not.toBeNull();
    expect(archived.executionTarget).toEqual(session.executionTarget);
    expect(
      (await failureOf(h.service.restore({ workspaceId: "fairnest", sessionId: session.id })))
        .message,
    ).toMatch("not a registered worktree");
    h.paths.add(session.executionTarget.workingDirectory);
    h.registered.add(session.executionTarget.workingDirectory);
    const restored = await Effect.runPromise(
      h.service.restore({ workspaceId: "fairnest", sessionId: session.id }),
    );
    expect(restored.archivedAt).toBeNull();
  });

  test("first-send startup requires the shared runtime to be ready in the real registry", async () => {
    const h = setup();
    const orchestrator = createRuntimeOrchestrator({
      drivers: createTestRuntimeDrivers((kind) =>
        Effect.succeed(testRuntimeHandle(kind, "shared-opencode")),
      ),
      settings: {
        readRuntimeProfiles: () => Effect.succeed(testRuntimeProfiles()),
        listWorkspaces: () => Effect.succeed([]),
      },
      liveSessions: { listAffectedSessions: () => Effect.succeed([]) },
      observer: { statusChanged: () => {}, backgroundFailure: () => {} },
    });
    const registry = createRuntimeRegistryPort(orchestrator);
    const service = createService({
      ...h.dependencies,
      runtime: { requireReady: registry.requireReady },
    });
    const draft = await Effect.runPromise(service.create(input()));
    const ref = { workspaceId: "fairnest", sessionId: draft.session.id };
    try {
      // The frontend never starts a runtime: a disabled kind fails before any live session starts.
      expect((await failureOf(service.start(ref))).message).toMatch(
        "The OpenCode runtime is disabled. Turn it on in Settings > Agent runtimes.",
      );
      expect(h.starts).toEqual([]);
      expect((await Effect.runPromise(service.get(ref))).externalSessionId).toBeNull();

      // Enable OpenCode through a saved settings change.
      await Effect.runPromise(
        orchestrator.withSettingsChange(["opencode"], (session) =>
          Effect.gen(function* () {
            const check = yield* session.check(
              planSettingsChange(
                testRuntimeProfiles(),
                testRuntimeProfiles({ opencode: "opencode" }),
              ),
              undefined,
            );
            if (check.type !== "accepted") throw new Error("Expected an accepted settings change.");
            yield* check.apply;
          }),
        ),
      );
      const created = await Effect.runPromise(service.start(ref));
      expect(created.session.externalSessionId).toBe("native-1");
      expect(h.starts).toHaveLength(1);
      expect(await Effect.runPromise(service.listActive("fairnest"))).toEqual([created.session]);
    } finally {
      await Effect.runPromise(registry.stopAllRuntimes());
    }
  });

  test.each(["edit", "delete"] as const)(
    "persists a draft and keeps its Role snapshot after a role %s",
    async (change) => {
      const h = setup();
      const created = await Effect.runPromise(h.service.create(input()));
      expect(h.calls).toEqual(["save"]);
      expect(h.starts).toEqual([]);
      expect(created.session.externalSessionId).toBeNull();
      if (change === "edit") h.roles[0]!.systemPrompt = "Edited prompt.";
      else h.roles.splice(0, 1);
      const ref = { workspaceId: "fairnest", sessionId: created.session.id };
      const started = await Effect.runPromise(h.service.start(ref));
      expect(h.calls).toEqual(["save", "require-runtime", "start", "bind"]);
      expect(h.starts[0]).toMatchObject({
        runnerId: TEST_RUNNER_ID,
        workspaceId: "fairnest",
        workingDirectory: database.repoPath,
        sessionScope: { kind: "repository", workspaceId: "fairnest", title: "My session" },
        systemPrompt: "Original prompt.",
        model: input().selectedModel,
      });
      expect(created.session).toMatchObject({
        manualTitle: "My session",
        generatedTitle: null,
        archivedAt: null,
        roleSnapshot: { name: "Reviewer", systemPrompt: "Original prompt." },
        selectedModel: input().selectedModel,
      });
      expect(await Effect.runPromise(h.service.listActive("fairnest"))).toEqual([started.session]);
      expect(await Effect.runPromise(h.service.start(ref))).toEqual({
        session: started.session,
        runtimeSession: expect.objectContaining({
          externalSessionId: started.session.externalSessionId,
        }),
      });
      expect(h.starts).toHaveLength(1);
    },
  );

  test("renames the bound runtime session with the new Workspace Session title", async () => {
    const h = setup();
    const { session } = await Effect.runPromise(h.service.create(input()));
    const ref = { workspaceId: "fairnest", sessionId: session.id };
    await Effect.runPromise(h.service.start(ref));
    h.calls.length = 0;

    const renamed = await Effect.runPromise(h.service.rename({ ...ref, manualTitle: "Renamed" }));

    expect(renamed.manualTitle).toBe("Renamed");
    expect(h.titles).toEqual(["Renamed"]);
    expect(h.calls).toEqual(["rename", "title"]);
  });

  test("keeps the saved title and succeeds when the runtime does not hold the session", async () => {
    const h = setup();
    const { session } = await Effect.runPromise(
      h.service.create({ ...input(), manualTitle: null }),
    );
    const ref = { workspaceId: "fairnest", sessionId: session.id };
    await Effect.runPromise(h.service.start(ref));
    h.calls.length = 0;
    h.state.titleNotAttached = true;

    const renamed = await Effect.runPromise(h.service.rename({ ...ref, manualTitle: "Renamed" }));

    expect(renamed.manualTitle).toBe("Renamed");
    expect(h.titles).toEqual([]);
    expect(h.calls).toEqual(["rename", "title"]);
    expect((await Effect.runPromise(h.service.get(ref))).manualTitle).toBe("Renamed");
  });

  test("renames a draft without touching a runtime session", async () => {
    const h = setup();
    const { session } = await Effect.runPromise(h.service.create(input()));
    h.calls.length = 0;

    const renamed = await Effect.runPromise(
      h.service.rename({ workspaceId: "fairnest", sessionId: session.id, manualTitle: "Draft" }),
    );

    expect(renamed.manualTitle).toBe("Draft");
    expect(h.titles).toEqual([]);
    expect(h.calls).toEqual(["rename"]);
  });

  test("fails the rename and keeps the durable title when the runtime is unavailable", async () => {
    const h = setup();
    const { session } = await Effect.runPromise(h.service.create(input()));
    const ref = { workspaceId: "fairnest", sessionId: session.id };
    await Effect.runPromise(h.service.start(ref));
    const offline = createWorkspaceSessionService({
      ...h.dependencies,
      live: {
        ...h.dependencies.live,
        updateSessionTitle: () =>
          Effect.fail(
            new HostResourceError({
              resource: "agent_session_live_adapter",
              operation: "resolveForScope",
              message: "No live opencode runtime owns the repository.",
            }),
          ),
      },
    });

    expect((await failureOf(offline.rename({ ...ref, manualTitle: "Renamed" }))).message).toMatch(
      "No live opencode runtime owns the repository.",
    );
    expect(h.titles).toEqual([]);
    expect(
      h.calls.filter((call) => call === "rename" || call === "setPersistedTitle"),
    ).toHaveLength(2);
    expect((await Effect.runPromise(h.service.get(ref))).manualTitle).toBe("My session");
  });

  test("restores the durable title when the runtime rejects the rename", async () => {
    const h = setup();
    const { session } = await Effect.runPromise(h.service.create(input()));
    const ref = { workspaceId: "fairnest", sessionId: session.id };
    await Effect.runPromise(h.service.start(ref));
    h.calls.length = 0;
    h.state.failRename = true;

    expect((await failureOf(h.service.rename({ ...ref, manualTitle: "Renamed" }))).message).toMatch(
      "runtime rename failed",
    );
    expect(h.titles).toEqual([]);
    expect(h.calls).toEqual(["rename", "title", "setPersistedTitle"]);
    expect((await Effect.runPromise(h.service.get(ref))).manualTitle).toBe("My session");
  });

  test("restores an imported title longer than the input limit when the runtime rejects the rename", async () => {
    const h = setup();
    const { session } = await Effect.runPromise(h.service.create(input()));
    const ref = { workspaceId: "fairnest", sessionId: session.id };
    await Effect.runPromise(h.service.start(ref));
    const importedTitle = "a".repeat(140);
    await Effect.runPromise(
      h.dependencies.store.setPersistedTitle({
        workspaceId: "fairnest",
        sessionId: session.id,
        manualTitle: importedTitle,
      }),
    );
    h.calls.length = 0;
    h.state.failRename = true;

    expect((await failureOf(h.service.rename({ ...ref, manualTitle: "Renamed" }))).message).toMatch(
      "runtime rename failed",
    );
    expect(h.calls).toEqual(["rename", "title", "setPersistedTitle"]);
    expect((await Effect.runPromise(h.service.get(ref))).manualTitle).toBe(importedTitle);
  });

  test("keeps both titles unchanged when the durable rename of an unnamed session fails", async () => {
    const h = setup();
    const { session } = await Effect.runPromise(
      h.service.create({ ...input(), manualTitle: null }),
    );
    const ref = { workspaceId: "fairnest", sessionId: session.id };
    await Effect.runPromise(h.service.start(ref));
    h.calls.length = 0;
    h.state.failRenameSave = true;

    expect((await failureOf(h.service.rename({ ...ref, manualTitle: "Renamed" }))).message).toMatch(
      "database rename failed",
    );
    expect(h.titles).toEqual([]);
    expect(h.calls).toEqual(["rename"]);
    expect((await Effect.runPromise(h.service.get(ref))).manualTitle).toBeNull();
  });

  test("clears the manual title back to the generated runtime title", async () => {
    const h = setup();
    const { session } = await Effect.runPromise(h.service.create(input()));
    const ref = { workspaceId: "fairnest", sessionId: session.id };
    await Effect.runPromise(h.service.start(ref));
    await Effect.runPromise(
      h.dependencies.store.recordAcceptedMessage({
        workspaceId: "fairnest",
        sessionId: session.id,
        generatedTitle: "Generated from message",
        occurredAt: Date.parse("2026-09-07T10:00:00Z"),
      }),
    );
    h.titles.length = 0;

    const renamed = await Effect.runPromise(h.service.rename({ ...ref, manualTitle: "" }));

    expect(renamed.manualTitle).toBeNull();
    expect(h.titles).toEqual(["Generated from message"]);
  });

  test("rejects clearing a title that has no generated title to fall back on", async () => {
    const h = setup();
    const { session } = await Effect.runPromise(h.service.create(input()));
    const ref = { workspaceId: "fairnest", sessionId: session.id };
    await Effect.runPromise(h.service.start(ref));

    expect((await failureOf(h.service.rename({ ...ref, manualTitle: null }))).message).toMatch(
      "This session has no generated title. Send a message first, or enter a name.",
    );
    expect(h.titles).toEqual([]);
    expect(h.calls).not.toContain("rename");
    expect((await Effect.runPromise(h.service.get(ref))).manualTitle).toBe("My session");
  });

  test("keeps the runtime title when the durable rename fails", async () => {
    const h = setup();
    const { session } = await Effect.runPromise(h.service.create(input()));
    const ref = { workspaceId: "fairnest", sessionId: session.id };
    await Effect.runPromise(h.service.start(ref));
    h.calls.length = 0;
    h.state.failRenameSave = true;

    expect((await failureOf(h.service.rename({ ...ref, manualTitle: "Renamed" }))).message).toMatch(
      "database rename failed",
    );
    expect(h.titles).toEqual([]);
    expect(h.calls).toEqual(["rename"]);
    expect((await Effect.runPromise(h.service.get(ref))).manualTitle).toBe("My session");
  });

  test("reports the runtime failure and the failed durable restore together", async () => {
    const h = setup();
    const { session } = await Effect.runPromise(h.service.create(input()));
    const ref = { workspaceId: "fairnest", sessionId: session.id };
    await Effect.runPromise(h.service.start(ref));
    h.calls.length = 0;
    h.state.failRename = true;
    h.state.failRenameRollback = true;

    expect((await failureOf(h.service.rename({ ...ref, manualTitle: "Renamed" }))).message).toMatch(
      /runtime rename failed[\s\S]*Restoring the saved title also failed: database rename rollback failed/,
    );
    expect(h.titles).toEqual([]);
    expect(h.calls).toEqual(["rename", "title", "setPersistedTitle"]);
    expect((await Effect.runPromise(h.service.get(ref))).manualTitle).toBe("Renamed");
  });

  test("No Role supplies no Role prompt", async () => {
    const h = setup();
    const created = await Effect.runPromise(
      h.service.create({ ...input(), customAgentRoleId: null, manualTitle: null }),
    );
    expect(created.session.roleSnapshot).toBeNull();
    await Effect.runPromise(
      h.service.start({ workspaceId: "fairnest", sessionId: created.session.id }),
    );
    expect(h.starts[0]?.systemPrompt).toBe("");
  });

  test("starts, reattaches, and forks a Workflow designer session with the current built-in prompt", async () => {
    const h = setup();
    const savedRole = {
      id: BUILTIN_WORKFLOW_DESIGNER_ROLE_ID,
      name: "Workflow designer",
      systemPrompt: "Older built-in instructions.",
    };
    h.roles.push(savedRole);
    const resumes: AgentSessionControlResumeInput[] = [];
    const forks: AgentSessionControlForkInput[] = [];
    const service = createService({
      ...h.dependencies,
      live: {
        ...h.dependencies.live,
        resumeSession: (request) => {
          resumes.push(request);
          return h.dependencies.live.resumeSession(request);
        },
        forkSession: (request) =>
          Effect.sync(() => {
            forks.push(request);
            return {
              runnerId: request.runnerId,
              externalSessionId: "fork-native",
              runtimeKind: request.runtimeKind,
              workingDirectory: request.workingDirectory,
              startedAt: "2026-10-22T12:00:00Z",
              status: "idle" as const,
            };
          }),
      },
    });
    const created = await Effect.runPromise(
      service.create({ ...input(), customAgentRoleId: BUILTIN_WORKFLOW_DESIGNER_ROLE_ID }),
    );
    const ref = { workspaceId: "fairnest", sessionId: created.session.id };
    await Effect.runPromise(service.start(ref));
    await Effect.runPromise(service.start(ref));
    h.state.observation = "running";
    const fork = await Effect.runPromise(
      service.fork({
        ...ref,
        forkPoint: { messageId: "completed-reply" },
        destination: { kind: "same_folder" },
      }),
    );
    const designer = {
      sessionScope: expect.objectContaining({
        kind: "repository",
        workspaceId: "fairnest",
        builtinRole: BUILTIN_WORKFLOW_DESIGNER_ROLE_ID,
      }),
      systemPrompt: BUILTIN_WORKFLOW_DESIGNER_ROLE.systemPrompt,
    };
    expect(h.starts).toEqual([expect.objectContaining(designer)]);
    expect(resumes).toEqual([expect.objectContaining(designer)]);
    expect(forks).toEqual([expect.objectContaining(designer)]);
    expect(fork.record.roleSnapshot).toEqual(savedRole);
    expect((await Effect.runPromise(service.get(ref))).roleSnapshot).toEqual(savedRole);
  });

  const recordStartup = () => {
    const snapshots: StartupOperationSnapshot[] = [];
    const progress = createStartupProgressRecorder(
      {
        context: { startupAttemptId: "attempt", operationId: "operation" },
        hostInstanceId: "host",
        workspaceId: "fairnest",
        scope: { kind: "workspace" },
      },
      (snapshot) => snapshots.push(snapshot),
      () => Effect.die(new Error("The test does not finalize a startup.")),
      () => Effect.void,
    );
    return { snapshots, progress };
  };

  test("worktree creation publishes every setup step in one snapshot", async () => {
    const h = setup();
    const { snapshots, progress } = recordStartup();
    await Effect.runPromise(h.service.create(worktreeInput()).pipe(withStartupProgress(progress)));

    const planned = snapshots.find((snapshot) =>
      snapshot.steps.some((step) => step.id === "checkout"),
    );
    expect(planned?.steps.map((step) => `${step.id}:${step.state}`)).toEqual([
      "checkout:pending",
      "upstream:pending",
      "copies:pending",
      "action:setup:pending",
    ]);
  });

  test("a rejected worktree directory publishes no setup steps", async () => {
    const h = setup();
    h.paths.add(path.join(database.configDir, "worktrees", "workspace-sessions", "my-feature"));
    const { snapshots, progress } = recordStartup();
    expect(
      (await failureOf(h.service.create(worktreeInput()).pipe(withStartupProgress(progress))))
        .message,
    ).toMatch("Worktree directory already exists");

    expect(snapshots.flatMap((snapshot) => snapshot.steps.map((step) => step.id))).toEqual([]);
  });

  test("worktree creation starts from the target branch and runs Workspace setup before runtime startup", async () => {
    const h = setup();
    h.state.changed = true;
    const { session } = await Effect.runPromise(h.service.create(worktreeInput()));
    expect(h.calls).toEqual(["worktree", "copy", "actions", "save"]);
    expect(h.state.worktree).toBe(
      path.join(database.configDir, "worktrees", "workspace-sessions", "my-feature"),
    );
    expect(session.executionTarget.workingDirectory).toBe(h.state.worktree);
    expect(session.targetBranch).toEqual({ remote: "origin", branch: "main" });
    expect(h.state.branch).toBe("odt/my-feature");
    expect(h.state.createBranch).toBe(true);
    expect(h.state.startPoint).toBe("refs/remotes/origin/main");
    expect(h.state.upstreamRemote).toBe("origin");
    expect(h.paths.has(h.state.worktree)).toBe(true);
    expect(h.actionRuns).toEqual([{ worktreePath: h.state.worktree }]);
  });

  test("does not run worktree actions in the current checkout", async () => {
    const h = setup();
    await Effect.runPromise(h.service.create(input()));
    expect(h.actionRuns).toEqual([]);
    expect(h.calls).not.toContain("actions");
  });

  test("removes the new worktree and reports the action message when a worktree action fails", async () => {
    const h = setup();
    h.state.failActions = true;
    const error = await Effect.runPromise(Effect.flip(h.service.create(worktreeInput())));
    expect(error).toMatchObject({ operation: "workspaceSession.worktreeActions" });
    // The last output in the message depends on the shell of the machine.
    expect(error.message).toStartWith('"Setup" stopped with exit code 1.');
    expect(h.calls).toEqual(["worktree", "copy", "actions", "remove-worktree", "delete-branch"]);
    expect(h.paths.size).toBe(0);
    expect(h.branches.size).toBe(0);
    expect(await Effect.runPromise(h.service.listActive("fairnest"))).toEqual([]);
  });

  test("removes the new worktree and branch when the chat save fails", async () => {
    const h = setup();
    h.state.failSave = true;
    expect((await failureOf(h.service.create(worktreeInput()))).message).toMatch(
      "database write failed",
    );
    expect(h.calls).toEqual([
      "worktree",
      "copy",
      "actions",
      "save",
      "remove-worktree",
      "delete-branch",
    ]);
  });

  test("accepts drive-qualified paths from a Windows worktree port", async () => {
    const h = setup();
    h.dependencies.paths.defaultWorktreeBasePath = () => "C:\\worktrees";
    h.dependencies.paths.join = path.win32.join;
    h.dependencies.filesystem.join = path.win32.join;
    const { session } = await Effect.runPromise(h.service.create(worktreeInput()));
    expect(session.executionTarget.workingDirectory).toBe(
      "C:\\worktrees\\workspace-sessions\\my-feature",
    );
    expect(h.calls).toEqual(["worktree", "copy", "actions", "save"]);
  });

  test("uses an explicit new branch name without changing the worktree name", async () => {
    const h = setup();
    await Effect.runPromise(
      h.service.create({
        ...worktreeInput(),
        worktree: { mode: "from_name", name: "review-ui", branchName: "feature/custom-ui" },
      }),
    );
    expect(h.state.worktree).toBe(
      path.join(database.configDir, "worktrees", "workspace-sessions", "review-ui"),
    );
    expect(h.state.branch).toBe("feature/custom-ui");
    expect(h.state.createBranch).toBe(true);
    expect(h.state.startPoint).toBe("refs/remotes/origin/main");
  });

  test("a new branch from a local target sets no upstream", async () => {
    const h = setup();
    h.branches.add("refs/heads/develop");
    const { session } = await Effect.runPromise(
      h.service.create({ ...worktreeInput(), targetBranch: { branch: "develop" } }),
    );
    expect(session.targetBranch).toEqual({ branch: "develop" });
    expect(h.state.startPoint).toBe("refs/heads/develop");
    expect(h.state.upstreamRemote).toBeNull();
  });

  test("an unavailable target fails creation before any Git write", async () => {
    const h = setup();
    const error = await Effect.runPromise(
      Effect.flip(
        h.service.create({
          ...worktreeInput(),
          targetBranch: { remote: "origin", branch: "release" },
        }),
      ),
    );
    expect(error).toMatchObject({
      field: "targetBranch",
      message:
        "Target branch origin/release is unavailable. Fetch it or select another target branch.",
    });
    expect(h.calls).toEqual([]);
    expect(h.paths.size).toBe(0);
  });

  test("creation cleanup deletes the tracking ref that the upstream setup created", async () => {
    const h = setup();
    h.state.createdTrackingRef = "refs/remotes/origin/odt/my-feature";
    h.state.failActions = true;
    await Effect.runPromise(Effect.flip(h.service.create(worktreeInput())));
    expect(h.state.deletedReferences).toEqual(["refs/remotes/origin/odt/my-feature"]);
    expect(h.paths.size).toBe(0);
  });

  test("an existing branch worktree does not check or use the target", async () => {
    const h = setup();
    h.branches.add("refs/heads/feature/existing");
    const { session } = await Effect.runPromise(
      h.service.create({
        ...worktreeInput(),
        worktree: { mode: "from_branch", name: "existing", branchName: "feature/existing" },
        targetBranch: { remote: "origin", branch: "release" },
      }),
    );
    expect(session.targetBranch).toEqual({ remote: "origin", branch: "release" });
    expect(h.state.createBranch).toBe(false);
    expect(h.state.startPoint).toBeUndefined();
    expect(h.state.upstreamRemote).toBeNull();
  });

  test("set target branch saves the target without changing the chat order", async () => {
    const h = setup();
    const { session } = await Effect.runPromise(h.service.create(input()));
    const ref = { workspaceId: "fairnest", sessionId: session.id };
    const upstream = await Effect.runPromise(
      h.service.setTargetBranch({ ...ref, targetBranch: { branch: "@{upstream}" } }),
    );
    expect(upstream).toEqual({ ...session, targetBranch: { branch: "@{upstream}" } });
    expect(await Effect.runPromise(h.service.get(ref))).toEqual(upstream);
  });

  test("set target branch rejects tracked upstream for a worktree chat", async () => {
    const h = setup();
    const { session } = await Effect.runPromise(h.service.create(worktreeInput()));
    const ref = { workspaceId: "fairnest", sessionId: session.id };
    expect(
      (
        await failureOf(
          h.service.setTargetBranch({ ...ref, targetBranch: { branch: "@{upstream}" } }),
        )
      ).message,
    ).toMatch("Tracked upstream is available only for the current checkout.");
    expect(await Effect.runPromise(h.service.get(ref))).toEqual(session);
  });

  test("set target branch rejects an archived chat", async () => {
    const h = setup();
    const { session } = await Effect.runPromise(h.service.create(input()));
    const ref = { workspaceId: "fairnest", sessionId: session.id };
    const archived = await Effect.runPromise(
      h.service.archive({ ...ref, confirmStop: false, removeWorktree: false }),
    );
    expect(
      (await failureOf(h.service.setTargetBranch({ ...ref, targetBranch: { branch: "main" } })))
        .message,
    ).toMatch("Restore this Workspace Session before changing its target branch.");
    expect(await Effect.runPromise(h.service.get(ref))).toEqual(archived);
  });

  test("an archived chat with a removed worktree changes its target, and restore uses it", async () => {
    const h = setup();
    const { session } = await Effect.runPromise(h.service.create(worktreeInput()));
    const ref = { workspaceId: "fairnest", sessionId: session.id };
    await Effect.runPromise(
      h.service.archive({
        ...ref,
        confirmStop: true,
        removeWorktree: true,
        worktreeConfirmation: {
          workingDirectory: session.executionTarget.workingDirectory,
          branchName: "odt/my-feature",
        },
      }),
    );
    expect(
      (
        await failureOf(
          h.service.setTargetBranch({ ...ref, targetBranch: { branch: "@{upstream}" } }),
        )
      ).message,
    ).toMatch("Tracked upstream is available only for the current checkout.");
    h.branches.add("refs/heads/develop");
    const changed = await Effect.runPromise(
      h.service.setTargetBranch({ ...ref, targetBranch: { branch: "develop" } }),
    );
    expect(changed.archivedAt).not.toBeNull();
    expect(changed.targetBranch).toEqual({ branch: "develop" });
    await Effect.runPromise(h.service.restore(ref));
    expect(h.state.startPoint).toBe("refs/heads/develop");
  });

  test("restore rejects a Tracked upstream default before any Git write", async () => {
    const h = setup();
    const { session } = await Effect.runPromise(h.service.create(worktreeInput()));
    const ref = { workspaceId: "fairnest", sessionId: session.id };
    await Effect.runPromise(
      h.service.archive({
        ...ref,
        confirmStop: true,
        removeWorktree: true,
        worktreeConfirmation: {
          workingDirectory: session.executionTarget.workingDirectory,
          branchName: "odt/my-feature",
        },
      }),
    );
    // A chat saved before targets existed has no saved target.
    const sqlite = new Database(database.databasePath);
    try {
      sqlite.run("UPDATE workspace_sessions SET target_branch = NULL, target_remote = NULL");
    } finally {
      sqlite.close();
    }
    h.config.defaultTargetBranch = { branch: "@{upstream}" };
    h.calls.length = 0;
    const error = await Effect.runPromise(Effect.flip(h.service.restore(ref)));
    expect(error).toMatchObject({ field: "targetBranch" });
    expect(error.message).toContain("Choose a target branch for this session");
    expect(h.calls).toEqual([]);
    expect((await Effect.runPromise(h.service.get(ref))).archivedAt).not.toBeNull();
  });

  test("restore of a removed worktree recreates the branch from the saved target", async () => {
    const h = setup();
    const { session } = await Effect.runPromise(h.service.create(worktreeInput()));
    const ref = { workspaceId: "fairnest", sessionId: session.id };
    h.branches.add("refs/heads/develop");
    await Effect.runPromise(
      h.service.setTargetBranch({ ...ref, targetBranch: { branch: "develop" } }),
    );
    await Effect.runPromise(
      h.service.archive({
        ...ref,
        confirmStop: true,
        removeWorktree: true,
        worktreeConfirmation: {
          workingDirectory: session.executionTarget.workingDirectory,
          branchName: "odt/my-feature",
        },
      }),
    );
    const restored = await Effect.runPromise(h.service.restore(ref));
    expect(restored.targetBranch).toEqual({ branch: "develop" });
    expect(h.state.startPoint).toBe("refs/heads/develop");
  });

  test.each(["from_name", "from_branch"] as const)(
    "%s creation skips checkout status and retains its saved target through archive and restore",
    async (mode) => {
      const h = setup();
      if (mode === "from_branch") h.branches.add("refs/heads/odt/my-feature");
      h.dependencies.git.getStatus = () =>
        Effect.die(new Error("Creation must not read checkout status"));
      const events: unknown[] = [];
      const router = toPromiseHostCommandRouter(
        createEffectHostCommandRouter({
          runnerId: TEST_RUNNER_ID,
          handlers: createWorkspaceSessionCommandHandlers(h.service, (_workspaceId, session) =>
            Effect.sync(() => {
              events.push(session);
            }),
          ),
        }),
      );
      const { session } = await Effect.runPromise(
        h.service.create({
          ...worktreeInput(),
          worktree: { mode, name: "my-feature", branchName: "odt/my-feature" },
        }),
      );
      expect(session.executionTarget.kind).toBe("local_worktree");
      expect(h.calls).toEqual(["worktree", "copy", "actions", "save"]);
      expect(h.starts).toEqual([]);
      const ref = { workspaceId: "fairnest", sessionId: session.id };
      const started = await invokeHostCommand(router, "workspace_session_start", {
        ...ref,
        startup: { startupAttemptId: "attempt", operationId: "start" },
      });
      expect(h.starts[0]?.workingDirectory).toBe(session.executionTarget.workingDirectory);
      const callsBeforeArchive = [...h.calls];
      const archived = await invokeHostCommand(router, "workspace_session_archive", {
        ...ref,
        confirmStop: false,
      });
      expect(archived.archivedAt).not.toBeNull();
      expect(archived.executionTarget).toEqual(session.executionTarget);
      expect(h.registered.has(session.executionTarget.workingDirectory)).toBe(true);
      expect(h.branches.has("refs/heads/odt/my-feature")).toBe(true);
      expect(await Effect.runPromise(h.service.listActive("fairnest"))).toEqual([]);
      expect(await invokeHostCommand(router, "workspace_session_restore", ref)).toEqual(
        started.session,
      );
      expect(h.calls).toEqual(callsBeforeArchive);
      expect(h.starts).toHaveLength(1);
      expect(events).toEqual([started.session, archived, started.session]);
    },
  );

  test("checks out an existing branch directly without creating another branch", async () => {
    const h = setup();
    h.branches.add("refs/heads/feature/existing");
    await Effect.runPromise(
      h.service.create({
        ...worktreeInput(),
        worktree: { mode: "from_branch", name: "existing-review", branchName: "feature/existing" },
      }),
    );
    expect(h.state.worktree).toBe(
      path.join(database.configDir, "worktrees", "workspace-sessions", "existing-review"),
    );
    expect(h.state.branch).toBe("feature/existing");
    expect(h.state.createBranch).toBe(false);
    expect(h.state.startPoint).toBeUndefined();
    expect([...h.branches]).toEqual(["refs/heads/feature/existing"]);
  });

  test("rejects an already checked-out branch without changing it", async () => {
    const h = setup();
    const occupied = "/repos/Fair Nest/other checkout";
    h.branches.add("refs/heads/feature/existing");
    h.dependencies.git.listBranches = () =>
      Effect.succeed([
        { name: "feature/existing", isCurrent: false, isRemote: false, worktreePath: occupied },
      ]);
    const error = await Effect.runPromise(
      Effect.flip(
        h.service.create({
          ...worktreeInput(),
          worktree: { mode: "from_branch", name: "different-name", branchName: "feature/existing" },
        }),
      ),
    );
    expect(hostInvokeFailureFromError(error)).toEqual({
      kind: "workspace_session_validation",
      field: "worktree.branchName",
    });
    expect(error).toMatchObject({
      message: `Branch feature/existing is already checked out at ${occupied}. Choose another branch or use Current checkout.`,
    });
    expect(h.calls).toEqual([]);
    expect([...h.branches]).toEqual(["refs/heads/feature/existing"]);
  });

  test("keeps uncertain resources when Git does not confirm creation", async () => {
    const h = setup();
    h.state.partialCreate = true;
    expect((await failureOf(h.service.create(worktreeInput()))).message).toMatch(
      /Git did not confirm.*my-feature.*odt\/my-feature[\s\S]*git add failed after creation/,
    );
    expect(
      h.paths.has(path.join(database.configDir, "worktrees", "workspace-sessions", "my-feature")),
    ).toBe(true);
    expect(
      h.registered.has(
        path.join(database.configDir, "worktrees", "workspace-sessions", "my-feature"),
      ),
    ).toBe(true);
    expect(h.branches.has("refs/heads/odt/my-feature")).toBe(true);
    expect(h.calls).not.toContain("remove-worktree");
    expect(h.calls).not.toContain("delete-branch");
    expect(await Effect.runPromise(h.service.listActive("fairnest"))).toEqual([]);
  });

  test("retains the saved target when cancellation arrives during persistence", async () => {
    const h = setup();
    const cancellation = new AbortController();
    const service = createService({
      ...h.dependencies,
      store: {
        ...h.dependencies.store,
        create: (request) =>
          h.dependencies.store
            .create(request)
            .pipe(Effect.tap(() => Effect.sync(() => cancellation.abort()))),
      },
    });
    await expect(
      Effect.runPromise(service.create(worktreeInput()), { signal: cancellation.signal }),
    ).rejects.toThrow();
    const saved = await Effect.runPromise(service.listActive("fairnest"));
    expect(saved).toHaveLength(1);
    expect(h.paths.has(saved[0]!.executionTarget.workingDirectory)).toBe(true);
    expect(h.registered.has(saved[0]!.executionTarget.workingDirectory)).toBe(true);
    expect(h.branches.has("refs/heads/odt/my-feature")).toBe(true);
    expect(h.calls).not.toContain("remove-worktree");
    expect(h.calls).not.toContain("delete-branch");
  });

  test.each(["create", "restore"] as const)(
    "%s removes its acquired worktree when setup is interrupted",
    async (operation) => {
      const h = setup();
      const { session } = await Effect.runPromise(h.service.create(worktreeInput()));
      const ref = { workspaceId: "fairnest", sessionId: session.id };
      const archived = await Effect.runPromise(
        h.service.archive({
          ...ref,
          confirmStop: true,
          removeWorktree: true,
          worktreeConfirmation: {
            workingDirectory: session.executionTarget.workingDirectory,
            branchName: "odt/my-feature",
          },
        }),
      );
      await Effect.runPromise(
        Effect.scoped(
          Effect.gen(function* () {
            const entered = yield* Deferred.make<void>();
            const branchDeleted = yield* Deferred.make<void>();
            const service = createService(
              withRunnerSteps(h.terminalPty, {
                ...h.dependencies,
                git: {
                  ...h.dependencies.git,
                  deleteLocalBranch: (...args) =>
                    h.dependencies.git
                      .deleteLocalBranch(...args)
                      .pipe(Effect.andThen(Deferred.succeed(branchDeleted, undefined))),
                },
                worktreeFiles: {
                  ...h.dependencies.worktreeFiles,
                  copyConfiguredPaths: () =>
                    Deferred.succeed(entered, undefined).pipe(Effect.andThen(Effect.never)),
                },
              }),
            );
            const fiber = yield* Effect.forkScoped(
              operation === "create"
                ? service.create(worktreeInput()).pipe(Effect.asVoid)
                : service.restore(ref).pipe(Effect.asVoid),
            );
            yield* Deferred.await(entered);
            yield* Fiber.interrupt(fiber);
            const exit = yield* Fiber.await(fiber);
            expect(Exit.isFailure(exit) && Cause.hasInterrupts(exit.cause)).toBe(true);
            // The runner rolls back the canceled setup after the interruption.
            yield* Deferred.await(branchDeleted);
            expect(h.paths.size).toBe(0);
            expect(h.registered.size).toBe(0);
            expect(h.branches.size).toBe(0);
            expect(yield* service.get(ref)).toEqual(archived);
          }),
        ),
      );
    },
  );

  test.each(["partialCreate", "failActions", "failSave"] as const)(
    "preserves an existing branch when creation fails at %s",
    async (failure) => {
      const h = setup();
      h.branches.add("refs/heads/feature/existing");
      h.state[failure] = true;
      await failureOf(
        h.service.create({
          ...worktreeInput(),
          worktree: {
            mode: "from_branch",
            name: "existing-review",
            branchName: "feature/existing",
          },
        }),
      );
      expect([...h.branches]).toEqual(["refs/heads/feature/existing"]);
      expect(h.calls).not.toContain("delete-branch");
      const remaining = failure === "partialCreate" ? 1 : 0;
      expect(h.paths.size).toBe(remaining);
      expect(h.registered.size).toBe(remaining);
    },
  );

  test("rejects a missing existing branch without creating resources", async () => {
    const h = setup();
    expect(
      (
        await failureOf(
          h.service.create({
            ...worktreeInput(),
            worktree: { mode: "from_branch", name: "review", branchName: "missing" },
          }),
        )
      ).message,
    ).toMatch("Local branch no longer exists");
    expect(h.calls).toEqual([]);
  });

  test("rejects a directory collision without changing the directory or existing branch", async () => {
    const h = setup();
    h.paths.add(path.join(database.configDir, "worktrees", "workspace-sessions", "review"));
    h.branches.add("refs/heads/feature/existing");
    expect(
      (
        await failureOf(
          h.service.create({
            ...worktreeInput(),
            worktree: { mode: "from_branch", name: "review", branchName: "feature/existing" },
          }),
        )
      ).message,
    ).toMatch("Worktree directory already exists");
    expect([...h.paths]).toEqual([
      path.join(database.configDir, "worktrees", "workspace-sessions", "review"),
    ]);
    expect([...h.branches]).toEqual(["refs/heads/feature/existing"]);
    expect(h.calls).toEqual([]);
  });

  test.each(["worktree path", "registered worktree", "branch"] as const)(
    "rejects an existing %s without changing it",
    async (collision) => {
      const h = setup();
      const directory = path.join(
        database.configDir,
        "worktrees",
        "workspace-sessions",
        "my-feature",
      );
      if (collision === "branch") h.branches.add("refs/heads/odt/my-feature");
      else {
        h.paths.add(directory);
        if (collision === "registered worktree") h.registered.add(directory);
      }
      const error = await Effect.runPromise(Effect.flip(h.service.create(worktreeInput())));
      expect(hostInvokeFailureFromError(error)).toEqual({
        kind: "workspace_session_validation",
        field: collision === "branch" ? "worktree.branchName" : "worktree.name",
      });
      expect(error).toMatchObject({
        message:
          collision === "branch"
            ? "Branch already exists: odt/my-feature. Choose another name or use Existing branch."
            : `Worktree directory already exists: ${directory}. Choose another name.`,
      });
      expect(h.calls).toEqual([]);
      expect(h.branches.has("refs/heads/odt/my-feature")).toBe(collision === "branch");
      expect(h.paths.has(directory)).toBe(collision !== "branch");
      expect(h.registered.has(directory)).toBe(collision === "registered worktree");
    },
  );

  test.each(["failActions", "failSave"] as const)(
    "rolls back all created Git resources after %s",
    async (failure) => {
      const h = setup();
      h.state[failure] = true;
      await Effect.runPromise(Effect.flip(h.service.create(worktreeInput())));
      expect(h.paths.size).toBe(0);
      expect(h.branches.size).toBe(0);
      expect(h.registered.size).toBe(0);
      expect(h.calls.slice(-2)).toEqual(["remove-worktree", "delete-branch"]);
      expect(h.calls).not.toContain("release");
      expect(await Effect.runPromise(h.service.listActive("fairnest"))).toEqual([]);
    },
  );

  test("reports original failure and cleanup failure together", async () => {
    const h = setup();
    h.state.failSave = true;
    h.state.failCleanup = true;
    expect((await failureOf(h.service.create(worktreeInput()))).message).toMatch(
      /database write failed[\s\S]*worktree removal failed/,
    );
  });

  test.each([false, true])(
    "archive waits for handoff settlement before touching the chat, remove worktree: %s",
    async (removeWorktree) => {
      const h = setup();
      const { session } = await Effect.runPromise(h.service.create(worktreeInput()));
      const ref = { workspaceId: h.config.workspaceId, sessionId: session.id };
      const { session: active } = await Effect.runPromise(h.service.start(ref));
      const { branchName } = await Effect.runPromise(h.service.archivePreview(ref));
      if (branchName === null) throw new Error("Expected a worktree on a branch.");
      const { archive } = createWorkspaceSessionService({
        ...h.dependencies,
        hasUnresolvedHandoff: ({ workspaceId, sessionId }) =>
          workspaceId === ref.workspaceId && sessionId === ref.sessionId,
        live: {
          ...h.dependencies.live,
          read: () => Effect.die("Archive accessed the saved source."),
        },
        terminalService: {
          acquireWorkspaceSessionCleanup: () => Effect.die("Archive started terminal cleanup."),
        },
        browserTabs: { closeOwnerTabs: () => Effect.die("Archive started browser cleanup.") },
      });
      const callsBefore = [...h.calls];

      expect(
        (
          await failureOf(
            archive({
              ...ref,
              confirmStop: true,
              removeWorktree,
              worktreeConfirmation: {
                workingDirectory: active.executionTarget.workingDirectory,
                branchName,
              },
            }),
          )
        ).message,
      ).toMatch("Use Check delivery");

      expect(await Effect.runPromise(h.service.get(ref))).toEqual(active);
      expect(h.paths.has(active.executionTarget.workingDirectory)).toBe(true);
      expect(h.calls).toEqual(callsBefore);
    },
  );

  test("archive removes the worktree of a chat with a nested subagent", async () => {
    const h = setup();
    const { session } = await Effect.runPromise(h.service.create(worktreeInput()));
    const parent = { ...database.scope, kind: "workspace_session" as const, sessionId: session.id };
    const started = await Effect.runPromise(h.service.start(parent));
    const store = createSqliteSideChatStore(database.contextProvider);
    const ownershipScope = { catalogRevision: 0, workspaces: [database.scope] };
    const side = { ...parent, sessionId: "side" };
    await Effect.runPromise(
      store.create({
        parent,
        child: side,
        id: side.sessionId,
        ownershipScope,
        session: { ...started.session, id: side.sessionId, externalSessionId: "side" },
      }),
    );
    await Effect.runPromise(
      store.create({
        parent: side,
        child: { ...parent, sessionId: "nested" },
        id: "nested",
        ownershipScope,
        session: {
          ...started.session,
          id: "nested",
          externalSessionId: "nested",
          roleSnapshot: null,
        },
        subagent: {
          title: "Check changes",
          delegation: {
            clientRequestId: "check",
            firstRunId: "review",
            requestFingerprint: "a".repeat(64),
            binding: {
              rolePolicy: { tools: [], readOnly: true },
              native: [{ kind: "claude", policy: {} }],
              mcpTools: [],
            },
          },
        },
      }),
    );
    const preview = await Effect.runPromise(h.service.archivePreview(parent));
    expect(preview.sharedWith).toEqual([]);
    const { workingDirectory } = started.session.executionTarget;
    h.state.observation = "idle";
    const { archive } = createWorkspaceSessionService({
      ...h.dependencies,
      live: {
        ...h.dependencies.live,
        read: (ref) =>
          h.dependencies.live.read(ref).pipe(
            Effect.map((state) => {
              if (state.type === "live" && ref.externalSessionId === "nested")
                state.session.goal = { objective: "Check changes", status: "active" };
              return state;
            }),
          ),
      },
    });
    const request = {
      ...parent,
      removeWorktree: true,
      worktreeConfirmation: { workingDirectory, branchName: preview.branchName! },
    };
    expect((await failureOf(archive({ ...request, confirmStop: false }))).message).toMatch(
      "Confirm Stop",
    );
    await Effect.runPromise(archive({ ...request, confirmStop: true }));
    expect(h.calls.filter((call) => call === "stop")).toHaveLength(1);
    expect(h.paths.has(workingDirectory)).toBe(false);
    expect(await Effect.runPromise(store.listSubagents(database.scope))).toMatchObject([
      { readOnly: true },
    ]);
  });

  test("one archive confirmation stops both running side chats of an idle parent", async () => {
    const h = setup();
    const { session } = await Effect.runPromise(h.service.create(worktreeInput()));
    const parent = { ...database.scope, kind: "workspace_session" as const, sessionId: session.id };
    const started = await Effect.runPromise(h.service.start(parent));
    const side = createSqliteSideChatStore(database.contextProvider);
    const ownershipScope = { catalogRevision: 0, workspaces: [database.scope] };
    for (const id of ["one", "two"])
      await Effect.runPromise(
        side.create({
          parent,
          child: { ...parent, sessionId: id },
          id,
          ownershipScope,
          session: { ...started.session, id, externalSessionId: id },
        }),
      );
    const preview = await Effect.runPromise(h.service.archivePreview(parent));
    expect(preview.sharedWith).toEqual([]);
    const read = h.dependencies.live.read;
    h.state.observation = "running";
    const { archive } = createWorkspaceSessionService({
      ...h.dependencies,
      live: {
        ...h.dependencies.live,
        read: (ref) =>
          ref.externalSessionId === started.session.externalSessionId
            ? Effect.succeed({ type: "missing", ref })
            : read(ref),
      },
    });
    const request = { ...parent, removeWorktree: false, confirmStop: false };
    expect((await failureOf(archive(request))).message).toMatch("Confirm Stop");
    expect(h.calls).not.toContain("stop");
    await Effect.runPromise(archive({ ...request, confirmStop: true }));
    expect(h.calls.filter((call) => call === "stop")).toHaveLength(2);
    expect(h.calls.filter((call) => call === "release")).toHaveLength(2);
    expect(await Effect.runPromise(side.list(parent))).toMatchObject([
      { readOnly: true },
      { readOnly: true },
    ]);
  });

  test("requires confirmation to stop before archive and retains state after Stop or observation failure", async () => {
    const h = setup();
    const { session } = await Effect.runPromise(h.service.create(input()));
    const ref = { workspaceId: "fairnest", sessionId: session.id };
    const started = await Effect.runPromise(h.service.start(ref));
    h.dependencies.terminalService.acquireWorkspaceSessionCleanup = (scope) => {
      h.calls.push(`stop-terminals:${scope.sessionId}`);
      return Effect.succeed({ closedTerminalIds: [] });
    };
    h.state.observation = "running";
    expect(
      (await failureOf(h.service.archive({ ...ref, confirmStop: false, removeWorktree: false })))
        .message,
    ).toMatch("Confirm Stop");
    expect(h.calls).not.toContain(`stop-terminals:${session.id}`);
    h.state.failStop = true;
    expect(
      (await failureOf(h.service.archive({ ...ref, confirmStop: true, removeWorktree: false })))
        .message,
    ).toMatch("stop failed");
    expect(h.calls).not.toContain(`stop-terminals:${session.id}`);
    h.state.observation = "error";
    expect(
      (await failureOf(h.service.archive({ ...ref, confirmStop: true, removeWorktree: false })))
        .message,
    ).toMatch("observation failed");
    expect(h.calls).not.toContain(`stop-terminals:${session.id}`);
    expect((await Effect.runPromise(h.service.get(ref))).archivedAt).toBeNull();
    h.state.observation = "running";
    h.state.failStop = false;
    const archived = await Effect.runPromise(
      h.service.archive({ ...ref, confirmStop: true, removeWorktree: false }),
    );
    expect(h.calls).toContain(`stop-terminals:${session.id}`);
    expect(archived.archivedAt).not.toBeNull();
    expect(archived.updatedAt).toBe(session.updatedAt);
    expect((await failureOf(h.service.rename({ ...ref, manualTitle: "Other" }))).message).toMatch(
      "Restore",
    );
    const restored = await Effect.runPromise(h.service.restore(ref));
    expect(restored).toEqual(started.session);
    expect(h.starts).toHaveLength(1);
  });

  test("releases an idle live session when it archives, without a Stop confirmation", async () => {
    const h = setup();
    const { session } = await Effect.runPromise(h.service.create(input()));
    const ref = { workspaceId: "fairnest", sessionId: session.id };
    await Effect.runPromise(h.service.start(ref));
    h.state.observation = "idle";
    const progress = createBackgroundOperationProgress(
      {
        operationId: crypto.randomUUID(),
        hostInstanceId: "host",
        workspace: { workspaceId: ref.workspaceId },
        target: { kind: "chat", sessionId: session.id },
      },
      () => {},
    );

    const archived = await Effect.runPromise(
      h.service
        .archive({ ...ref, confirmStop: false, removeWorktree: false })
        .pipe(Effect.provideService(CurrentBackgroundOperation, progress)),
    );

    expect(archived.archivedAt).not.toBeNull();
    expect(h.calls).not.toContain("stop");
    expect(h.calls).toContain("release");
    expect(progress.settle().steps[0]).toMatchObject({
      label: "Close agent session",
      state: "completed",
    });
  });

  test("stops chat terminals before worktree removal and leaves the worktree after a stop failure", async () => {
    const h = setup();
    const { session } = await Effect.runPromise(h.service.create(worktreeInput()));
    const ref = { workspaceId: "fairnest", sessionId: session.id };
    h.dependencies.terminalService.acquireWorkspaceSessionCleanup = (scope) => {
      h.calls.push(`stop-terminals:${scope.sessionId}`);
      return Effect.fail(
        new TerminalServiceError({
          code: "close_failed",
          operation: "close_by_workspace_session",
          message: "Failed to terminate terminal-1. Retry after resolving the stop failure.",
        }),
      );
    };
    const archive = () =>
      Effect.runPromise(
        h.service.archive({
          ...ref,
          confirmStop: true,
          removeWorktree: true,
          worktreeConfirmation: {
            workingDirectory: session.executionTarget.workingDirectory,
            branchName: "odt/my-feature",
          },
        }),
      );
    await expect(archive()).rejects.toThrow("terminal-1");
    expect(h.calls).toContain(`stop-terminals:${session.id}`);
    expect(h.calls).not.toContain("remove-worktree");
    expect((await Effect.runPromise(h.service.get(ref))).archivedAt).toBeNull();
    h.dependencies.terminalService.acquireWorkspaceSessionCleanup = (scope) => {
      h.calls.push(`stop-terminals:${scope.sessionId}`);
      return Effect.succeed({ closedTerminalIds: ["terminal-1"] });
    };
    await archive();
    expect(h.calls.indexOf(`stop-terminals:${session.id}`)).toBeLessThan(
      h.calls.indexOf("remove-worktree"),
    );
  });

  test("closes the chat browser tabs when it archives, and keeps the chat after a close failure", async () => {
    const h = setup();
    const { session } = await Effect.runPromise(h.service.create(input()));
    const ref = { workspaceId: "fairnest", sessionId: session.id };
    const owners: unknown[] = [];
    h.dependencies.browserTabs.closeOwnerTabs = (owner) => {
      owners.push(owner);
      return Effect.fail(
        new BrowserServiceError({
          code: "browser_engine_error",
          operation: "browser.tab.close",
          message: "The engine did not close the page.",
        }),
      );
    };
    const archive = () =>
      Effect.runPromise(h.service.archive({ ...ref, confirmStop: true, removeWorktree: false }));

    await expect(archive()).rejects.toThrow(
      "Could not close the browser tabs of this session. The engine did not close the page.",
    );
    expect((await Effect.runPromise(h.service.get(ref))).archivedAt).toBeNull();

    h.dependencies.browserTabs.closeOwnerTabs = (owner) =>
      Effect.sync(() => {
        owners.push(owner);
        return true;
      });
    expect((await archive()).archivedAt).not.toBeNull();
    expect(owners).toEqual([
      { kind: "workspace_session", workspaceId: "fairnest", sessionId: session.id },
      { kind: "workspace_session", workspaceId: "fairnest", sessionId: session.id },
    ]);
  });

  test.each(["not a Git directory", "unregistered worktree"] as const)(
    "archives a session that keeps a folder which is %s",
    async (invalidTarget) => {
      const h = setup();
      const { session } = await Effect.runPromise(h.service.create(worktreeInput()));
      const ref = { workspaceId: "fairnest", sessionId: session.id };
      await Effect.runPromise(h.service.start(ref));
      if (invalidTarget === "not a Git directory") h.state.validGit = false;
      else h.registered.clear();

      const archived = await Effect.runPromise(
        h.service.archive({ ...ref, confirmStop: true, removeWorktree: false }),
      );

      expect(archived.archivedAt).not.toBeNull();
      expect(archived.executionTarget).toEqual(session.executionTarget);
      expect(h.paths.has(session.executionTarget.workingDirectory)).toBe(true);
      expect(h.calls).not.toContain("remove-worktree");
    },
  );

  test.each(["failStart", "failBind"] as const)(
    "retains the saved draft and worktree after %s",
    async (failure) => {
      const h = setup();
      const { session } = await Effect.runPromise(h.service.create(worktreeInput()));
      const ref = { workspaceId: "fairnest", sessionId: session.id };
      h.state[failure] = true;
      await failureOf(h.service.start(ref));
      expect(await Effect.runPromise(h.service.get(ref))).toEqual(session);
      expect(h.paths.has(session.executionTarget.workingDirectory)).toBe(true);
      expect(h.registered.has(session.executionTarget.workingDirectory)).toBe(true);
      expect(h.branches.has("refs/heads/odt/my-feature")).toBe(true);
      expect(h.calls.includes("release")).toBe(failure === "failBind");
      h.state[failure] = false;
      const started = await Effect.runPromise(h.service.start(ref));
      expect(started.session.externalSessionId).not.toBeNull();
    },
  );

  test("concurrent first sends bind one runtime session", async () => {
    const h = setup();
    const { session } = await Effect.runPromise(h.service.create(input()));
    const ref = { workspaceId: "fairnest", sessionId: session.id };
    const results = await Promise.all([
      Effect.runPromise(h.service.start(ref)),
      Effect.runPromise(h.service.start(ref)),
    ]);
    expect(results[0]?.session.externalSessionId).toBe(results[1]?.session.externalSessionId);
    expect(h.starts).toHaveLength(1);
  });

  test.each([
    ["start", "fairnest"],
    ["start", "other-workspace"],
    ["restore", "fairnest"],
    ["restore", "other-workspace"],
  ] as const)(
    "a blocked %s does not block another model save in %s",
    async (operation, workspaceId) => {
      const h = setup();
      const first = await Effect.runPromise(
        h.service.create(operation === "restore" ? worktreeInput() : input()),
      );
      const firstRef = { workspaceId: "fairnest", sessionId: first.session.id };
      if (operation === "restore") {
        await Effect.runPromise(
          h.service.archive({
            ...firstRef,
            confirmStop: true,
            removeWorktree: true,
            worktreeConfirmation: {
              workingDirectory: first.session.executionTarget.workingDirectory,
              branchName: "odt/my-feature",
            },
          }),
        );
      }
      await Effect.runPromise(
        Effect.scoped(
          Effect.gen(function* () {
            const otherDatabase =
              workspaceId === "fairnest"
                ? null
                : yield* Effect.acquireRelease(
                    Effect.tryPromise(() =>
                      createSqliteTaskStoreHarness({
                        workspaceId: "other-workspace",
                        repoPath: "/repos/Other",
                      }),
                    ),
                    (other) => Effect.promise(() => other.cleanup()),
                  );
            const entered = yield* Deferred.make<void>();
            const release = yield* Deferred.make<void>();
            const service = createService(
              withRunnerSteps(h.terminalPty, {
                ...h.dependencies,
                store: createSqliteWorkspaceSessionStore({
                  workspacesProvider: (scopes, operation, use) =>
                    (otherDatabase &&
                    scopes.every((scope) => scope.workspaceId === "other-workspace")
                      ? otherDatabase
                      : database
                    ).workspacesProvider(scopes, operation, use),
                  contextProvider: (scope, operation, use) => {
                    const provider =
                      otherDatabase && scope.workspaceId === "other-workspace"
                        ? otherDatabase.contextProvider
                        : database.contextProvider;
                    return provider(scope, operation, use);
                  },
                }),
                settings: {
                  ...h.dependencies.settings,
                  ...savedRepoSettingsReads((id) => ({
                    ...h.config,
                    workspaceId: id,
                    checkout: {
                      runnerId: TEST_RUNNER_ID,
                      repoPath: id === "fairnest" ? database.repoPath : "/repos/Other",
                    },
                  })),
                },
                runtime: {
                  requireReady: (kind) =>
                    Deferred.succeed(entered, undefined).pipe(
                      Effect.andThen(Deferred.await(release)),
                      Effect.andThen(h.dependencies.runtime.requireReady(kind)),
                    ),
                },
                worktreeFiles: {
                  ...h.dependencies.worktreeFiles,
                  copyConfiguredPaths: (...args) =>
                    Deferred.succeed(entered, undefined).pipe(
                      Effect.andThen(Deferred.await(release)),
                      Effect.andThen(h.dependencies.worktreeFiles.copyConfiguredPaths(...args)),
                    ),
                },
              }),
            );
            const second = yield* service.create({ ...input(), workspaceId });
            const pending = yield* Effect.forkScoped(
              operation === "start"
                ? service.start(firstRef).pipe(Effect.asVoid)
                : service.restore(firstRef).pipe(Effect.asVoid),
            );
            yield* Deferred.await(entered);
            const ref = { workspaceId, sessionId: second.session.id };
            const selectedModel = {
              runtimeKind: "opencode" as const,
              runtimeProfileId: "opencode",
              providerId: "provider",
              modelId: "changed-model",
            };
            const save = yield* Effect.forkScoped(service.setDraftModel({ ...ref, selectedModel }));
            yield* TestClock.adjust(0);
            expect(save.pollUnsafe()).toBeDefined();
            expect((yield* service.get(ref)).selectedModel).toEqual(selectedModel);
            expect(pending.pollUnsafe()).toBeUndefined();
            yield* Deferred.succeed(release, undefined);
            yield* Fiber.join(pending);
          }),
        ).pipe(Effect.provide(TestClock.layer())),
      );
    },
  );

  test.each(["start", "model", "archive", "rename"] as const)(
    "orders a same-session %s after an in-flight start",
    async (operation) => {
      const h = setup();
      await Effect.runPromise(
        Effect.scoped(
          Effect.gen(function* () {
            const entered = yield* Deferred.make<void>();
            const release = yield* Deferred.make<void>();
            const service = createService({
              ...h.dependencies,
              runtime: {
                requireReady: (kind) =>
                  Deferred.succeed(entered, undefined).pipe(
                    Effect.andThen(Deferred.await(release)),
                    Effect.andThen(h.dependencies.runtime.requireReady(kind)),
                  ),
              },
            });
            const { session } = yield* service.create(input());
            const ref = { workspaceId: "fairnest", sessionId: session.id };
            const start = yield* Effect.forkScoped(service.start(ref));
            yield* Deferred.await(entered);
            const followup = Effect.suspend(() => {
              if (operation === "start") return service.start(ref).pipe(Effect.asVoid);
              if (operation === "archive") {
                return service
                  .archive({ ...ref, confirmStop: true, removeWorktree: false })
                  .pipe(Effect.asVoid);
              }
              if (operation === "rename") {
                return service.rename({ ...ref, manualTitle: "Renamed" }).pipe(Effect.asVoid);
              }
              return service
                .setDraftModel({
                  ...ref,
                  selectedModel: {
                    runtimeKind: "opencode",
                    providerId: "new",
                    modelId: "new",
                  },
                })
                .pipe(Effect.asVoid);
            });
            const next = yield* Effect.forkScoped(Effect.exit(followup));
            yield* TestClock.adjust(0);
            expect(next.pollUnsafe()).toBeUndefined();
            yield* Deferred.succeed(release, undefined);
            yield* Fiber.join(start);
            const result = yield* Fiber.join(next);
            expect(Exit.isFailure(result)).toBe(operation === "model");
            if (Exit.isFailure(result))
              expect(Cause.pretty(result.cause)).toContain("active draft");
            const saved = yield* service.get(ref);
            expect(saved.externalSessionId).toBe("native-1");
            expect(saved.selectedModel).toEqual(session.selectedModel);
            expect(saved.archivedAt !== null).toBe(operation === "archive");
            expect(h.starts).toHaveLength(1);
          }),
        ).pipe(Effect.provide(TestClock.layer())),
      );
    },
  );

  test("restore waits for an in-flight archive to save its state", async () => {
    const h = setup();
    await Effect.runPromise(
      Effect.scoped(
        Effect.gen(function* () {
          const entered = yield* Deferred.make<void>();
          const release = yield* Deferred.make<void>();
          const service = createService({
            ...h.dependencies,
            store: {
              ...h.dependencies.store,
              archive: (request) =>
                Deferred.succeed(entered, undefined).pipe(
                  Effect.andThen(Deferred.await(release)),
                  Effect.andThen(h.dependencies.store.archive(request)),
                ),
            },
          });
          const { session } = yield* service.create(input());
          const ref = { workspaceId: "fairnest", sessionId: session.id };
          const archive = yield* Effect.acquireRelease(
            Effect.forkScoped(
              service.archive({ ...ref, confirmStop: false, removeWorktree: false }),
            ),
            () => Deferred.succeed(release, undefined),
          );
          yield* Deferred.await(entered);
          const restore = yield* Effect.forkScoped(service.restore(ref));
          yield* TestClock.adjust(0);
          expect(restore.pollUnsafe()).toBeUndefined();
          yield* Deferred.succeed(release, undefined);
          expect((yield* Fiber.join(archive)).archivedAt).not.toBeNull();
          expect((yield* Fiber.join(restore)).archivedAt).toBeNull();
          expect((yield* service.get(ref)).archivedAt).toBeNull();
        }),
      ).pipe(Effect.provide(TestClock.layer())),
    );
  });

  test("archives a draft without runtime observation and rejects starting an archived draft", async () => {
    const h = setup();
    const { session } = await Effect.runPromise(h.service.create(input()));
    const ref = { workspaceId: "fairnest", sessionId: session.id };
    h.state.observation = "error";
    const archived = await Effect.runPromise(
      h.service.archive({ ...ref, confirmStop: false, removeWorktree: false }),
    );
    expect(archived.externalSessionId).toBeNull();
    expect(h.calls).toEqual(["save"]);
    expect((await failureOf(h.service.start(ref))).message).toMatch("Restore");
  });

  test("saves model edits only while the session is a draft", async () => {
    const h = setup();
    const { session } = await Effect.runPromise(h.service.create(input()));
    const ref = { workspaceId: "fairnest", sessionId: session.id };
    const selectedModel = {
      runtimeKind: "opencode" as const,
      runtimeProfileId: "opencode",
      providerId: "new-provider",
      modelId: "new-model",
    };
    await Effect.runPromise(h.service.setDraftModel({ ...ref, selectedModel }));
    expect(h.starts).toEqual([]);
    await Effect.runPromise(h.service.start(ref));
    expect(h.starts[0]?.model).toEqual(selectedModel);
    expect((await failureOf(h.service.setDraftModel({ ...ref, selectedModel }))).message).toMatch(
      "active draft",
    );
  });

  test("restore rejects an invalid directory without changing archive state", async () => {
    const h = setup();
    const { session } = await Effect.runPromise(h.service.create(input()));
    const ref = { workspaceId: "fairnest", sessionId: session.id };
    const archived = await Effect.runPromise(
      h.service.archive({ ...ref, confirmStop: false, removeWorktree: false }),
    );
    h.state.validGit = false;
    expect((await failureOf(h.service.restore(ref))).message).toMatch(
      "Workspace repository is not a Git work tree",
    );
    expect(await Effect.runPromise(h.service.get(ref))).toEqual(archived);
  });

  test.each(["directory", "branch", "target branch"] as const)(
    "restore refuses a conflicting or missing %s without changing the archive",
    async (conflict) => {
      const h = setup();
      const { session } = await Effect.runPromise(h.service.create(worktreeInput()));
      const ref = { workspaceId: "fairnest", sessionId: session.id };
      const archived = await Effect.runPromise(
        h.service.archive({
          ...ref,
          confirmStop: true,
          removeWorktree: true,
          worktreeConfirmation: {
            workingDirectory: session.executionTarget.workingDirectory,
            branchName: "odt/my-feature",
          },
        }),
      );
      const directory = session.executionTarget.workingDirectory;
      h.calls.length = 0;
      if (conflict === "directory") h.paths.add(directory);
      else if (conflict === "branch") h.branches.add("refs/heads/odt/my-feature");
      else h.dependencies.git.referenceExists = () => Effect.succeed(false);
      expect((await failureOf(h.service.restore(ref))).message).toMatch(
        conflict === "directory"
          ? "not a registered worktree"
          : conflict === "branch"
            ? "Cannot restore because branch odt/my-feature already exists"
            : "Target branch origin/main is unavailable. Fetch it, or choose another target branch for this session.",
      );
      expect(await Effect.runPromise(h.service.get(ref))).toEqual(archived);
      expect(h.calls).toEqual([]);
      expect(h.paths.has(directory)).toBe(conflict === "directory");
      expect(h.branches.has("refs/heads/odt/my-feature")).toBe(conflict === "branch");
    },
  );

  test("protects shared worktrees through sibling archive and restore", async () => {
    const h = setup();
    const { session } = await Effect.runPromise(h.service.create(worktreeInput()));
    const scope = { workspaceId: "fairnest" };
    const sibling = await Effect.runPromise(
      h.dependencies.store.create({
        ...scope,
        session: { ...session, id: crypto.randomUUID(), manualTitle: "Sibling chat" },
      }),
    );
    const ref = { workspaceId: scope.workspaceId, sessionId: session.id };
    expect((await Effect.runPromise(h.service.archivePreview(ref))).sharedWith).toEqual([
      { workspaceId: scope.workspaceId, sessionId: sibling.id, title: "Sibling chat" },
    ]);
    expect(
      (
        await failureOf(
          h.service.archive({
            ...ref,
            confirmStop: true,
            removeWorktree: true,
            worktreeConfirmation: {
              workingDirectory: session.executionTarget.workingDirectory,
              branchName: "odt/my-feature",
            },
          }),
        )
      ).message,
    ).toMatch("Sibling chat");
    expect(h.calls).not.toContain("remove-worktree");
    const archived = await Effect.runPromise(
      h.service.archive({ ...ref, confirmStop: true, removeWorktree: false }),
    );
    expect(archived.executionTarget).toMatchObject({ worktreeState: "present" });
    const siblingRef = { workspaceId: scope.workspaceId, sessionId: sibling.id };
    expect((await Effect.runPromise(h.service.archivePreview(siblingRef))).sharedWith).toEqual([]);
    await Effect.runPromise(
      h.service.archive({
        ...siblingRef,
        confirmStop: true,
        removeWorktree: true,
        worktreeConfirmation: {
          workingDirectory: session.executionTarget.workingDirectory,
          branchName: "odt/my-feature",
        },
      }),
    );
    expect(h.paths.has(session.executionTarget.workingDirectory)).toBe(false);
    const restored = await Effect.runPromise(h.service.restore(ref));
    expect(restored.archivedAt).toBeNull();
    expect(restored.executionTarget).toMatchObject({ worktreeState: "present" });
    expect(h.paths.has(session.executionTarget.workingDirectory)).toBe(true);
    expect(h.state.startPoint).toBe("refs/remotes/origin/main");
    const actionCount = h.actionRuns.length;
    const restoredSibling = await Effect.runPromise(h.service.restore(siblingRef));
    expect(restoredSibling.archivedAt).toBeNull();
    expect(restoredSibling.executionTarget).toEqual(restored.executionTarget);
    expect(await Effect.runPromise(h.service.get(ref))).toEqual(restored);
    expect(await Effect.runPromise(h.service.get(siblingRef))).toEqual(restoredSibling);
    expect(h.actionRuns).toHaveLength(actionCount);
  });

  test("rechecks native history dependencies after the worktree write lock is acquired", async () => {
    const h = setup();
    const { session } = await Effect.runPromise(h.service.create(worktreeInput()));
    const directory = session.executionTarget.workingDirectory;
    const ref = { workspaceId: "fairnest", sessionId: session.id };
    const child = await Effect.runPromise(saveArchivedClaudeChild(h, session, "Dependent child"));
    let nativeDirectory = child.executionTarget.workingDirectory;
    h.dependencies.claudeSessionMetadata = createClaudeSessionMetadataTestDouble(() =>
      Effect.sync(() => nativeDirectory),
    );
    expect((await Effect.runPromise(h.service.archivePreview(ref))).sharedWith).toEqual([]);

    await Effect.runPromise(
      Effect.scoped(
        Effect.gen(function* () {
          const readHeld = yield* Deferred.make<void>();
          const releaseRead = yield* Deferred.make<void>();
          const writeRequested = yield* Deferred.make<void>();
          const reader = yield* Effect.forkScoped(
            h.dependencies.lifecycle.runWorktreeRead(
              directory,
              Deferred.succeed(readHeld, undefined).pipe(
                Effect.andThen(Deferred.await(releaseRead)),
              ),
            ),
          );
          yield* Deferred.await(readHeld);
          const service = createService({
            ...h.dependencies,
            lifecycle: {
              ...h.dependencies.lifecycle,
              acquireWorktreeLifecycle: (paths) =>
                Deferred.succeed(writeRequested, undefined).pipe(
                  Effect.andThen(h.dependencies.lifecycle.acquireWorktreeLifecycle(paths)),
                ),
            },
          });
          const archive = yield* Effect.forkScoped(
            Effect.result(
              service.archive({
                ...ref,
                confirmStop: true,
                removeWorktree: true,
                worktreeConfirmation: { workingDirectory: directory, branchName: "odt/my-feature" },
              }),
            ),
          );
          yield* Deferred.await(writeRequested);
          nativeDirectory = directory;
          yield* Deferred.succeed(releaseRead, undefined);
          yield* Fiber.join(reader);
          const result = yield* Fiber.join(archive);
          expect(result._tag).toBe("Failure");
          if (result._tag === "Failure")
            expect(result.failure.message).toContain("Dependent child");
        }),
      ),
    );
    expect(await Effect.runPromise(h.service.get(ref))).toEqual(session);
    expect(h.paths.has(directory)).toBe(true);
    expect(h.calls).not.toContain("remove-worktree");
    expect(h.calls).not.toContain("delete-branch");
  });

  test("keeps worktree and branch when metadata fails but allows archive without removal", async () => {
    const h = setup();
    const { session } = await Effect.runPromise(h.service.create(worktreeInput()));
    const ref = { workspaceId: "fairnest", sessionId: session.id };
    const directory = session.executionTarget.workingDirectory;
    await Effect.runPromise(saveArchivedClaudeChild(h, session, "Unreadable child"));
    h.dependencies.claudeSessionMetadata = createClaudeSessionMetadataTestDouble(() =>
      Effect.fail(
        new HostOperationError({
          operation: "claude.session.metadata",
          message: "Claude metadata is unavailable. Restore access and retry.",
        }),
      ),
    );

    expect((await failureOf(h.service.archivePreview(ref))).message).toMatch(
      "Restore access and retry",
    );
    expect(
      (
        await failureOf(
          h.service.archive({
            ...ref,
            confirmStop: true,
            removeWorktree: true,
            worktreeConfirmation: { workingDirectory: directory, branchName: "odt/my-feature" },
          }),
        )
      ).message,
    ).toMatch("Restore access and retry");
    expect(await Effect.runPromise(h.service.get(ref))).toEqual(session);
    expect(h.paths.has(directory)).toBe(true);
    expect(h.branches.has("refs/heads/odt/my-feature")).toBe(true);
    expect(h.calls).not.toContain("remove-worktree");
    expect(h.calls).not.toContain("delete-branch");

    const archived = await Effect.runPromise(
      h.service.archive({ ...ref, confirmStop: true, removeWorktree: false }),
    );
    expect(archived.archivedAt).not.toBeNull();
    expect(archived.executionTarget).toEqual(session.executionTarget);
    expect(h.paths.has(directory)).toBe(true);
    expect(h.branches.has("refs/heads/odt/my-feature")).toBe(true);
  });

  test("archive checks durable owners in closed workspaces through canonical aliases", async () => {
    const h = setup();
    const { session } = await Effect.runPromise(h.service.create(worktreeInput()));
    const otherScope = { workspaceId: "closed-owner", repoPath: "/repos/closed-owner" };
    await Effect.runPromise(
      database.contextProvider(h.config, "test.registerClosedOwner", ({ session }) =>
        session.execute(
          (db) =>
            db.insert(workspaces).values({
              ...otherScope,
              workspaceName: "Closed owner",
              branchPrefix: "odt",
              defaultTargetBranch: "main",
              closed: false,
            }),
          "test.registerClosedOwner",
        ),
      ),
    );
    const otherStore = createSqliteWorkspaceSessionStore(database);
    {
      const alias = path.join(database.configDir, "shared-worktree-alias");
      const sibling = await Effect.runPromise(
        otherStore.create({
          ...otherScope,
          session: {
            ...session,
            executionTarget: { ...session.executionTarget, workingDirectory: alias },
            generatedTitle: "Closed workspace chat",
            manualTitle: null,
          },
        }),
      );
      await Effect.runPromise(
        otherStore.create({
          ...otherScope,
          session: {
            ...sibling,
            id: crypto.randomUUID(),
            executionTarget: {
              ...sibling.executionTarget,
              workingDirectory: "/unrelated-worktree",
            },
            manualTitle: "Unrelated chat",
          },
        }),
      );
      const sqlite = new Database(database.databasePath);
      sqlite.run("UPDATE workspaces SET closed = 1 WHERE workspace_id = ?", [
        otherScope.workspaceId,
      ]);
      sqlite.close();
      h.dependencies.checkoutSettings.readConfig = () =>
        Effect.succeed(
          globalConfigSchema.parse({
            version: 4,
            workspaces: {
              [otherScope.workspaceId]: { ...h.config, ...otherScope, closed: true },
            },
          }),
        );
      h.dependencies.worktreeFiles.resolveWorktreeRemovalPath = (directory) =>
        Effect.succeed(directory === alias ? session.executionTarget.workingDirectory : directory);
      const ref = { workspaceId: "fairnest", sessionId: session.id };
      expect((await Effect.runPromise(h.service.archivePreview(ref))).sharedWith).toEqual([
        {
          workspaceId: otherScope.workspaceId,
          sessionId: sibling.id,
          title: "Closed workspace chat",
        },
      ]);
      expect(
        (
          await failureOf(
            h.service.archive({
              ...ref,
              confirmStop: true,
              removeWorktree: true,
              worktreeConfirmation: {
                workingDirectory: session.executionTarget.workingDirectory,
                branchName: "odt/my-feature",
              },
            }),
          )
        ).message,
      ).toMatch("Closed workspace chat");
      expect(h.paths.has(session.executionTarget.workingDirectory)).toBe(true);
      expect(h.calls).not.toContain("remove-worktree");
      const archiveSqlite = new Database(database.databasePath);
      archiveSqlite.run(
        "UPDATE workspace_sessions SET archived_at_ms = 1000 WHERE workspace_id = ? AND id = ?",
        [otherScope.workspaceId, sibling.id],
      );
      archiveSqlite.close();
      expect((await Effect.runPromise(h.service.archivePreview(ref))).sharedWith).toEqual([]);
    }
  });

  test("archives a merged session only when it is idle and its worktree can go", async () => {
    const h = setup();
    const { session } = await Effect.runPromise(h.service.create(worktreeInput()));
    const ref = { workspaceId: "fairnest", sessionId: session.id };
    await Effect.runPromise(h.service.start(ref));
    h.dependencies.git.isBranchIncluded = () => Effect.succeed(true);
    const archive = (action: "archive" | "archive_and_remove_worktree") => {
      h.dependencies.settingsConfig = mergeActionSettingsConfig(action);
      return Effect.runPromise(
        h.service.archiveOnMergedPullRequest({
          ...ref,
          action,
          mergedHeadOid: "a".repeat(40),
        }),
      );
    };

    h.state.observation = "running";
    expect(await archive("archive")).toEqual({ outcome: "waiting", reason: "busy" });
    h.state.observation = "idle";
    h.dependencies.hasQueuedMessages = () => true;
    // An archive deletes the queued messages, so they also keep the session.
    expect(await archive("archive")).toEqual({ outcome: "waiting", reason: "busy" });
    h.dependencies.hasQueuedMessages = () => false;
    h.state.observation = "running";
    // The busy check comes first, so a working session costs no Git call in each pass.
    h.state.changed = true;
    const getStatus = h.dependencies.git.getStatus;
    h.dependencies.git.getStatus = () => Effect.die("A busy session must not read the worktree.");
    expect(await archive("archive_and_remove_worktree")).toEqual({
      outcome: "waiting",
      reason: "busy",
    });
    h.dependencies.git.getStatus = getStatus;
    expect(h.calls).not.toContain("stop");
    h.state.observation = "idle";
    h.state.changed = true;
    expect(await archive("archive_and_remove_worktree")).toEqual({
      outcome: "waiting",
      reason: "uncommitted_changes",
    });
    expect((await Effect.runPromise(h.service.get(ref))).archivedAt).toBeNull();

    h.state.changed = false;
    const archived = await archive("archive_and_remove_worktree");
    expect(archived.outcome).toBe("archived");
    expect(h.calls).toContain("remove-worktree");
    expect(await archive("archive_and_remove_worktree")).toEqual({ outcome: "skipped" });
  });

  test.each([
    { changed: "its own choice", own: "keep", globalAction: "archive_and_remove_worktree" },
    { changed: "the global choice", own: null, globalAction: "keep" },
    { changed: "the removal", own: "archive", globalAction: "archive_and_remove_worktree" },
  ] as const)(
    "an archive after a merge skips a session after the user changes $changed",
    async ({ own, globalAction }) => {
      const h = setup();
      const { session } = await Effect.runPromise(h.service.create(worktreeInput()));
      const ref = { workspaceId: "fairnest", sessionId: session.id };
      h.dependencies.settingsConfig = mergeActionSettingsConfig(globalAction);
      await Effect.runPromise(
        h.service.setPullRequestMergeAction({ ...ref, pullRequestMergeAction: own }),
      );

      const result = await Effect.runPromise(
        h.service.archiveOnMergedPullRequest({
          ...ref,
          action: "archive_and_remove_worktree",
          mergedHeadOid: "a".repeat(40),
        }),
      );

      expect(result).toEqual({ outcome: "skipped" });
      expect((await Effect.runPromise(h.service.get(ref))).archivedAt).toBeNull();
      expect(h.calls).not.toContain("remove-worktree");
    },
  );

  test("restore keeps a session whose pull request merged before the restore", async () => {
    const h = setup();
    const { session } = await Effect.runPromise(h.service.create(worktreeInput()));
    const ref = { workspaceId: "fairnest", sessionId: session.id };
    await Effect.runPromise(h.service.start(ref));
    await Effect.runPromise(
      h.service.setPullRequestMergeAction({ ...ref, pullRequestMergeAction: "archive" }),
    );
    await Effect.runPromise(
      h.dependencies.store.setPullRequest({
        ...ref,
        pullRequest: {
          providerId: "github",
          number: 3,
          url: "https://github.com/openai/openducktor/pull/3",
          state: "merged",
          createdAt: "2026-12-01T00:00:00Z",
          updatedAt: "2026-12-02T00:00:00Z",
        },
      }),
    );
    h.state.observation = "idle";
    await Effect.runPromise(
      h.service.archiveOnMergedPullRequest({
        ...ref,
        action: "archive",
        mergedHeadOid: null,
      }),
    );

    const restored = await Effect.runPromise(h.service.restore(ref));

    expect(restored).toMatchObject({ archivedAt: null, pullRequestMergeAction: "keep" });
  });

  test("restore reads an open link first and keeps the session when it merged while archived", async () => {
    const h = setup();
    const { session } = await Effect.runPromise(h.service.create(worktreeInput()));
    const ref = { workspaceId: "fairnest", sessionId: session.id };
    const linked = {
      providerId: "github" as const,
      number: 4,
      url: "https://github.com/openai/openducktor/pull/4",
      state: "open" as const,
      createdAt: "2026-12-01T00:00:00Z",
      updatedAt: "2026-12-01T00:00:00Z",
    };
    await Effect.runPromise(h.dependencies.store.setPullRequest({ ...ref, pullRequest: linked }));
    await Effect.runPromise(
      h.service.archive({ ...ref, confirmStop: false, removeWorktree: false }),
    );
    let fail = true;
    h.dependencies.gitProviderResolver = {
      resolve: () =>
        Effect.succeed(
          gitProviderTestDouble(
            pullRequestProviderTestDouble({
              refresh: () =>
                fail
                  ? Effect.fail(new HostOperationError({ operation: "test", message: "offline" }))
                  : Effect.succeed({
                      record: { ...linked, state: "merged" },
                      sourceBranch: "odt/my-feature",
                      targetBranch: "main",
                    }),
            }),
          ),
        ),
    };

    expect((await failureOf(h.service.restore(ref))).message).toMatch("Check Git provider access");
    expect((await Effect.runPromise(h.service.get(ref))).archivedAt).not.toBeNull();
    fail = false;
    const restored = await Effect.runPromise(h.service.restore(ref));

    expect(restored).toMatchObject({
      archivedAt: null,
      pullRequest: { number: 4, state: "merged" },
      pullRequestMergeAction: "keep",
    });
  });

  test("changes the merge action only of a worktree session that is not archived", async () => {
    const h = setup();
    const { session: root } = await Effect.runPromise(h.service.create(input()));
    expect(
      (
        await failureOf(
          h.service.setPullRequestMergeAction({
            workspaceId: "fairnest",
            sessionId: root.id,
            pullRequestMergeAction: "archive",
          }),
        )
      ).message,
    ).toMatch("worktree with a branch");
    const { session } = await Effect.runPromise(h.service.create(worktreeInput()));
    const ref = { workspaceId: "fairnest", sessionId: session.id };
    const set = await Effect.runPromise(
      h.service.setPullRequestMergeAction({ ...ref, pullRequestMergeAction: "archive" }),
    );
    expect(set.pullRequestMergeAction).toBe("archive");
    const cleared = await Effect.runPromise(
      h.service.setPullRequestMergeAction({ ...ref, pullRequestMergeAction: null }),
    );
    expect(cleared.pullRequestMergeAction).toBeUndefined();
    await Effect.runPromise(
      h.service.archive({ ...ref, confirmStop: false, removeWorktree: false }),
    );
    expect(
      (
        await failureOf(
          h.service.setPullRequestMergeAction({ ...ref, pullRequestMergeAction: "keep" }),
        )
      ).message,
    ).toMatch("Restore");
  });

  test("removes a dirty worktree only after stopping, and restores the same session from the default branch", async () => {
    const h = setup();
    const { session } = await Effect.runPromise(h.service.create(worktreeInput()));
    const ref = { workspaceId: "fairnest", sessionId: session.id };
    const started = await Effect.runPromise(h.service.start(ref));
    h.state.changed = true;
    h.state.observation = "running";
    expect(await Effect.runPromise(h.service.archivePreview(ref))).toEqual({
      branchName: "odt/my-feature",
      worktreeExists: true,
      hasUncommittedChanges: true,
      sharedWith: [],
      taskOwners: [],
    });
    expect(
      (
        await failureOf(
          h.service.archive({
            ...ref,
            confirmStop: false,
            removeWorktree: true,
            worktreeConfirmation: {
              workingDirectory: session.executionTarget.workingDirectory,
              branchName: "odt/my-feature",
            },
          }),
        )
      ).message,
    ).toMatch("Confirm Stop");
    expect(h.paths.size).toBe(1);
    const progress = createBackgroundOperationProgress(
      {
        operationId: crypto.randomUUID(),
        hostInstanceId: "host",
        workspace: { workspaceId: ref.workspaceId },
        target: { kind: "chat", sessionId: session.id },
      },
      () => {},
    );
    const archived = await Effect.runPromise(
      h.service
        .archive({
          ...ref,
          confirmStop: true,
          removeWorktree: true,
          worktreeConfirmation: {
            workingDirectory: session.executionTarget.workingDirectory,
            branchName: "odt/my-feature",
          },
        })
        .pipe(Effect.provideService(CurrentBackgroundOperation, progress)),
    );
    expect(progress.settle().steps).toMatchObject([
      { label: "Stop agent work", state: "completed" },
      {
        label: "Remove worktree",
        state: "completed",
        resources: [{ value: session.executionTarget.workingDirectory, state: "removed" }],
      },
      { label: "Delete local branch", state: "completed" },
      { label: "Move to archived sessions", state: "completed" },
    ]);
    expect(archived.executionTarget).toMatchObject({
      kind: "local_worktree",
      worktreeState: "removed",
    });
    expect(h.calls.slice(-4)).toEqual(["stop", "release", "remove-worktree", "delete-branch"]);
    expect(h.paths.size).toBe(0);
    expect(h.branches.size).toBe(0);
    const restored = await Effect.runPromise(h.service.restore(ref));
    expect(restored).toEqual(started.session);
    expect(h.state.startPoint).toBe("refs/remotes/origin/main");
    expect(h.paths.has(session.executionTarget.workingDirectory)).toBe(true);
    expect(h.starts).toHaveLength(1);
    const callsBefore = h.calls.length;
    expect(await Effect.runPromise(h.service.restore(ref))).toEqual(restored);
    expect(h.calls).toHaveLength(callsBefore);
  });

  test.each(["failCleanup", "failDelete", "failArchive"] as const)(
    "archive can finish after %s without losing its saved branch",
    async (failure) => {
      const h = setup();
      const { session } = await Effect.runPromise(h.service.create(worktreeInput()));
      const ref = { workspaceId: "fairnest", sessionId: session.id };
      h.state[failure] = true;
      await failureOf(
        h.service.archive({
          ...ref,
          confirmStop: true,
          removeWorktree: true,
          worktreeConfirmation: {
            workingDirectory: session.executionTarget.workingDirectory,
            branchName: "odt/my-feature",
          },
        }),
      );
      expect(await Effect.runPromise(h.service.get(ref))).toEqual(session);
      h.state[failure] = false;
      const archived = await Effect.runPromise(
        h.service.archive({
          ...ref,
          confirmStop: true,
          removeWorktree: true,
          worktreeConfirmation: {
            workingDirectory: session.executionTarget.workingDirectory,
            branchName: "odt/my-feature",
          },
        }),
      );
      expect(archived.archivedAt).not.toBeNull();
      expect(archived.executionTarget).toMatchObject({
        kind: "local_worktree",
        worktreeState: "removed",
      });
      expect(h.paths.size).toBe(0);
      expect(h.branches.size).toBe(0);
    },
  );

  test("keeps the chat archived and uncertain resources intact after Git restore failure", async () => {
    const h = setup();
    const { session } = await Effect.runPromise(h.service.create(worktreeInput()));
    const ref = { workspaceId: "fairnest", sessionId: session.id };
    const archived = await Effect.runPromise(
      h.service.archive({
        ...ref,
        confirmStop: true,
        removeWorktree: true,
        worktreeConfirmation: {
          workingDirectory: session.executionTarget.workingDirectory,
          branchName: "odt/my-feature",
        },
      }),
    );
    h.calls.length = 0;
    h.state.partialCreate = true;
    await failureOf(h.service.restore(ref));
    expect(await Effect.runPromise(h.service.get(ref))).toEqual(archived);
    expect(h.paths.has(session.executionTarget.workingDirectory)).toBe(true);
    expect(h.registered.has(session.executionTarget.workingDirectory)).toBe(true);
    expect(h.branches.has("refs/heads/odt/my-feature")).toBe(true);
    expect(h.calls).not.toContain("remove-worktree");
    expect(h.calls).not.toContain("delete-branch");
  });

  test("restore runs worktree actions for the chat in its restored worktree", async () => {
    const h = setup();
    const { session } = await Effect.runPromise(h.service.create(worktreeInput()));
    const ref = { workspaceId: "fairnest", sessionId: session.id };
    await Effect.runPromise(
      h.service.archive({
        ...ref,
        confirmStop: true,
        removeWorktree: true,
        worktreeConfirmation: {
          workingDirectory: session.executionTarget.workingDirectory,
          branchName: "odt/my-feature",
        },
      }),
    );
    h.actionRuns.length = 0;
    h.calls.length = 0;
    await Effect.runPromise(h.service.restore(ref));
    expect(h.calls).toEqual(["worktree", "copy", "actions"]);
    expect(h.actionRuns).toEqual([{ worktreePath: session.executionTarget.workingDirectory }]);
  });

  test.each(["failActions", "failRestore"] as const)(
    "restore rolls back new Git resources after %s",
    async (failure) => {
      const h = setup();
      const { session } = await Effect.runPromise(h.service.create(worktreeInput()));
      const ref = { workspaceId: "fairnest", sessionId: session.id };
      const archived = await Effect.runPromise(
        h.service.archive({
          ...ref,
          confirmStop: true,
          removeWorktree: true,
          worktreeConfirmation: {
            workingDirectory: session.executionTarget.workingDirectory,
            branchName: "odt/my-feature",
          },
        }),
      );
      h.state[failure] = true;
      h.calls.length = 0;
      await failureOf(h.service.restore(ref));
      expect(await Effect.runPromise(h.service.get(ref))).toEqual(archived);
      expect(h.calls).toEqual(["worktree", "copy", "actions", "remove-worktree", "delete-branch"]);
      expect(h.paths.size).toBe(0);
      expect(h.branches.size).toBe(0);
      h.state[failure] = false;
      expect((await Effect.runPromise(h.service.restore(ref))).archivedAt).toBeNull();
    },
  );

  test("rejects removal of the checkout or a worktree that changed branches", async () => {
    const h = setup();
    const root = await Effect.runPromise(h.service.create(input()));
    expect(
      (
        await failureOf(
          h.service.archive({
            workspaceId: "fairnest",
            sessionId: root.session.id,
            confirmStop: true,
            removeWorktree: true,
          }),
        )
      ).message,
    ).toMatch("repository checkout");
    const { session } = await Effect.runPromise(h.service.create(worktreeInput()));
    const ref = { workspaceId: "fairnest", sessionId: session.id };
    h.state.branch = "different";
    expect(
      (
        await failureOf(
          h.service.archive({
            ...ref,
            confirmStop: true,
            removeWorktree: true,
            worktreeConfirmation: {
              workingDirectory: session.executionTarget.workingDirectory,
              branchName: "odt/my-feature",
            },
          }),
        )
      ).message,
    ).toMatch("branch changed");
    expect(h.calls).not.toContain("remove-worktree");
    const archived = await Effect.runPromise(
      h.service.archive({ ...ref, confirmStop: true, removeWorktree: false }),
    );
    expect(archived.executionTarget).toEqual(session.executionTarget);
    expect(h.paths.size).toBe(1);
  });

  test("reports restore and rollback failures without unarchiving the chat", async () => {
    const h = setup();
    const { session } = await Effect.runPromise(h.service.create(worktreeInput()));
    const ref = { workspaceId: "fairnest", sessionId: session.id };
    const archived = await Effect.runPromise(
      h.service.archive({
        ...ref,
        confirmStop: true,
        removeWorktree: true,
        worktreeConfirmation: {
          workingDirectory: session.executionTarget.workingDirectory,
          branchName: "odt/my-feature",
        },
      }),
    );
    h.state.failActions = true;
    h.state.failCleanup = true;
    expect((await failureOf(h.service.restore(ref))).message).toMatch(
      /"Setup" stopped with exit code 1\.[\s\S]*worktree removal failed/,
    );
    expect(await Effect.runPromise(h.service.get(ref))).toEqual(archived);
  });

  test("wires SessionMcpService through start, setDraftMcpServers, and fork", async () => {
    const currentServers: Array<{
      option: {
        name: string;
        defaultEnabled: boolean;
        lockedReason: string | null;
        settingsAction: null;
      };
      definition: null;
    }> = [
      {
        option: { name: "github", defaultEnabled: true, lockedReason: null, settingsAction: null },
        definition: null,
      },
      {
        option: {
          name: "lockedServer",
          defaultEnabled: true,
          lockedReason: "Denied by policy",
          settingsAction: null,
        },
        definition: null,
      },
    ];
    const agentAssets: Pick<RuntimeAgentAssetPort, "sessionMcpServers"> = {
      sessionMcpServers: () => Effect.succeed({ servers: currentServers, note: null }),
    };
    const sessionMcp = createSessionMcpService({
      homeDirectory: () => database.configDir,
      settings: {
        getLocalRepoConfig: () =>
          Effect.succeed(
            repoConfigFixture({
              workspaceId: "fairnest",
              workspaceName: "Fairnest",
              checkout: { runnerId: TEST_RUNNER_ID, repoPath: database.repoPath },
            }),
          ),
      },
      taskTargets: {
        resolveTaskTarget: unexpectedEffectCall("task targets", "resolveTaskTarget"),
      },
      git: createGitPortTestDouble({ canonicalizePath: (value) => Effect.succeed(value) }),
      runtimeRegistry: { requireReady: () => Effect.succeed({}) },
      adapterRegistry: {
        resolveForScope: () =>
          Effect.succeed({
            // SAFETY: test double only exercises sessionMcpServers via createSessionMcpService.
            agentAssets: agentAssets as RuntimeAgentAssetPort,
          }),
      },
    });
    const h = setup({ sessionMcp });
    const draftStore = createSqliteWorkspaceSessionStore(database);
    const scope = { workspaceId: "fairnest" };
    const baseSession: WorkspaceSession = {
      id: "mixed-overrides",
      runnerId: TEST_RUNNER_ID,
      runtimeKind: "opencode",
      externalSessionId: null,
      executionTarget: { kind: "local_repo_root", workingDirectory: database.repoPath },
      targetBranch: null,
      selectedModel: null,
      roleSnapshot: null,
      generatedTitle: null,
      manualTitle: null,
      mcpServerOverrides: { removedServer: false, github: false },
      createdAt: 100,
      updatedAt: 100,
      archivedAt: null,
    };

    // Start reconciles stale saved overrides while keeping fail-mode runtime plan for valid ones.
    await Effect.runPromise(draftStore.create({ ...scope, session: baseSession }));
    const started = await Effect.runPromise(
      h.service.start({ workspaceId: "fairnest", sessionId: baseSession.id }),
    );
    expect(started.session.mcpServerOverrides).toEqual({ github: false });
    expect(h.starts[0]?.mcpPlan).toEqual({
      overrides: [{ name: "github", enabled: false, definition: null }],
      onRuntimeFailure: "fail",
    });
    expect(h.starts[0]?.preLaunchMcpNotices).toEqual([
      expect.objectContaining({ serverName: "removedServer" }),
    ]);

    // setDraftMcpServers passes inherited overrides so an unchanged locked entry doesn't block edits.
    const withLocked: WorkspaceSession = {
      ...baseSession,
      id: "with-locked-saved",
      mcpServerOverrides: { lockedServer: false },
    };
    await Effect.runPromise(draftStore.create({ ...scope, session: withLocked }));
    const edited = await Effect.runPromise(
      h.service.setDraftMcpServers({
        workspaceId: "fairnest",
        sessionId: withLocked.id,
        mcpServerOverrides: { lockedServer: false, github: false },
      }),
    );
    expect(edited.mcpServerOverrides).toEqual({ lockedServer: false, github: false });

    // Fork passes inherited overrides and forwards pre-launch notices.
    currentServers.length = 0;
    const forkSource: WorkspaceSession = {
      ...baseSession,
      id: "fork-source",
      externalSessionId: "native-source",
      selectedModel: { runtimeKind: "opencode", providerId: "openai", modelId: "gpt-5" },
      mcpServerOverrides: { removedServer: false },
    };
    await Effect.runPromise(
      draftStore.create({
        ...scope,
        ownershipScope: workspaceSessionOwnership(
          repoConfigFixture({
            workspaceId: "fairnest",
            workspaceName: "Fairnest",
            checkout: { runnerId: TEST_RUNNER_ID, repoPath: database.repoPath },
          }),
        ),
        session: forkSource,
      }),
    );
    const forked = await Effect.runPromise(
      h.service.fork({
        workspaceId: "fairnest",
        sessionId: forkSource.id,
        destination: { kind: "same_folder" },
        forkPoint: { messageId: "msg-1" },
        mcpServerOverrides: { removedServer: false },
      }),
    );
    expect(forked.record.mcpServerOverrides).toBeUndefined();
    expect(h.forks[0]?.preLaunchMcpNotices).toEqual([
      expect.objectContaining({ serverName: "removedServer" }),
    ]);
  });
});
