import { describe, expect, mock, test } from "bun:test";
import { createMachinePathsTestDouble } from "../../test-support/worktree-bases";
import { createTestRunnerPorts } from "../../test-support/test-runner-ports";
import {
  createRunnerStoreTestPorts,
  createWorkspaceCheckoutsTestDouble,
} from "../../test-support/runner-store-test-doubles";
import { createDefaultGlobalConfig } from "../../config/global-config";
import { access, mkdir, mkdtemp, realpath, rename, rm, symlink } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  agentSessionRecordSchema,
  type RepoConfig,
  type TaskCard,
  type TaskAgentSessions,
  type WorkspaceCatalog,
  type WorkspaceRemovalRecord,
} from "@openducktor/contracts";
import { emptyArtifactSummary } from "@openducktor/workflows/test-support";
import { Effect } from "effect";
import {
  HostOperationError,
  HostValidationError,
  toHostOperationError,
  toHostPathStatError,
} from "../../effect/host-errors";
import { TaskAssetError } from "../../effect/task-asset-error";
import type { MachineGitPort } from "../../ports/git-port";
import type { FilesystemPort } from "../../ports/filesystem-port";
import type { TaskStorePort, TaskOwnershipReader } from "../../ports/task-repository-ports";
import {
  createTaskSessionLifecycleCoordinator,
  createWorktreeGates,
} from "../tasks/worktrees/task-session-lifecycle-coordinator";
import {
  createFilesystemPortTestDouble,
  createGitPortTestDouble,
  createSettingsConfigTestDouble,
  createWorkspaceSettingsServiceTestDouble,
  createWorktreeFilePortTestDouble,
} from "../../test-support/service-test-doubles";
import {
  createWorkspaceActivityInspector,
  type WorkspaceActivityBlocker,
  type WorkspaceActivityPort,
} from "./workspace-activity-inspector";
import type { WorkspaceAdmissionService } from "./workspace-admission-service";
import {
  createWorkspaceLifecycleService,
  type WorkspaceStoragePort,
} from "./workspace-lifecycle-service";
import { taskCardFixture } from "../../test-support/task-card-fixture";
import { repoConfigFixture } from "../../test-support/repo-config-fixture";
import { TEST_RUNNER_ID } from "../../test-support/runner-id";
import { workspaceRecordFixture } from "../../test-support/workspace-record-fixture";
import type { WorkspaceCheckoutRecord } from "../../ports/workspace-checkouts-port";
import { serviceOnTestRunner } from "../../test-support/test-runner";

type TaskStoreDouble = Pick<TaskStorePort, "listTaskIds" | "listAgentSessionsForTasks">;

const filesystemSettings: Pick<FilesystemPort, "canonicalize" | "exists"> = {
  canonicalize: (inputPath) =>
    Effect.tryPromise({
      try: () => realpath(inputPath),
      catch: (cause) => toHostOperationError(cause, "test.canonicalize"),
    }),
  exists: (inputPath) =>
    Effect.tryPromise({
      try: () => access(inputPath),
      catch: (cause) => toHostPathStatError(cause, "test.exists", inputPath),
    }).pipe(
      Effect.as(true),
      Effect.catchTag("HostPathNotFoundError", () => Effect.succeed(false)),
    ),
};

const repoConfig = ({
  repoPath = "/repos/ws",
  ...overrides
}: Partial<RepoConfig> & { repoPath?: string } = {}): RepoConfig =>
  repoConfigFixture({
    workspaceId: "ws",
    workspaceName: "Workspace",
    checkouts: [{ runnerId: TEST_RUNNER_ID, checkout: { repoPath } }],
    agentStudioState: { openTaskIds: [] },
    ...overrides,
  });

/** An open workspace record of another workspace, with its checkout folders. */
const peerWorkspace = (
  repoPath: string,
  configuredWorktreeBasePath: string | null,
  effectiveWorktreeBasePath: string,
) =>
  workspaceRecordFixture({
    workspaceId: "other",
    workspaceName: "Other",
    isActive: false,
    checkouts: [
      {
        runnerId: TEST_RUNNER_ID,
        checkout: {
          repoPath,
          hasConfig: true,
          configuredWorktreeBasePath,
          defaultWorktreeBasePath: "/managed/other",
          effectiveWorktreeBasePath,
        },
      },
    ],
  });

/** The checkout of `peerWorkspace` with the worktree base of workspace `ws`, on the runner. */
const peerCheckout: WorkspaceCheckoutRecord = {
  workspaceId: "other",
  repoPath: "/repos/other",
  worktreeBasePath: "/managed/ws",
};

const catalog = (overrides: Partial<WorkspaceCatalog> = {}): WorkspaceCatalog => ({
  catalogRevision: 0,
  openWorkspaces: [],
  closedWorkspaces: [],
  incompleteRemovals: [],
  ...overrides,
});

const removalRecord = (
  overrides: Partial<WorkspaceRemovalRecord> = {},
): WorkspaceRemovalRecord => ({
  removeTaskWorktrees: true,
  phase: "worktrees",
  ...overrides,
});

const taskCard = (id: string): TaskCard =>
  taskCardFixture({
    artifactSummary: emptyArtifactSummary(),
    id,
    title: id,
    status: "open",
    issueType: "task",
    updatedAt: "2026-01-01T00:00:00.000Z",
    createdAt: "2026-01-01T00:00:00.000Z",
  });

const session = (workingDirectory: string): TaskAgentSessions => ({
  taskId: "task-1",
  agentSessions: [
    agentSessionRecordSchema.parse({
      runnerId: TEST_RUNNER_ID,
      externalSessionId: "session-1",
      role: "build",
      startedAt: "2026-01-01T00:00:00.000Z",
      runtimeKind: "opencode",
      workingDirectory,
      selectedModel: null,
    }),
  ],
});

const createTaskStoreDouble = (
  tasks: TaskCard[] = [],
  sessions: TaskAgentSessions[] = [],
): TaskStoreDouble => ({
  listTaskIds: () => Effect.succeed(tasks.map((task) => task.id)),
  listAgentSessionsForTasks: () => Effect.succeed(sessions),
});

const noActivity: WorkspaceActivityPort = {
  inspect: () => Effect.succeed([]),
  releaseSessions: () => Effect.void,
};

const activityWith = (blockers: WorkspaceActivityBlocker[]): WorkspaceActivityPort => ({
  inspect: () => Effect.succeed(blockers),
  releaseSessions: () => Effect.void,
});

const createAdmissionDouble = (): Pick<
  WorkspaceAdmissionService,
  | "blockWorkspace"
  | "forgetWorkspace"
  | "releaseReservation"
  | "reserveWorkspace"
  | "unblockWorkspace"
  | "withAdministrativeAccess"
> => ({
  blockWorkspace: () => {},
  forgetWorkspace: () => {},
  releaseReservation: () => {},
  reserveWorkspace: () => Effect.void,
  unblockWorkspace: () => {},
  withAdministrativeAccess: (_workspaceId, effect) => effect,
});

const createService = ({
  bound = true,
  activity = noActivity,
  admission = createAdmissionDouble(),
  hasUnresolvedHandoff = () => false,
  readRepoConfig = () => Effect.succeed(repoConfig()),
  getWorkspaceCatalog = () => Effect.succeed(catalog()),
  closeWorkspace = () => Effect.succeed(catalog()),
  reopenWorkspace = () => Effect.succeed(catalog()),
  onWorkspaceReopened = () => {},
  beginWorkspaceRemoval = (input: { workspaceId: string; removeTaskWorktrees: boolean }) =>
    Effect.succeed(
      removalRecord({
        removeTaskWorktrees: input.removeTaskWorktrees,
        phase: input.removeTaskWorktrees ? "worktrees" : "attachments",
      }),
    ),
  recordWorkspaceRemovalProgress = () => Effect.void,
  readPendingRemovalWorktree = () => Effect.succeed(null),
  removeWorkspaceRegistration = () => Effect.succeed(catalog()),
  removeWorkspaceTaskAssets = () => Effect.void,
  removeWorkspaceCredentials = () => Effect.void,
  releaseWorkspaceAccounts = () => Effect.void,
  taskSessionLifecycleCoordinator = createTaskSessionLifecycleCoordinator(createWorktreeGates()),
  taskStore = createTaskStoreDouble(),
  taskOwnership = {
    listTaskDirectoriesForWorktreeOwnership: ({ workspaces }) =>
      Effect.forEach(workspaces, (scope) =>
        Effect.gen(function* () {
          const taskIds = yield* taskStore.listTaskIds(scope);
          const sessions = yield* taskStore.listAgentSessionsForTasks({ ...scope, taskIds });
          return taskIds.map((taskId) => ({
            workspaceId: scope.workspaceId,
            taskId,
            title: taskId,
            sessionDirectories:
              sessions
                .find((entry) => entry.taskId === taskId)
                ?.agentSessions.map((session) => session.workingDirectory) ?? [],
            branchClaims: [],
          }));
        }),
      ).pipe(Effect.map((groups) => groups.flat())),
  },
  listWorktrees = () => Effect.succeed([]),
  isRegisteredWorktree = () => Effect.succeed(true),
  removeWorktree = () => Effect.void,
  canonicalizePath = (path: string) => Effect.succeed(path),
  pathExists = () => Effect.succeed(true),
  resolvedPathKind = "descendant" as const,
  peerCheckouts = [],
}: {
  bound?: boolean;
  activity?: WorkspaceActivityPort;
  admission?: ReturnType<typeof createAdmissionDouble>;
  hasUnresolvedHandoff?: (workspaceId: string) => boolean;
  readRepoConfig?: (workspaceId: string) => Effect.Effect<RepoConfig | null>;
  getWorkspaceCatalog?: () => Effect.Effect<WorkspaceCatalog, never>;
  closeWorkspace?: () => Effect.Effect<WorkspaceCatalog, never>;
  reopenWorkspace?: () => Effect.Effect<WorkspaceCatalog, never>;
  onWorkspaceReopened?: (workspaceId: string) => void;
  beginWorkspaceRemoval?: (input: {
    workspaceId: string;
    removeTaskWorktrees: boolean;
  }) => Effect.Effect<WorkspaceRemovalRecord, never>;
  recordWorkspaceRemovalProgress?: (input: {
    workspaceId: string;
    phase: "worktrees" | "attachments" | "task_store";
    pendingWorktreePath: string | null;
  }) => Effect.Effect<void, never>;
  readPendingRemovalWorktree?: () => Effect.Effect<string | null, never>;
  removeWorkspaceRegistration?: () => Effect.Effect<WorkspaceCatalog, never>;
  removeWorkspaceTaskAssets?: WorkspaceStoragePort["removeWorkspaceTaskAssets"];
  removeWorkspaceCredentials?: WorkspaceStoragePort["removeWorkspaceCredentials"];
  releaseWorkspaceAccounts?: WorkspaceStoragePort["releaseWorkspaceAccounts"];
  taskSessionLifecycleCoordinator?: ReturnType<typeof createTaskSessionLifecycleCoordinator>;
  taskStore?: TaskStoreDouble;
  taskOwnership?: Pick<TaskOwnershipReader, "listTaskDirectoriesForWorktreeOwnership">;
  listWorktrees?: MachineGitPort["listWorktrees"];
  isRegisteredWorktree?: () => Effect.Effect<boolean, never>;
  removeWorktree?: MachineGitPort["removeWorktree"];
  canonicalizePath?: MachineGitPort["canonicalizePath"];
  pathExists?: FilesystemPort["exists"];
  resolvedPathKind?: "descendant" | "outside";
  /** The checkouts of other workspaces that the runner keeps. */
  peerCheckouts?: WorkspaceCheckoutRecord[];
} = {}) => {
  const storage: WorkspaceStoragePort = {
    removeWorkspaceTaskAssets,
    removeWorkspaceCredentials,
    removeWorkspaceBrowserData: () => Effect.void,
    removeWorkspaceSessionHtmlPreviews: () => Effect.void,
    removeWorkspaceQueueAttachments: () => Effect.void,
    releaseWorkspaceAccounts,
  };
  const gitPort = createGitPortTestDouble({
    canonicalizePath,
    isRegisteredWorktree,
    listWorktrees,
    removeWorktree,
  });
  // The runner keeps the checkout of the saved workspace and the checkouts of its peers.
  const readRunnerCheckout = (workspaceId: string) =>
    readRepoConfig(workspaceId).pipe(
      Effect.map(
        (repo): WorkspaceCheckoutRecord | null =>
          peerCheckouts.find((peer) => peer.workspaceId === workspaceId) ??
          (repo?.checkouts[0]?.checkout
            ? {
                workspaceId,
                repoPath: repo.checkouts[0].checkout.repoPath,
                worktreeBasePath: repo.checkouts[0].checkout.worktreeBasePath ?? null,
              }
            : null),
      ),
    );
  const settingsConfig = createSettingsConfigTestDouble({
    readConfig: () => Effect.succeed(createDefaultGlobalConfig()),
    readRepoConfig,
  });
  const paths = createMachinePathsTestDouble({
    defaultWorktreeBasePath: (workspaceId) => `/managed/${workspaceId}`,
    join: (...parts) => parts.join("/").replaceAll(/\/+/g, "/"),
    resolveConfiguredPath: (path) => path,
  });
  return createWorkspaceLifecycleService({
    owners: () => Effect.succeed(bound ? [{ runnerId: TEST_RUNNER_ID, run: (work) => work }] : []),
    onRemoved: () => Effect.void,
    onWorkspaceReopened,
    activity,
    admission,
    hasUnresolvedHandoff,
    gitPort,
    filesystem: { canonicalize: canonicalizePath, exists: pathExists, join: paths.join },
    settingsConfig,
    storage,
    taskSessionLifecycleCoordinator,
    taskStore,
    // The task store doubles create no branch claims.
    branchClaims: { list: () => Effect.succeed([]) },
    checkouts: { read: readRunnerCheckout, forget: () => Effect.void },
    taskOwnership,
    workspaceSettingsService: createWorkspaceSettingsServiceTestDouble({
      getWorkspaceCatalog,
      closeWorkspace,
      reopenWorkspace,
      beginWorkspaceRemoval,
      recordWorkspaceRemovalProgress,
      readPendingRemovalWorktree,
      removeWorkspaceRegistration,
    }),
    // The runner removes each worktree with the machine doubles of the test.
    worktreeRemoval: createTestRunnerPorts({
      git: gitPort,
      store: createRunnerStoreTestPorts({
        checkouts: createWorkspaceCheckoutsTestDouble([], { read: readRunnerCheckout }),
      }),
      filesystem: createFilesystemPortTestDouble({
        canonicalize: canonicalizePath,
        exists: pathExists,
        join: paths.join,
      }),
      paths,
      worktreeFiles: createWorktreeFilePortTestDouble({
        pathIsWithinRoot: () => Effect.succeed(false),
        removePathIfPresent: () => Effect.void,
        resolvePathWithinRoot: (_root, candidate) =>
          Effect.succeed({
            canonicalPath: candidate,
            cleanupPath: candidate,
            isSymlink: false,
            kind: resolvedPathKind,
          }),
        resolveWorktreePath: (_repoPath, worktreePath) => worktreePath,
      }),
    }).taskCleanup,
  });
};

describe("workspace lifecycle service", () => {
  test.each(["close", "remove"] as const)(
    "%s succeeds after the workspace directory is deleted",
    async (operation) => {
      const directory = await mkdtemp(join(tmpdir(), "odt-workspace-lifecycle-"));
      const repoPath = await realpath(directory);
      await rm(directory, { recursive: true });
      const expected = catalog();
      const closeWorkspace = mock(() => Effect.succeed(expected));
      const removeWorkspaceRegistration = mock(() => Effect.succeed(expected));
      const removeWorkspaceTaskAssets = mock(() => Effect.void);
      const service = createService({
        // A checkout whose folder is gone: its shared file is unreadable. The operation reads only
        // the saved settings, so the test double fails any shared settings read.
        readRepoConfig: () => Effect.succeed(repoConfig({ repoPath })),
        pathExists: filesystemSettings.exists,
        canonicalizePath: filesystemSettings.canonicalize,
        closeWorkspace,
        removeWorkspaceRegistration,
        removeWorkspaceTaskAssets,
      });
      const input = { workspaceId: "ws" };

      if (operation === "close") {
        expect(await Effect.runPromise(service.closeWorkspace(input))).toEqual(expected);
        expect(closeWorkspace).toHaveBeenCalledWith("ws");
      } else {
        expect(
          await Effect.runPromise(
            service.removeWorkspace({ ...input, removeTaskWorktrees: false }),
          ),
        ).toEqual({ catalog: expected, result: { removedWorktrees: [] } });
        expect(removeWorkspaceTaskAssets).toHaveBeenCalledWith("ws");
        expect(removeWorkspaceRegistration).toHaveBeenCalledWith("ws");
      }
    },
  );

  test.each([
    ["close", "existing repository"],
    ["remove", "existing repository"],
    ["close", "deleted repository"],
    ["remove", "deleted repository"],
  ] as const)("%s preserves activity guards for the %s path", async (operation, targetState) => {
    const directory = await mkdtemp(join(tmpdir(), "odt-workspace-alias-"));
    try {
      const canonicalRepoPath = await realpath(directory);
      if (targetState === "deleted repository") await rm(directory, { recursive: true });
      const configuredRepoPath = canonicalRepoPath;
      const config = repoConfig({ repoPath: configuredRepoPath });
      let terminalActivity: "active" | "unknown" | "idle" = "active";
      const releaseSessions = mock(() => Effect.void);
      const activity = serviceOnTestRunner(
        createWorkspaceActivityInspector({
          agentSessionLiveStateService: {
            list: () => Effect.succeed([]),
            releaseSession: () => Effect.void,
          },
          terminalService: {
            inspectWorkspaceActivity: (workspaceId) =>
              Effect.succeed({
                activeTerminalIds:
                  workspaceId === "ws" && terminalActivity === "active" ? ["terminal-1"] : [],
                unknownTerminalIds:
                  workspaceId === "ws" && terminalActivity === "unknown" ? ["terminal-1"] : [],
              }),
          },
        }),
      );
      const closeWorkspace = mock(() => Effect.succeed(catalog()));
      const removeWorkspaceRegistration = mock(() => Effect.succeed(catalog()));
      const service = createService({
        activity: { ...activity, releaseSessions },
        readRepoConfig: () => Effect.succeed(config),
        canonicalizePath: filesystemSettings.canonicalize,
        pathExists: filesystemSettings.exists,
        closeWorkspace,
        removeWorkspaceRegistration,
      });
      const input = { workspaceId: "ws" };
      const lifecycle =
        operation === "close"
          ? service.closeWorkspace(input).pipe(Effect.asVoid)
          : service.removeWorkspace({ ...input, removeTaskWorktrees: false }).pipe(Effect.asVoid);

      await expect(Effect.runPromise(lifecycle)).rejects.toThrow(
        "terminal terminal-1 is running a command",
      );
      terminalActivity = "unknown";
      await expect(Effect.runPromise(lifecycle)).rejects.toThrow(
        "terminal terminal-1 activity cannot be verified",
      );
      expect(closeWorkspace).not.toHaveBeenCalled();
      expect(removeWorkspaceRegistration).not.toHaveBeenCalled();
      expect(releaseSessions).not.toHaveBeenCalled();

      terminalActivity = "idle";
      await Effect.runPromise(lifecycle);
      if (operation === "close") {
        expect(closeWorkspace).toHaveBeenCalledWith("ws");
      } else {
        expect(releaseSessions).toHaveBeenCalledWith("ws");
        expect(removeWorkspaceRegistration).toHaveBeenCalledWith("ws");
      }
    } finally {
      await rm(directory, { recursive: true, force: true });
    }
  });

  test.each(["close", "remove"] as const)(
    "%s rejects a repository path replaced by a symlink before inspecting or changing workspace data",
    async (operation) => {
      const directory = await mkdtemp(join(tmpdir(), "odt-workspace-replaced-"));
      try {
        const repository = join(directory, "repository");
        const otherRepository = join(directory, "other-repository");
        await mkdir(repository);
        await mkdir(otherRepository);
        const repoPath = await realpath(repository);
        await rename(repository, join(directory, "moved-repository"));
        await symlink(otherRepository, repository, "junction");

        const inspect = mock(() => Effect.succeed([]));
        const releaseSessions = mock(() => Effect.void);
        const closeWorkspace = mock(() => Effect.succeed(catalog()));
        const beginWorkspaceRemoval = mock(() => Effect.succeed(removalRecord()));
        const removeWorkspaceTaskAssets = mock(() => Effect.void);
        const service = createService({
          activity: { inspect, releaseSessions },
          readRepoConfig: () => Effect.succeed(repoConfig({ repoPath })),
          canonicalizePath: filesystemSettings.canonicalize,
          closeWorkspace,
          beginWorkspaceRemoval,
          removeWorkspaceTaskAssets,
        });
        const input = { workspaceId: "ws" };
        await expect(
          Effect.runPromise(
            operation === "close"
              ? service.closeWorkspace(input).pipe(Effect.asVoid)
              : service
                  .removeWorkspace({ ...input, removeTaskWorktrees: false })
                  .pipe(Effect.asVoid),
          ),
        ).rejects.toThrow("Workspace repository path resolved to a different location");
        expect(inspect).not.toHaveBeenCalled();
        expect(releaseSessions).not.toHaveBeenCalled();
        expect(closeWorkspace).not.toHaveBeenCalled();
        expect(beginWorkspaceRemoval).not.toHaveBeenCalled();
        expect(removeWorkspaceTaskAssets).not.toHaveBeenCalled();
      } finally {
        await rm(directory, { recursive: true, force: true });
      }
    },
  );

  test.each([
    ["close", "EACCES"],
    ["remove", "EACCES"],
  ] as const)(
    "%s propagates %s path errors before changing workspace data",
    async (operation, code) => {
      const failure = new HostOperationError({
        operation: "filesystemSettings.canonicalize",
        message: "Cannot resolve the workspace path. Restore path access and retry.",
        cause: Object.assign(new Error("Path resolution failed"), { code }),
      });
      const closeWorkspace = mock(() => Effect.succeed(catalog()));
      const beginWorkspaceRemoval = mock(() => Effect.succeed(removalRecord()));
      const removeWorkspaceTaskAssets = mock(() => Effect.void);
      const service = createService({
        canonicalizePath: () => Effect.fail(failure),
        closeWorkspace,
        beginWorkspaceRemoval,
        removeWorkspaceTaskAssets,
      });
      const input = { workspaceId: "ws" };
      const result = await Effect.runPromise(
        Effect.result(
          operation === "close"
            ? service.closeWorkspace(input).pipe(Effect.asVoid)
            : service.removeWorkspace({ ...input, removeTaskWorktrees: false }).pipe(Effect.asVoid),
        ),
      );

      expect(result._tag).toBe("Failure");
      if (result._tag === "Failure") {
        expect(result.failure).toBe(failure);
      }
      expect(closeWorkspace).not.toHaveBeenCalled();
      expect(beginWorkspaceRemoval).not.toHaveBeenCalled();
      expect(removeWorkspaceTaskAssets).not.toHaveBeenCalled();
    },
  );

  test("closeWorkspace rejects while work is running and does not persist", async () => {
    const closeWorkspace = mock(() => Effect.succeed(catalog()));
    const blockWorkspace = mock(() => {});
    const service = createService({
      activity: activityWith([
        { kind: "agent-session", label: "agent session session-1 is running" },
      ]),
      admission: { ...createAdmissionDouble(), blockWorkspace },
      closeWorkspace,
    });

    await expect(Effect.runPromise(service.closeWorkspace({ workspaceId: "ws" }))).rejects.toThrow(
      "Stop the running work before closing or removing this workspace: agent session session-1 is running.",
    );
    expect(closeWorkspace).not.toHaveBeenCalled();
    expect(blockWorkspace).not.toHaveBeenCalled();
  });

  test("closeWorkspace delegates and blocks further task work", async () => {
    const expected = catalog();
    const closeWorkspace = mock(() => Effect.succeed(expected));
    const blockWorkspace = mock(() => {});
    const service = createService({
      admission: { ...createAdmissionDouble(), blockWorkspace },
      closeWorkspace,
    });

    const result = await Effect.runPromise(service.closeWorkspace({ workspaceId: "ws" }));

    expect(result).toEqual(expected);
    expect(closeWorkspace).toHaveBeenCalledWith("ws");
    expect(blockWorkspace).toHaveBeenCalledWith({
      reason: "closed",
      workspaceId: "ws",
    });
  });

  test.each([
    ["close", "existing repository"],
    ["remove", "existing repository"],
    ["close", "deleted repository"],
    ["remove", "deleted repository"],
  ] as const)(
    "%s rejects canonical task lifecycle work for the %s path",
    async (operation, targetState) => {
      const directory = await mkdtemp(join(tmpdir(), "odt-workspace-alias-"));
      try {
        const canonicalRepoPath = await realpath(directory);
        if (targetState === "deleted repository") await rm(directory, { recursive: true });
        const configuredRepoPath = canonicalRepoPath;
        const taskSessionLifecycleCoordinator =
          createTaskSessionLifecycleCoordinator(createWorktreeGates());
        const closeWorkspace = mock(() => Effect.succeed(catalog()));
        const beginWorkspaceRemoval = mock(() => Effect.succeed(removalRecord()));
        const service = createService({
          readRepoConfig: () => Effect.succeed(repoConfig({ repoPath: configuredRepoPath })),
          canonicalizePath: filesystemSettings.canonicalize,
          pathExists: filesystemSettings.exists,
          closeWorkspace,
          beginWorkspaceRemoval,
          taskSessionLifecycleCoordinator,
        });

        await Effect.runPromise(
          Effect.scoped(
            Effect.gen(function* () {
              yield* taskSessionLifecycleCoordinator.acquireLifecycle(
                "ws",
                ["task-1"],
                "direct merge",
              );
              const input = { workspaceId: "ws" };
              const result = yield* Effect.result(
                operation === "close"
                  ? service.closeWorkspace(input).pipe(Effect.asVoid)
                  : service
                      .removeWorkspace({ ...input, removeTaskWorktrees: false })
                      .pipe(Effect.asVoid),
              );
              expect(result._tag).toBe("Failure");
              if (result._tag === "Failure") {
                expect(result.failure.message).toContain("task lifecycle operation is in progress");
              }
            }),
          ),
        );

        expect(closeWorkspace).not.toHaveBeenCalled();
        expect(beginWorkspaceRemoval).not.toHaveBeenCalled();
      } finally {
        await rm(directory, { recursive: true, force: true });
      }
    },
  );

  test("closeWorkspace returns the catalog for an already closed workspace without inspection", async () => {
    const inspect = mock(() => Effect.succeed([]));
    const expected = catalog();
    const service = createService({
      activity: { inspect, releaseSessions: () => Effect.void },
      readRepoConfig: () => Effect.succeed(repoConfig({ closed: true })),
      getWorkspaceCatalog: () => Effect.succeed(expected),
    });

    const result = await Effect.runPromise(service.closeWorkspace({ workspaceId: "ws" }));

    expect(result).toEqual(expected);
    expect(inspect).not.toHaveBeenCalled();
  });

  test("reopenWorkspace returns the catalog for an already open workspace", async () => {
    const expected = catalog();
    const reopenWorkspace = mock(() => Effect.succeed(catalog()));
    const reserveWorkspace = mock(() => Effect.void);
    const onWorkspaceReopened = mock(() => {});
    const service = createService({
      admission: { ...createAdmissionDouble(), reserveWorkspace },
      getWorkspaceCatalog: () => Effect.succeed(expected),
      reopenWorkspace,
      onWorkspaceReopened,
    });

    const result = await Effect.runPromise(service.reopenWorkspace({ workspaceId: "ws" }));

    expect(result).toEqual(expected);
    expect(reserveWorkspace).not.toHaveBeenCalled();
    expect(reopenWorkspace).not.toHaveBeenCalled();
    expect(onWorkspaceReopened).not.toHaveBeenCalled();
  });

  test.each([
    { checkout: "absent", bound: false, phase: "attachments", expectedAssets: ["ws"] },
    { checkout: "already removed", bound: true, phase: "task_store", expectedAssets: [] },
  ] as const)(
    "finishes server cleanup when the checkout is $checkout",
    async ({ bound, phase, expectedAssets }) => {
      const progress = removalRecord({ phase, removeTaskWorktrees: false });
      const assetsRemoved: string[] = [];
      const removeWorkspaceCredentials = mock(() => Effect.void);
      const released: string[] = [];
      let registered = true;
      const service = createService({
        bound,
        readRepoConfig: () =>
          Effect.succeed(repoConfig({ checkouts: [], ...(bound && { removal: progress }) })),
        beginWorkspaceRemoval: () => Effect.succeed(progress),
        removeWorkspaceTaskAssets: (workspaceId) =>
          Effect.sync(() => {
            assetsRemoved.push(workspaceId);
          }),
        removeWorkspaceCredentials,
        removeWorkspaceRegistration: () =>
          Effect.sync(() => {
            registered = false;
            return catalog();
          }),
        releaseWorkspaceAccounts: ({ workspaceId }) =>
          Effect.sync(() => {
            // A registered workspace still holds its account link.
            if (!registered) released.push(workspaceId);
          }),
      });

      await Effect.runPromise(
        service.removeWorkspace({ workspaceId: "ws", removeTaskWorktrees: false }),
      );

      expect(assetsRemoved).toEqual([...expectedAssets]);
      expect(removeWorkspaceCredentials).toHaveBeenCalledWith(
        expect.objectContaining({ workspaceId: "ws" }),
        [],
      );
      expect(released).toEqual(["ws"]);
    },
  );

  test("keeps the registration until Azure credentials are removed and retries only unfinished cleanup", async () => {
    const saved = repoConfig({
      git: {
        provider: {
          id: "azure_devops",
          enabled: false,
          autoDetected: false,
          repository: {
            providerId: "azure_devops",
            deployment: "server",
            serviceUrl: "https://azure.example.test/installation",
            organization: "DefaultCollection",
            project: "Project",
            name: "Repo",
          },
        },
      },
    });
    let pendingPath: string | null = null;
    let blocked = false;
    let registered = true;
    let secureStoreAvailable = false;
    const assetsRemoved: string[] = [];
    const credentialsRemoved: string[] = [];
    const service = createService({
      admission: {
        ...createAdmissionDouble(),
        blockWorkspace: ({ reason, workspaceId }) => {
          blocked = workspaceId === "ws" && reason === "removal";
        },
      },
      readRepoConfig: () => Effect.succeed(saved),
      readPendingRemovalWorktree: () => Effect.succeed(pendingPath),
      beginWorkspaceRemoval: ({ removeTaskWorktrees }) =>
        Effect.sync(() => {
          saved.removal ??= removalRecord({ removeTaskWorktrees, phase: "attachments" });
          return saved.removal;
        }),
      recordWorkspaceRemovalProgress: ({ phase, pendingWorktreePath }) =>
        Effect.sync(() => {
          if (!saved.removal) throw new Error("Removal has not started.");
          saved.removal.phase = phase;
          pendingPath = pendingWorktreePath;
        }),
      removeWorkspaceTaskAssets: (workspaceId) =>
        Effect.sync(() => {
          if (!blocked || saved.removal?.phase !== "attachments")
            throw new Error("Removal must block new work and save progress before deletion.");
          assetsRemoved.push(workspaceId);
        }),
      removeWorkspaceCredentials: (config, paths) => {
        if (!secureStoreAvailable)
          return Effect.fail(
            new HostOperationError({
              operation: "azureDevOps.connection.disconnect",
              message: "Secure storage is unavailable.",
            }),
          );
        return Effect.sync(() => {
          if (config.git.provider?.id === "azure_devops") credentialsRemoved.push(...paths);
        });
      },
      removeWorkspaceRegistration: () =>
        Effect.sync(() => {
          registered = false;
          return catalog();
        }),
    });
    const input = { workspaceId: "ws", removeTaskWorktrees: false };

    await expect(Effect.runPromise(service.removeWorkspace(input))).rejects.toThrow(
      "Secure storage is unavailable.",
    );
    expect(registered).toBe(true);
    expect(saved.removal).toEqual({ phase: "task_store", removeTaskWorktrees: false });
    expect(pendingPath).toBeNull();

    secureStoreAvailable = true;
    const { result } = await Effect.runPromise(service.removeWorkspace(input));
    expect(assetsRemoved).toEqual(["ws"]);
    expect(credentialsRemoved).toEqual(["/repos/ws"]);
    expect(registered).toBe(false);
    expect(result.removedWorktrees).toEqual([]);
  });

  test("removeWorkspace leaves idle sessions and worktrees intact until a handoff settles", async () => {
    let unresolved = true;
    const beginWorkspaceRemoval = mock(() =>
      Effect.succeed(removalRecord({ phase: "attachments" })),
    );
    const releaseSessions = mock(() => Effect.void);
    const service = createService({
      hasUnresolvedHandoff: (workspaceId) => workspaceId === "ws" && unresolved,
      activity: { ...noActivity, releaseSessions },
      beginWorkspaceRemoval,
    });
    const input = { workspaceId: "ws", removeTaskWorktrees: true };

    const error = await Effect.runPromise(Effect.flip(service.removeWorkspace(input)));
    expect(error.message).toContain("Check delivery");
    expect(beginWorkspaceRemoval).not.toHaveBeenCalled();
    expect(releaseSessions).not.toHaveBeenCalled();

    unresolved = false;
    await Effect.runPromise(service.removeWorkspace(input));
    expect(beginWorkspaceRemoval).toHaveBeenCalledTimes(1);
    expect(releaseSessions).toHaveBeenCalledTimes(1);
  });

  test("removeWorkspace blocks on running terminals", async () => {
    const beginWorkspaceRemoval = mock(() =>
      Effect.succeed(removalRecord({ phase: "attachments" })),
    );
    const service = createService({
      activity: activityWith([{ kind: "terminal", label: "terminal t1 is running a command" }]),
      beginWorkspaceRemoval,
    });

    await expect(
      Effect.runPromise(
        service.removeWorkspace({
          workspaceId: "ws",
          removeTaskWorktrees: true,
        }),
      ),
    ).rejects.toThrow("terminal t1 is running a command");
    expect(beginWorkspaceRemoval).not.toHaveBeenCalled();
  });

  test("removeWorkspace removes verified task and historical session worktrees", async () => {
    const removed: Array<{ repoPath: string; worktreePath: string; force: boolean }> = [];
    const service = createService({
      taskStore: createTaskStoreDouble([taskCard("task-1")], [session("/custom/worktrees/task-1")]),
      listWorktrees: () =>
        Effect.succeed([
          { branch: "odt/task-1", worktreePath: "/managed/ws/task-1" },
          { branch: "odt/task-1", worktreePath: "/custom/worktrees/task-1" },
        ]),
      removeWorktree: (repoPath, worktreePath, force) =>
        Effect.sync(() => {
          removed.push({ repoPath, worktreePath, force });
        }),
    });

    const { result } = await Effect.runPromise(
      service.removeWorkspace({
        workspaceId: "ws",
        removeTaskWorktrees: true,
      }),
    );

    expect(removed).toEqual([
      { repoPath: "/repos/ws", worktreePath: "/managed/ws/task-1", force: true },
      { repoPath: "/repos/ws", worktreePath: "/custom/worktrees/task-1", force: true },
    ]);
    expect(result.removedWorktrees).toEqual(["/managed/ws/task-1", "/custom/worktrees/task-1"]);
  });

  test("removeWorkspace keeps a worktree claimed by another workspace", async () => {
    const removed: string[] = [];
    const service = createService({
      getWorkspaceCatalog: () =>
        Effect.succeed(
          catalog({
            openWorkspaces: [peerWorkspace("/repos/other", "/managed/ws", "/managed/ws")],
          }),
        ),
      peerCheckouts: [peerCheckout],
      taskStore: {
        listTaskIds: () => Effect.succeed(["task-1"]),
        listAgentSessionsForTasks: () => Effect.succeed([]),
      },
      listWorktrees: () =>
        Effect.succeed([{ branch: "odt/task-1", worktreePath: "/managed/ws/task-1" }]),
      removeWorktree: (_repoPath, worktreePath) =>
        Effect.sync(() => {
          removed.push(worktreePath);
        }),
    });

    const { result } = await Effect.runPromise(
      service.removeWorkspace({
        workspaceId: "ws",
        removeTaskWorktrees: true,
      }),
    );

    expect(removed).toEqual([]);
    expect(result.removedWorktrees).toEqual([]);
  });

  test.each(["closed", "incomplete removal"] as const)(
    "removeWorkspace keeps a shared-base worktree claimed by a peer with %s state",
    async (state) => {
      const removed: string[] = [];
      const ownershipReads: string[] = [];
      const peer = peerWorkspace("/repos/other", "/managed/ws", "/managed/ws");
      const snapshot = catalog();
      if (state === "closed") snapshot.closedWorkspaces = [peer];
      else
        snapshot.incompleteRemovals = [
          { workspace: peer, record: removalRecord({ phase: "attachments" }) },
        ];
      const service = createService({
        getWorkspaceCatalog: () => Effect.succeed(snapshot),
        peerCheckouts: [peerCheckout],
        taskStore: {
          listTaskIds: (scope) =>
            scope.workspaceId === "ws"
              ? Effect.succeed(["task-1"])
              : Effect.die(new Error("Ordinary task reads cannot open this peer.")),
          listAgentSessionsForTasks: (scope) =>
            scope.workspaceId === "ws"
              ? Effect.succeed([])
              : Effect.die(new Error("Ordinary session reads cannot open this peer.")),
        },
        taskOwnership: {
          listTaskDirectoriesForWorktreeOwnership: ({ workspaces }) =>
            Effect.sync(() => {
              ownershipReads.push(...workspaces.map(({ workspaceId }) => workspaceId));
              return workspaces.map(({ workspaceId }) => ({
                workspaceId,
                taskId: "task-1",
                title: "Kept closed task",
                sessionDirectories: [],
                branchClaims: [],
              }));
            }),
        },
        listWorktrees: () =>
          Effect.succeed([{ branch: "odt/task-1", worktreePath: "/managed/ws/task-1" }]),
        removeWorktree: (_repoPath, worktreePath) =>
          Effect.sync(() => void removed.push(worktreePath)),
      });
      const { result } = await Effect.runPromise(
        service.removeWorkspace({
          workspaceId: "ws",
          removeTaskWorktrees: true,
        }),
      );
      expect(ownershipReads).toEqual([peer.workspaceId]);
      expect(removed).toEqual([]);
      expect(result.removedWorktrees).toEqual([]);
    },
  );

  test("removeWorkspace removes a registered task worktree outside the current base", async () => {
    const removed: string[] = [];
    const service = createService({
      taskStore: createTaskStoreDouble([taskCard("task-1")]),
      pathExists: (path) => Effect.succeed(path === "/old-base/task-1"),
      listWorktrees: () =>
        Effect.succeed([{ branch: "odt/task-1", worktreePath: "/old-base/task-1" }]),
      removeWorktree: (_repoPath, worktreePath) =>
        Effect.sync(() => {
          removed.push(worktreePath);
        }),
    });

    const { result } = await Effect.runPromise(
      service.removeWorkspace({
        workspaceId: "ws",
        removeTaskWorktrees: true,
      }),
    );

    expect(removed).toEqual(["/old-base/task-1"]);
    expect(result.removedWorktrees).toEqual(["/old-base/task-1"]);
  });

  test("removeWorkspace rejects a registered task worktree from an earlier branch prefix", async () => {
    const removeWorktree = mock(() => Effect.void);
    const removeWorkspaceTaskAssets = mock(() => Effect.void);
    const service = createService({
      taskStore: createTaskStoreDouble([taskCard("task-1")]),
      pathExists: (path) => Effect.succeed(path === "/old-base/task-1"),
      listWorktrees: () =>
        Effect.succeed([{ branch: "old/task-1-title", worktreePath: "/old-base/task-1" }]),
      removeWorktree,
      removeWorkspaceTaskAssets,
    });

    await expect(
      Effect.runPromise(
        service.removeWorkspace({
          workspaceId: "ws",
          removeTaskWorktrees: true,
        }),
      ),
    ).rejects.toThrow("Cannot classify registered worktree(s) for /repos/ws");
    expect(removeWorktree).not.toHaveBeenCalled();
    expect(removeWorkspaceTaskAssets).not.toHaveBeenCalled();
  });

  test("removeWorkspace keeps a worktree that contains another workspace", async () => {
    const removed: string[] = [];
    const service = createService({
      getWorkspaceCatalog: () =>
        Effect.succeed(
          catalog({
            openWorkspaces: [peerWorkspace("/managed/ws/task-1/nested", null, "/managed/other")],
          }),
        ),
      taskStore: createTaskStoreDouble([taskCard("task-1")]),
      listWorktrees: () =>
        Effect.succeed([{ branch: "odt/task-1", worktreePath: "/managed/ws/task-1" }]),
      removeWorktree: (_repoPath, worktreePath) =>
        Effect.sync(() => {
          removed.push(worktreePath);
        }),
    });

    const { result } = await Effect.runPromise(
      service.removeWorkspace({
        workspaceId: "ws",
        removeTaskWorktrees: true,
      }),
    );

    expect(removed).toEqual([]);
    expect(result.removedWorktrees).toEqual([]);
  });

  test("removeWorkspace keeps a worktree that contains an incomplete-removal workspace", async () => {
    const removed: string[] = [];
    const service = createService({
      getWorkspaceCatalog: () =>
        Effect.succeed(
          catalog({
            incompleteRemovals: [
              {
                workspace: peerWorkspace("/managed/ws/task-1/nested", null, "/managed/other"),
                record: removalRecord({ phase: "attachments" }),
              },
            ],
          }),
        ),
      taskStore: createTaskStoreDouble([taskCard("task-1")]),
      listWorktrees: () =>
        Effect.succeed([{ branch: "odt/task-1", worktreePath: "/managed/ws/task-1" }]),
      removeWorktree: (_repoPath, worktreePath) =>
        Effect.sync(() => {
          removed.push(worktreePath);
        }),
    });

    const { result } = await Effect.runPromise(
      service.removeWorkspace({
        workspaceId: "ws",
        removeTaskWorktrees: true,
      }),
    );

    expect(removed).toEqual([]);
    expect(result.removedWorktrees).toEqual([]);
  });

  test("removeWorkspace releases idle sessions before deleting workspace data", async () => {
    const calls: string[] = [];
    const releaseSessions = mock(() =>
      Effect.sync(() => {
        calls.push("release-sessions");
      }),
    );
    const service = createService({
      activity: {
        inspect: () => Effect.succeed([]),
        releaseSessions,
      },
      removeWorkspaceTaskAssets: () =>
        Effect.sync(() => {
          calls.push("remove-assets");
        }),
    });

    await Effect.runPromise(
      service.removeWorkspace({
        workspaceId: "ws",
        removeTaskWorktrees: false,
      }),
    );

    expect(releaseSessions).toHaveBeenCalledWith("ws");
    expect(calls).toEqual(["release-sessions", "remove-assets"]);
  });

  test("removeWorkspace resumes after a recorded worktree was deleted", async () => {
    const removed: string[] = [];
    const service = createService({
      readRepoConfig: () =>
        Effect.succeed(repoConfig({ removal: removalRecord({ phase: "worktrees" }) })),
      beginWorkspaceRemoval: () => Effect.succeed(removalRecord({ phase: "worktrees" })),
      readPendingRemovalWorktree: () => Effect.succeed("/managed/ws/task-1"),
      taskStore: createTaskStoreDouble([taskCard("task-1"), taskCard("task-2")]),
      pathExists: (path) => Effect.succeed(path === "/managed/ws/task-2"),
      listWorktrees: () =>
        Effect.succeed([
          { branch: "odt/task-1", worktreePath: "/managed/ws/task-1" },
          { branch: "odt/task-2", worktreePath: "/managed/ws/task-2" },
        ]),
      removeWorktree: (_repoPath, worktreePath) =>
        Effect.sync(() => {
          removed.push(worktreePath);
        }),
    });

    const { result } = await Effect.runPromise(
      service.removeWorkspace({
        workspaceId: "ws",
        removeTaskWorktrees: false,
      }),
    );

    expect(removed).toEqual(["/managed/ws/task-2"]);
    expect(result.removedWorktrees).toEqual(["/managed/ws/task-2"]);
  });

  test("removeWorkspace resumes at the recorded phase without worktree deletion", async () => {
    const removeWorkspaceTaskAssets = mock(() => Effect.void);
    const service = createService({
      readRepoConfig: () =>
        Effect.succeed(repoConfig({ removal: removalRecord({ phase: "attachments" }) })),
      beginWorkspaceRemoval: () => Effect.succeed(removalRecord({ phase: "attachments" })),
      taskStore: createTaskStoreDouble([taskCard("task-1")]),
      removeWorkspaceTaskAssets,
    });

    await Effect.runPromise(
      service.removeWorkspace({
        workspaceId: "ws",
        removeTaskWorktrees: true,
      }),
    );

    expect(removeWorkspaceTaskAssets).toHaveBeenCalled();
  });

  test("removeWorkspace fails before cleanup when a candidate is not a registered worktree", async () => {
    const removeWorkspaceTaskAssets = mock(() => Effect.void);
    const service = createService({
      taskStore: createTaskStoreDouble([taskCard("task-1")], [session("/custom/worktrees/task-1")]),
      pathExists: (path) => Effect.succeed(path.startsWith("/custom/")),
      listWorktrees: () => Effect.succeed([]),
      removeWorkspaceTaskAssets,
    });

    await expect(
      Effect.runPromise(
        service.removeWorkspace({
          workspaceId: "ws",
          removeTaskWorktrees: true,
        }),
      ),
    ).rejects.toThrow("Cannot establish that");
    expect(removeWorkspaceTaskAssets).not.toHaveBeenCalled();
  });

  test("removeWorkspace rejects a pending path that is no longer a registered worktree", async () => {
    const removeWorktree = mock(() => Effect.void);
    const removeWorkspaceTaskAssets = mock(() => Effect.void);
    const pendingWorktreePath = "/managed/ws/task-1";
    const service = createService({
      readRepoConfig: () => Effect.succeed(repoConfig({ removal: removalRecord() })),
      beginWorkspaceRemoval: () => Effect.succeed(removalRecord()),
      readPendingRemovalWorktree: () => Effect.succeed(pendingWorktreePath),
      taskStore: createTaskStoreDouble([taskCard("task-1")]),
      listWorktrees: () => Effect.succeed([]),
      removeWorktree,
      removeWorkspaceTaskAssets,
    });

    await expect(
      Effect.runPromise(
        service.removeWorkspace({
          workspaceId: "ws",
          removeTaskWorktrees: true,
        }),
      ),
    ).rejects.toThrow("Cannot establish that");
    expect(removeWorktree).not.toHaveBeenCalled();
    expect(removeWorkspaceTaskAssets).not.toHaveBeenCalled();
  });

  test("removeWorkspace fails on an unclassifiable registered worktree under the managed base", async () => {
    const service = createService({
      taskStore: createTaskStoreDouble([taskCard("task-1")]),
      listWorktrees: () =>
        Effect.succeed([
          { branch: "odt/task-1", worktreePath: "/managed/ws/task-1" },
          { branch: "odt/deleted-task", worktreePath: "/managed/ws/deleted-task" },
        ]),
    });

    await expect(
      Effect.runPromise(
        service.removeWorkspace({
          workspaceId: "ws",
          removeTaskWorktrees: true,
        }),
      ),
    ).rejects.toThrow("Cannot classify registered worktree(s)");
  });

  test("removeWorkspace keeps the journal and registration when attachment cleanup fails", async () => {
    const removeWorkspaceRegistration = mock(() => Effect.succeed(catalog()));
    const service = createService({
      removeWorkspaceTaskAssets: () =>
        Effect.fail(
          new TaskAssetError({
            operation: "delete",
            code: "purge",
            assetIds: [],
            failedPhase: "remove_workspace_data",
            durableState: "unknown",
            retryAllowed: true,
            message: "disk failure",
          }),
        ),
      removeWorkspaceRegistration,
    });

    await expect(
      Effect.runPromise(
        service.removeWorkspace({
          workspaceId: "ws",
          removeTaskWorktrees: false,
        }),
      ),
    ).rejects.toThrow("Failed to remove workspace task attachments");
    expect(removeWorkspaceRegistration).not.toHaveBeenCalled();
  });

  test("removeWorkspace reports completed worktrees when a later worktree fails", async () => {
    let removalCount = 0;
    const pendingPaths: Array<string | null> = [];
    const service = createService({
      taskStore: createTaskStoreDouble(
        [taskCard("task-1"), taskCard("task-2")],
        [session("/custom/worktrees/task-1"), session("/custom/worktrees/task-2")],
      ),
      pathExists: (path) => Effect.succeed(path.startsWith("/custom/")),
      listWorktrees: () =>
        Effect.succeed([
          { branch: "odt/task-1", worktreePath: "/custom/worktrees/task-1" },
          { branch: "odt/task-2", worktreePath: "/custom/worktrees/task-2" },
        ]),
      removeWorktree: () => {
        removalCount += 1;
        return removalCount === 2
          ? Effect.fail(
              new HostOperationError({
                operation: "test.removeWorktree",
                message: "git worktree remove failed",
              }),
            )
          : Effect.void;
      },
      recordWorkspaceRemovalProgress: (input) =>
        Effect.sync(() => {
          pendingPaths.push(input.pendingWorktreePath);
        }),
    });

    await expect(
      Effect.runPromise(
        service.removeWorkspace({
          workspaceId: "ws",
          removeTaskWorktrees: true,
        }),
      ),
    ).rejects.toThrow("Removed 1 task worktree(s)");
    expect(pendingPaths.at(-1)).toBe("/custom/worktrees/task-2");
  });

  test("blocks reopening if an online runner has lost its repository", async () => {
    const reopenWorkspace = mock(() => Effect.succeed(catalog()));
    const service = createService({
      pathExists: () => Effect.succeed(false),
      readRepoConfig: () => Effect.succeed(repoConfig({ closed: true })),
      reopenWorkspace,
    });
    await expect(Effect.runPromise(service.reopenWorkspace({ workspaceId: "ws" }))).rejects.toThrow(
      "Workspace path does not exist: /repos/ws",
    );
    expect(reopenWorkspace).not.toHaveBeenCalled();
  });

  test("reopens a workspace through settings and clears its admission block", async () => {
    const expected = catalog();
    const calls: string[] = [];
    const reopenWorkspace = mock(() =>
      Effect.sync(() => {
        calls.push("save");
        return expected;
      }),
    );
    const unblockWorkspace = mock(() => void calls.push("unblock"));
    const service = createService({
      admission: {
        ...createAdmissionDouble(),
        unblockWorkspace,
        releaseReservation: () => void calls.push("release"),
      },
      readRepoConfig: () => Effect.succeed(repoConfig({ closed: true })),
      reopenWorkspace,
      onWorkspaceReopened: (workspaceId) => void calls.push(`observe:${workspaceId}`),
    });

    await expect(
      Effect.runPromise(service.reopenWorkspace({ workspaceId: "ws" })),
    ).resolves.toEqual(expected);
    expect(reopenWorkspace).toHaveBeenCalledWith("ws");
    expect(unblockWorkspace).toHaveBeenCalledWith("ws");
    expect(calls).toEqual(["save", "unblock", "release", "observe:ws"]);
  });

  test("reserves the workspace before the activity check and releases after close", async () => {
    const calls: string[] = [];
    const service = createService({
      activity: {
        inspect: () => {
          calls.push("inspect");
          return Effect.succeed([]);
        },
        releaseSessions: () => Effect.void,
      },
      admission: {
        ...createAdmissionDouble(),
        reserveWorkspace: () => {
          calls.push("reserve");
          return Effect.void;
        },
        releaseReservation: () => {
          calls.push("release");
        },
        blockWorkspace: () => {
          calls.push("block");
        },
      },
    });

    await Effect.runPromise(service.closeWorkspace({ workspaceId: "ws" }));

    expect(calls).toEqual(["reserve", "inspect", "block", "release"]);
  });

  test("releases the reservation when the activity check blocks close", async () => {
    const releaseReservation = mock(() => {});
    const closeWorkspace = mock(() => Effect.succeed(catalog()));
    const service = createService({
      activity: activityWith([{ kind: "terminal", label: "terminal t1 is running a command" }]),
      admission: { ...createAdmissionDouble(), releaseReservation },
      closeWorkspace,
    });

    await expect(Effect.runPromise(service.closeWorkspace({ workspaceId: "ws" }))).rejects.toThrow(
      "terminal t1 is running a command",
    );
    expect(releaseReservation).toHaveBeenCalledWith("ws");
    expect(closeWorkspace).not.toHaveBeenCalled();
  });

  test("releases the reservation after a committed removal", async () => {
    const releaseReservation = mock(() => {});
    const service = createService({
      admission: { ...createAdmissionDouble(), releaseReservation },
    });

    await Effect.runPromise(
      service.removeWorkspace({
        workspaceId: "ws",
        removeTaskWorktrees: false,
      }),
    );

    expect(releaseReservation).toHaveBeenCalledWith("ws");
  });

  test("rejects close when another operation holds the workspace reservation", async () => {
    const closeWorkspace = mock(() => Effect.succeed(catalog()));
    const service = createService({
      admission: {
        ...createAdmissionDouble(),
        reserveWorkspace: () =>
          Effect.fail(
            new HostValidationError({
              message: "A workspace remove operation is already in progress for ws.",
              field: "workspaceId",
            }),
          ),
      },
      closeWorkspace,
    });

    await expect(Effect.runPromise(service.closeWorkspace({ workspaceId: "ws" }))).rejects.toThrow(
      "already in progress for ws",
    );
    expect(closeWorkspace).not.toHaveBeenCalled();
  });
});
