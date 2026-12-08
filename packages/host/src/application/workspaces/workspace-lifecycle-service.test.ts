import { describe, expect, mock, test } from "bun:test";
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
import type { GitPort } from "../../ports/git-port";
import type { SettingsConfigPort } from "../../ports/settings-config-port";
import type { TaskStorePort, TaskOwnershipReader } from "../../ports/task-repository-ports";
import { createTaskSessionLifecycleCoordinator } from "../tasks/worktrees/task-session-lifecycle-coordinator";
import {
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

type TaskStoreDouble = Pick<TaskStorePort, "listTaskBranchClaims" | "listAgentSessionsForTasks">;

const filesystemSettings: Pick<SettingsConfigPort, "canonicalizePath" | "pathExists"> = {
  canonicalizePath: (inputPath) =>
    Effect.tryPromise({
      try: () => realpath(inputPath),
      catch: (cause) => toHostOperationError(cause, "test.canonicalizePath"),
    }),
  pathExists: (inputPath) =>
    Effect.tryPromise({
      try: () => access(inputPath),
      catch: (cause) => toHostPathStatError(cause, "test.pathExists", inputPath),
    }).pipe(
      Effect.as(true),
      Effect.catchTag("HostPathNotFoundError", () => Effect.succeed(false)),
    ),
};

const repoConfig = (overrides: Partial<RepoConfig> = {}): RepoConfig =>
  repoConfigFixture({
    workspaceId: "ws",
    workspaceName: "Workspace",
    repoPath: "/repos/ws",
    agentStudioState: { openTaskIds: [] },
    ...overrides,
  });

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
  pendingWorktreePath: null,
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
  listTaskBranchClaims: () =>
    Effect.succeed(tasks.map((task) => ({ taskId: task.id, branchClaims: [] }))),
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
  activity = noActivity,
  admission = createAdmissionDouble(),
  hasUnresolvedHandoff = () => false,
  readRepoConfig = () => Effect.succeed(repoConfig()),
  getWorkspaceCatalog = () => Effect.succeed(catalog()),
  closeWorkspace = () => Effect.succeed(catalog()),
  reopenWorkspace = () => Effect.succeed(catalog()),
  onWorkspaceReopened = () => {},
  beginWorkspaceRemoval = (input: {
    workspaceId: string;
    expectedRepoPath: string;
    removeTaskWorktrees: boolean;
  }) =>
    Effect.succeed(
      removalRecord({
        removeTaskWorktrees: input.removeTaskWorktrees,
        phase: input.removeTaskWorktrees ? "worktrees" : "attachments",
      }),
    ),
  recordWorkspaceRemovalProgress = () => Effect.void,
  removeWorkspaceRegistration = () => Effect.succeed(catalog()),
  removeWorkspaceTaskAssets = () => Effect.void,
  removeWorkspaceCredentials = () => Effect.void,
  taskSessionLifecycleCoordinator = createTaskSessionLifecycleCoordinator(),
  taskStore = createTaskStoreDouble(),
  taskOwnership = {
    listTaskDirectoriesForWorktreeOwnership: ({ workspaces }) =>
      Effect.forEach(workspaces, (scope) =>
        Effect.gen(function* () {
          const tasks = yield* taskStore.listTaskBranchClaims(scope);
          const sessions = yield* taskStore.listAgentSessionsForTasks({
            ...scope,
            taskIds: tasks.map(({ taskId }) => taskId),
          });
          return tasks.map(({ taskId, branchClaims }) => ({
            workspaceId: scope.workspaceId,
            taskId,
            title: taskId,
            sessionDirectories:
              sessions
                .find((entry) => entry.taskId === taskId)
                ?.agentSessions.map((session) => session.workingDirectory) ?? [],
            branchClaims,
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
}: {
  activity?: WorkspaceActivityPort;
  admission?: ReturnType<typeof createAdmissionDouble>;
  hasUnresolvedHandoff?: (workspaceId: string) => boolean;
  readRepoConfig?: SettingsConfigPort["readRepoConfig"];
  getWorkspaceCatalog?: () => Effect.Effect<WorkspaceCatalog, never>;
  closeWorkspace?: () => Effect.Effect<WorkspaceCatalog, never>;
  reopenWorkspace?: () => Effect.Effect<WorkspaceCatalog, never>;
  onWorkspaceReopened?: (repoPath: string) => void;
  beginWorkspaceRemoval?: (input: {
    workspaceId: string;
    expectedRepoPath: string;
    removeTaskWorktrees: boolean;
  }) => Effect.Effect<WorkspaceRemovalRecord, never>;
  recordWorkspaceRemovalProgress?: (input: {
    workspaceId: string;
    phase: "worktrees" | "attachments" | "task_store";
    pendingWorktreePath: string | null;
  }) => Effect.Effect<void, never>;
  removeWorkspaceRegistration?: () => Effect.Effect<WorkspaceCatalog, never>;
  removeWorkspaceTaskAssets?: WorkspaceStoragePort["removeWorkspaceTaskAssets"];
  removeWorkspaceCredentials?: WorkspaceStoragePort["removeWorkspaceCredentials"];
  taskSessionLifecycleCoordinator?: ReturnType<typeof createTaskSessionLifecycleCoordinator>;
  taskStore?: TaskStoreDouble;
  taskOwnership?: Pick<TaskOwnershipReader, "listTaskDirectoriesForWorktreeOwnership">;
  listWorktrees?: GitPort["listWorktrees"];
  isRegisteredWorktree?: () => Effect.Effect<boolean, never>;
  removeWorktree?: GitPort["removeWorktree"];
  canonicalizePath?: GitPort["canonicalizePath"];
  pathExists?: SettingsConfigPort["pathExists"];
  resolvedPathKind?: "descendant" | "outside";
} = {}) => {
  const storage: WorkspaceStoragePort = {
    removeWorkspaceTaskAssets,
    removeWorkspaceCredentials,
    removeWorkspaceBrowserData: () => Effect.void,
    removeWorkspaceSessionHtmlPreviews: () => Effect.void,
    releaseWorkspaceAccounts: () => Effect.void,
  };
  return createWorkspaceLifecycleService({
    onWorkspaceReopened,
    activity,
    admission,
    hasUnresolvedHandoff,
    gitPort: createGitPortTestDouble({
      canonicalizePath,
      isRegisteredWorktree,
      listWorktrees,
      removeWorktree,
    }),
    settingsConfig: createSettingsConfigTestDouble({
      canonicalizePath,
      defaultWorktreeBasePath: (workspaceId) => `/managed/${workspaceId}`,
      join: (...paths) => paths.join("/").replaceAll(/\/+/g, "/"),
      pathExists,
      readConfig: () => Effect.succeed(createDefaultGlobalConfig()),
      readRepoConfig,
      resolveConfiguredPath: (path) => path,
    }),
    storage,
    taskSessionLifecycleCoordinator,
    taskStore,
    taskOwnership,
    workspaceSettingsService: createWorkspaceSettingsServiceTestDouble({
      getWorkspaceCatalog,
      closeWorkspace,
      reopenWorkspace,
      beginWorkspaceRemoval,
      recordWorkspaceRemovalProgress,
      removeWorkspaceRegistration,
    }),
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
        pathExists: filesystemSettings.pathExists,
        canonicalizePath: filesystemSettings.canonicalizePath,
        closeWorkspace,
        removeWorkspaceRegistration,
        removeWorkspaceTaskAssets,
      });
      const input = { workspaceId: "ws", expectedRepoPath: repoPath };

      if (operation === "close") {
        expect(await Effect.runPromise(service.closeWorkspace(input))).toEqual(expected);
        expect(closeWorkspace).toHaveBeenCalledWith("ws", repoPath);
      } else {
        expect(
          await Effect.runPromise(
            service.removeWorkspace({ ...input, removeTaskWorktrees: false }),
          ),
        ).toEqual({ catalog: expected, result: { removedWorktrees: [] } });
        expect(removeWorkspaceTaskAssets).toHaveBeenCalledWith("ws");
        expect(removeWorkspaceRegistration).toHaveBeenCalledWith("ws", repoPath);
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
      const activity = createWorkspaceActivityInspector({
        agentSessionLiveStateService: {
          list: () => Effect.succeed([]),
          releaseSession: () => Effect.void,
        },
        terminalService: {
          inspectWorkspaceActivity: (repoPath) =>
            Effect.succeed({
              activeTerminalIds:
                repoPath === canonicalRepoPath && terminalActivity === "active"
                  ? ["terminal-1"]
                  : [],
              unknownTerminalIds:
                repoPath === canonicalRepoPath && terminalActivity === "unknown"
                  ? ["terminal-1"]
                  : [],
            }),
        },
      });
      const closeWorkspace = mock(() => Effect.succeed(catalog()));
      const removeWorkspaceRegistration = mock(() => Effect.succeed(catalog()));
      const service = createService({
        activity: { ...activity, releaseSessions },
        readRepoConfig: () => Effect.succeed(config),
        canonicalizePath: filesystemSettings.canonicalizePath,
        pathExists: filesystemSettings.pathExists,
        closeWorkspace,
        removeWorkspaceRegistration,
      });
      const input = { workspaceId: "ws", expectedRepoPath: configuredRepoPath };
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
        expect(closeWorkspace).toHaveBeenCalledWith("ws", configuredRepoPath);
      } else {
        expect(releaseSessions).toHaveBeenCalledWith(canonicalRepoPath);
        expect(removeWorkspaceRegistration).toHaveBeenCalledWith("ws", configuredRepoPath);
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
          canonicalizePath: filesystemSettings.canonicalizePath,
          closeWorkspace,
          beginWorkspaceRemoval,
          removeWorkspaceTaskAssets,
        });
        const input = { workspaceId: "ws", expectedRepoPath: repoPath };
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
    ["close", "ELOOP"],
    ["remove", "ELOOP"],
    ["close", "ENOTDIR"],
    ["remove", "ENOTDIR"],
  ] as const)(
    "%s propagates %s path errors before changing workspace data",
    async (operation, code) => {
      const failure = new HostOperationError({
        operation: "filesystemSettings.canonicalizePath",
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
      const input = { workspaceId: "ws", expectedRepoPath: "/repos/ws" };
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

    await expect(
      Effect.runPromise(
        service.closeWorkspace({ workspaceId: "ws", expectedRepoPath: "/repos/ws" }),
      ),
    ).rejects.toThrow(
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

    const result = await Effect.runPromise(
      service.closeWorkspace({ workspaceId: "ws", expectedRepoPath: "/repos/ws" }),
    );

    expect(result).toEqual(expected);
    expect(closeWorkspace).toHaveBeenCalledWith("ws", "/repos/ws");
    expect(blockWorkspace).toHaveBeenCalledWith({
      reason: "closed",
      repoPath: "/repos/ws",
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
        const taskSessionLifecycleCoordinator = createTaskSessionLifecycleCoordinator();
        const closeWorkspace = mock(() => Effect.succeed(catalog()));
        const beginWorkspaceRemoval = mock(() => Effect.succeed(removalRecord()));
        const service = createService({
          readRepoConfig: () => Effect.succeed(repoConfig({ repoPath: configuredRepoPath })),
          canonicalizePath: filesystemSettings.canonicalizePath,
          pathExists: filesystemSettings.pathExists,
          closeWorkspace,
          beginWorkspaceRemoval,
          taskSessionLifecycleCoordinator,
        });

        await Effect.runPromise(
          Effect.scoped(
            Effect.gen(function* () {
              yield* taskSessionLifecycleCoordinator.acquireLifecycle(
                canonicalRepoPath,
                ["task-1"],
                "direct merge",
              );
              const input = { workspaceId: "ws", expectedRepoPath: configuredRepoPath };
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

    const result = await Effect.runPromise(
      service.closeWorkspace({ workspaceId: "ws", expectedRepoPath: "/repos/ws" }),
    );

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

    const result = await Effect.runPromise(
      service.reopenWorkspace({ workspaceId: "ws", expectedRepoPath: "/repos/ws" }),
    );

    expect(result).toEqual(expected);
    expect(reserveWorkspace).not.toHaveBeenCalled();
    expect(reopenWorkspace).not.toHaveBeenCalled();
    expect(onWorkspaceReopened).not.toHaveBeenCalled();
  });

  test("removeWorkspace writes the removal record before deleting data", async () => {
    const calls: string[] = [];
    const service = createService({
      beginWorkspaceRemoval: (input) => {
        calls.push("beginRemoval");
        return Effect.succeed(
          removalRecord({
            removeTaskWorktrees: input.removeTaskWorktrees,
            phase: input.removeTaskWorktrees ? "worktrees" : "attachments",
          }),
        );
      },
      removeWorkspaceTaskAssets: () =>
        Effect.sync(() => {
          calls.push("removeAssets");
        }),
      removeWorkspaceRegistration: () =>
        Effect.sync(() => {
          calls.push("unregister");
          return catalog();
        }),
    });

    const { result } = await Effect.runPromise(
      service.removeWorkspace({
        workspaceId: "ws",
        expectedRepoPath: "/repos/ws",
        removeTaskWorktrees: false,
      }),
    );

    expect(calls).toEqual(["beginRemoval", "removeAssets", "unregister"]);
    expect(result.removedWorktrees).toEqual([]);
  });

  test("removes Azure credentials before removing the workspace registration", async () => {
    const calls: string[] = [];
    const service = createService({
      readRepoConfig: () =>
        Effect.succeed(
          repoConfig({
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
          }),
        ),
      removeWorkspaceCredentials: () =>
        Effect.sync(() => {
          calls.push("credentials");
        }),
      removeWorkspaceRegistration: () =>
        Effect.sync(() => {
          calls.push("registration");
          return catalog();
        }),
    });

    await Effect.runPromise(
      service.removeWorkspace({
        workspaceId: "ws",
        expectedRepoPath: "/repos/ws",
        removeTaskWorktrees: false,
      }),
    );

    expect(calls).toEqual(["credentials", "registration"]);
  });

  test("keeps workspace registration when Azure credential cleanup fails, then retries", async () => {
    let cleanupFails = true;
    const removeWorkspaceRegistration = mock(() => Effect.succeed(catalog()));
    const service = createService({
      readRepoConfig: () =>
        Effect.succeed(
          repoConfig({
            git: {
              provider: {
                id: "azure_devops",
                enabled: true,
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
          }),
        ),
      removeWorkspaceCredentials: () =>
        cleanupFails
          ? Effect.fail(
              new HostOperationError({
                operation: "azureDevOps.connection.disconnect",
                message: "Secure storage is unavailable.",
              }),
            )
          : Effect.void,
      removeWorkspaceRegistration,
    });
    const input = { workspaceId: "ws", expectedRepoPath: "/repos/ws", removeTaskWorktrees: false };

    const failed = await Effect.runPromiseExit(service.removeWorkspace(input));
    expect(failed._tag).toBe("Failure");
    expect(removeWorkspaceRegistration).not.toHaveBeenCalled();

    cleanupFails = false;
    await Effect.runPromise(service.removeWorkspace(input));
    expect(removeWorkspaceRegistration).toHaveBeenCalledTimes(1);
  });

  test("removeWorkspace records progress and blocks task work before deleting", async () => {
    const progress: Array<{ phase: string; pendingWorktreePath: string | null }> = [];
    const blockWorkspace = mock(() => {});
    const service = createService({
      admission: { ...createAdmissionDouble(), blockWorkspace },
      recordWorkspaceRemovalProgress: (input) =>
        Effect.sync(() => {
          progress.push({
            phase: input.phase,
            pendingWorktreePath: input.pendingWorktreePath,
          });
        }),
    });

    await Effect.runPromise(
      service.removeWorkspace({
        workspaceId: "ws",
        expectedRepoPath: "/repos/ws",
        removeTaskWorktrees: false,
      }),
    );

    expect(progress).toEqual([{ phase: "task_store", pendingWorktreePath: null }]);
    expect(blockWorkspace).toHaveBeenCalledWith({
      reason: "removal",
      repoPath: "/repos/ws",
      workspaceId: "ws",
    });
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
    const input = { workspaceId: "ws", expectedRepoPath: "/repos/ws", removeTaskWorktrees: true };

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
          expectedRepoPath: "/repos/ws",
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
        expectedRepoPath: "/repos/ws",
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
            openWorkspaces: [
              {
                workspaceId: "other",
                workspaceName: "Other",
                abbreviation: null,
                tileColor: null,
                repoPath: "/repos/other",
                isActive: false,
                hasConfig: true,
                configuredWorktreeBasePath: "/managed/ws",
                defaultWorktreeBasePath: "/managed/other",
                effectiveWorktreeBasePath: "/managed/ws",
              },
            ],
          }),
        ),
      taskStore: {
        listTaskBranchClaims: () => Effect.succeed([{ taskId: "task-1", branchClaims: [] }]),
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
        expectedRepoPath: "/repos/ws",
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
      const peer = {
        workspaceId: "other",
        workspaceName: "Other",
        abbreviation: null,
        tileColor: null,
        repoPath: "/repos/other",
        isActive: false,
        hasConfig: true,
        configuredWorktreeBasePath: "/managed/ws",
        defaultWorktreeBasePath: "/managed/other",
        effectiveWorktreeBasePath: "/managed/ws",
      };
      const snapshot = catalog();
      if (state === "closed") snapshot.closedWorkspaces = [peer];
      else
        snapshot.incompleteRemovals = [
          { workspace: peer, record: removalRecord({ phase: "attachments" }) },
        ];
      const service = createService({
        getWorkspaceCatalog: () => Effect.succeed(snapshot),
        taskStore: {
          listTaskBranchClaims: (scope) =>
            scope.workspaceId === "ws"
              ? Effect.succeed([{ taskId: "task-1", branchClaims: [] }])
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
          expectedRepoPath: "/repos/ws",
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
        expectedRepoPath: "/repos/ws",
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
          expectedRepoPath: "/repos/ws",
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
            openWorkspaces: [
              {
                workspaceId: "other",
                workspaceName: "Other",
                abbreviation: null,
                tileColor: null,
                repoPath: "/managed/ws/task-1/nested",
                isActive: false,
                hasConfig: true,
                configuredWorktreeBasePath: null,
                defaultWorktreeBasePath: "/managed/other",
                effectiveWorktreeBasePath: "/managed/other",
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
        expectedRepoPath: "/repos/ws",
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
                workspace: {
                  workspaceId: "other",
                  workspaceName: "Other",
                  abbreviation: null,
                  tileColor: null,
                  repoPath: "/managed/ws/task-1/nested",
                  isActive: false,
                  hasConfig: true,
                  configuredWorktreeBasePath: null,
                  defaultWorktreeBasePath: "/managed/other",
                  effectiveWorktreeBasePath: "/managed/other",
                },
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
        expectedRepoPath: "/repos/ws",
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
        expectedRepoPath: "/repos/ws",
        removeTaskWorktrees: false,
      }),
    );

    expect(releaseSessions).toHaveBeenCalledWith("/repos/ws");
    expect(calls).toEqual(["release-sessions", "remove-assets"]);
  });

  test("removeWorkspace resumes after a recorded worktree was deleted", async () => {
    const removed: string[] = [];
    const service = createService({
      readRepoConfig: () =>
        Effect.succeed(
          repoConfig({
            removal: removalRecord({
              phase: "worktrees",
              pendingWorktreePath: "/managed/ws/task-1",
            }),
          }),
        ),
      beginWorkspaceRemoval: () =>
        Effect.succeed(
          removalRecord({
            phase: "worktrees",
            pendingWorktreePath: "/managed/ws/task-1",
          }),
        ),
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
        expectedRepoPath: "/repos/ws",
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
        expectedRepoPath: "/repos/ws",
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
          expectedRepoPath: "/repos/ws",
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
      readRepoConfig: () =>
        Effect.succeed(
          repoConfig({
            removal: removalRecord({ pendingWorktreePath }),
          }),
        ),
      beginWorkspaceRemoval: () => Effect.succeed(removalRecord({ pendingWorktreePath })),
      taskStore: createTaskStoreDouble([taskCard("task-1")]),
      listWorktrees: () => Effect.succeed([]),
      removeWorktree,
      removeWorkspaceTaskAssets,
    });

    await expect(
      Effect.runPromise(
        service.removeWorkspace({
          workspaceId: "ws",
          expectedRepoPath: "/repos/ws",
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
          expectedRepoPath: "/repos/ws",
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
          expectedRepoPath: "/repos/ws",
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
          expectedRepoPath: "/repos/ws",
          removeTaskWorktrees: true,
        }),
      ),
    ).rejects.toThrow("Removed 1 task worktree(s)");
    expect(pendingPaths.at(-1)).toBe("/custom/worktrees/task-2");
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
      onWorkspaceReopened: (repoPath) => void calls.push(`observe:${repoPath}`),
    });

    await expect(
      Effect.runPromise(
        service.reopenWorkspace({ workspaceId: "ws", expectedRepoPath: "/repos/ws" }),
      ),
    ).resolves.toEqual(expected);
    expect(reopenWorkspace).toHaveBeenCalledWith("ws", "/repos/ws");
    expect(unblockWorkspace).toHaveBeenCalledWith("ws");
    expect(calls).toEqual(["save", "unblock", "release", "observe:/repos/ws"]);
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

    await Effect.runPromise(
      service.closeWorkspace({ workspaceId: "ws", expectedRepoPath: "/repos/ws" }),
    );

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

    await expect(
      Effect.runPromise(
        service.closeWorkspace({ workspaceId: "ws", expectedRepoPath: "/repos/ws" }),
      ),
    ).rejects.toThrow("terminal t1 is running a command");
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
        expectedRepoPath: "/repos/ws",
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

    await expect(
      Effect.runPromise(
        service.closeWorkspace({ workspaceId: "ws", expectedRepoPath: "/repos/ws" }),
      ),
    ).rejects.toThrow("already in progress for ws");
    expect(closeWorkspace).not.toHaveBeenCalled();
  });

  test("uses the expected repository path to reject a changed target before mutation", async () => {
    const closeWorkspace = mock(() => Effect.succeed(catalog()));
    const service = createService({ closeWorkspace });

    await expect(
      Effect.runPromise(
        service.closeWorkspace({ workspaceId: "ws", expectedRepoPath: "/repos/other" }),
      ),
    ).rejects.toThrow("changed since the dialog opened");
    expect(closeWorkspace).not.toHaveBeenCalled();
  });
});
