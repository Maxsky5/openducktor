import { blockSharedSettings } from "../../../test-support/repo-settings-test-doubles";
import { SHARED_SETTING_NAMES } from "@openducktor/contracts";
import { localRepoSettingsRead } from "../../workspaces/shared-repo-settings-reads";
import { repoConfigFixture } from "../../../test-support/repo-config-fixture";
import { specPlanBuildWorkflow } from "@openducktor/workflows";
import { describe, expect, test } from "bun:test";
import {
  RUNTIME_DESCRIPTORS_BY_KIND,
  type RuntimeDescriptor,
  type RuntimeSupportedScope,
} from "@openducktor/contracts";
import { Effect, Fiber } from "effect";
import type { TaskActivityGuardPort } from "../../../ports/task-activity-guard-port";
import type { TaskStorePort as RealTaskStorePort } from "../../../ports/task-repository-ports";
import type { TaskTerminalCleanupPort } from "../task-service";
import {
  createAgentSessionRecord,
  createBuildSettingsConfig,
  createBuildStartWorktreeFiles,
  createBuildSystemCommands,
  createBuildWorkspaceSettingsService,
  createDirectMergeGitPort,
  createDirectMergeTaskWorktreeService,
  extendGitPort,
  task,
} from "../test-support/task-workflow-harness";
import { createTaskSessionLifecycleCoordinator } from "../worktrees/task-session-lifecycle-coordinator";
import { createTaskWorktreeService } from "../worktrees/task-worktree-service";
import { noWorktreeOwners } from "../../../test-support/service-test-doubles";
import {
  cleanupMergedTaskState,
  readMergedCloseCleanup,
  findLatestCleanupTarget,
  resolveRuntimeDescriptorForTaskSession,
} from "./task-worktree-cleanup";

const taskStoreWithTasks = (
  tasks: ReturnType<typeof task>[],
  sessionsByTaskId: Record<string, ReturnType<typeof createAgentSessionRecord>[]> = {},
): RealTaskStorePort =>
  ({
    getWorkflowArtifact: () => Effect.die(new Error("unexpected getWorkflowArtifact")),
    getTaskDelivery: () => Effect.die(new Error("unexpected getTaskDelivery")),
    listArtifacts: () => Effect.die(new Error("unexpected listArtifacts")),
    readArtifact: () => Effect.die(new Error("unexpected readArtifact")),
    createArtifact: () => Effect.die(new Error("unexpected createArtifact")),
    renameArtifact: () => Effect.die(new Error("unexpected renameArtifact")),
    replaceArtifact: () => Effect.die(new Error("unexpected replaceArtifact")),
    deleteArtifact: () => Effect.die(new Error("unexpected deleteArtifact")),
    clearWorkflowArtifacts: () => Effect.die(new Error("unexpected clearWorkflowArtifacts")),
    saveWorkflowArtifact: () => Effect.die(new Error("unexpected saveWorkflowArtifact")),
    listDirectMergeTaskIds: () => Effect.die(new Error("unexpected listDirectMergeTaskIds")),
    recordAgentSessionActivity: () =>
      Effect.die(new Error("unexpected recordAgentSessionActivity")),
    clearAgentSessionsByRoles: () => Effect.die(new Error("unexpected clearAgentSessionsByRoles")),
    clearTaskArtifacts: () => Effect.die(new Error("unexpected clearTaskArtifacts")),
    createTask: () => Effect.die(new Error("unexpected createTask")),
    deleteAgentSession: () => Effect.die(new Error("unexpected deleteAgentSession")),
    deleteTask: () => Effect.die(new Error("unexpected deleteTask")),
    diagnoseRepoStore: () => Effect.die(new Error("unexpected diagnoseRepoStore")),
    findTask: () => Effect.die(new Error("unexpected findTask")),
    listTaskReferences: () => Effect.die(new Error("unexpected listTaskReferences")),
    getTask: () => Effect.die(new Error("unexpected getTask")),
    getTaskMetadata: ({ taskId }) =>
      Effect.succeed({
        artifacts: {},
        agentSessions: sessionsByTaskId[taskId] ?? [],
      }),
    listPullRequestSyncCandidates: () =>
      Effect.die(new Error("unexpected listPullRequestSyncCandidates")),
    listAgentSessionsForTasks: () => Effect.die(new Error("unexpected listAgentSessionsForTasks")),
    listTaskIds: () => Effect.die(new Error("unexpected listTaskIds")),
    listMergeCandidates: () => Effect.die(new Error("unexpected listMergeCandidates")),
    searchTasks: () => Effect.die(new Error("unexpected searchTasks")),
    listTasks: () => Effect.succeed(tasks),
    setDirectMerge: () => Effect.die(new Error("unexpected setDirectMerge")),
    setPullRequest: () => Effect.die(new Error("unexpected setPullRequest")),
    transitionTask: () => Effect.die(new Error("unexpected transitionTask")),
    updateTask: () => Effect.die(new Error("unexpected updateTask")),
    updateAgentSessionModel: () => Effect.die(new Error("unexpected updateAgentSessionModel")),
    upsertAgentSession: () => Effect.die(new Error("unexpected upsertAgentSession")),
    readTaskBranchClaims: () => Effect.succeed([]),
    listTaskBranchClaims: () => Effect.die(new Error("unexpected listTaskBranchClaims")),
    claimTaskBranches: () => Effect.die(new Error("unexpected claimTaskBranches")),
    releaseTaskBranchClaims: () => Effect.void,
  }) satisfies RealTaskStorePort;

const emptyHooks = {
  beforeWorktreeRemoval: [],
};

/** The repository settings of a merged task cleanup without a before worktree removal script. */
const noRemovalScriptServices = {
  systemCommands: undefined,
  workspaceSettingsService: createBuildWorkspaceSettingsService({
    workspaceId: "repo",
    repoPath: "/repo",
    hooks: emptyHooks,
  }),
};

const createTerminalCleanupService = (calls: unknown[]): TaskTerminalCleanupPort => ({
  acquireTaskCleanup: ({ repoPath, taskIds }) =>
    Effect.acquireRelease(
      Effect.sync(() => {
        calls.push({ type: "acquireTerminalCleanup", repoPath, taskIds });
        return { closedTerminalIds: [] };
      }),
      () =>
        Effect.sync(() => {
          calls.push({ type: "releaseTerminalCleanup" });
        }),
    ),
});

const runtimeDefinitionsWithScopes = (supportedScopes: RuntimeSupportedScope[]) => {
  const descriptor = {
    ...RUNTIME_DESCRIPTORS_BY_KIND.opencode,
    capabilities: {
      ...RUNTIME_DESCRIPTORS_BY_KIND.opencode.capabilities,
      workflow: {
        ...RUNTIME_DESCRIPTORS_BY_KIND.opencode.capabilities.workflow,
        supportedScopes,
      },
    },
  };
  return {
    listRuntimeDefinitions: () => [descriptor],
  } satisfies {
    listRuntimeDefinitions(): RuntimeDescriptor[];
  };
};

describe("task worktree cleanup", () => {
  test.each([
    ["spec", ["workspace"]],
    ["planner", ["workspace"]],
    ["qa", ["task"]],
    ["build", ["build", "workspace"]],
  ] satisfies Array<[string, RuntimeSupportedScope[]]>)(
    "accepts the shared %s runtime scope contract",
    async (role, supportedScopes) => {
      await expect(
        Effect.runPromise(
          resolveRuntimeDescriptorForTaskSession(
            runtimeDefinitionsWithScopes(supportedScopes),
            "opencode",
            specPlanBuildWorkflow.role(role),
          ),
        ),
      ).resolves.toMatchObject({ kind: "opencode" });
    },
  );

  test("selects the task worktree before older build sessions when it is on the source branch", async () => {
    const calls: unknown[] = [];
    const cleanupTarget = await Effect.runPromise(
      findLatestCleanupTarget(
        {
          gitPort: createDirectMergeGitPort({
            calls,
            currentBranches: {
              "/worktrees/repo/task-1": { name: "odt/task-1", detached: false },
              "/worktrees/repo/session-newer": { name: "odt/task-1", detached: false },
            },
          }),
          settingsConfig: createBuildSettingsConfig(
            new Set(["/worktrees/repo/task-1", "/worktrees/repo/session-newer"]),
          ),
          taskWorktreeService: createDirectMergeTaskWorktreeService("/worktrees/repo/task-1"),
        },
        taskStoreWithTasks([task()], {
          "task-1": [
            createAgentSessionRecord({
              externalSessionId: "session-newer",
              startedAt: "2026-05-10T11:00:00.000Z",
              workingDirectory: "/worktrees/repo/session-newer",
            }),
          ],
        }),
        "/repo",
        "task-1",
        "odt/task-1",
        "repo",
      ),
    );

    expect(cleanupTarget).toBe("/worktrees/repo/task-1");
    expect(calls).toEqual([{ type: "currentBranch", workingDir: "/worktrees/repo/task-1" }]);
  });

  test("returns a missing latest build session path without probing git", async () => {
    const calls: unknown[] = [];
    const cleanupTarget = await Effect.runPromise(
      findLatestCleanupTarget(
        {
          gitPort: createDirectMergeGitPort({ calls }),
          settingsConfig: createBuildSettingsConfig(new Set()),
          taskWorktreeService: createDirectMergeTaskWorktreeService(null),
        },
        taskStoreWithTasks([task()], {
          "task-1": [
            createAgentSessionRecord({
              externalSessionId: "session-old",
              startedAt: "2026-05-10T10:00:00.000Z",
              workingDirectory: "/worktrees/repo/session-old",
            }),
            createAgentSessionRecord({
              externalSessionId: "session-new",
              startedAt: "2026-05-10T11:00:00.000Z",
              workingDirectory: "/worktrees/repo/session-new",
            }),
          ],
        }),
        "/repo",
        "task-1",
        "odt/task-1",
        "repo",
      ),
    );

    expect(cleanupTarget).toBe("/worktrees/repo/session-new");
    expect(calls).toEqual([]);
  });

  test("reads candidates from every session of the task, latest first", async () => {
    const cleanupTarget = await Effect.runPromise(
      findLatestCleanupTarget(
        {
          gitPort: createDirectMergeGitPort({ calls: [] }),
          settingsConfig: createBuildSettingsConfig(new Set()),
          taskWorktreeService: createDirectMergeTaskWorktreeService(null),
        },
        taskStoreWithTasks([task()], {
          "task-1": [
            createAgentSessionRecord({
              externalSessionId: "writer-session",
              role: "writer",
              startedAt: "2026-05-10T10:00:00.000Z",
              workingDirectory: "/worktrees/repo/writer",
            }),
            createAgentSessionRecord({
              externalSessionId: "editor-session",
              role: "editor",
              startedAt: "2026-05-10T11:00:00.000Z",
              workingDirectory: "/worktrees/repo/editor",
            }),
          ],
        }),
        "/repo",
        "task-1",
        "odt/task-1",
        "repo",
      ),
    );

    expect(cleanupTarget).toBe("/worktrees/repo/editor");
  });

  test("skips repository-root cleanup candidates at the source", async () => {
    const calls: unknown[] = [];
    const cleanupTarget = await Effect.runPromise(
      findLatestCleanupTarget(
        {
          gitPort: createDirectMergeGitPort({
            calls,
            currentBranches: {
              "/repo": { name: "odt/task-1", detached: false },
              "/worktrees/repo/task-1": { name: "odt/task-1", detached: false },
            },
          }),
          settingsConfig: createBuildSettingsConfig(new Set(["/repo", "/worktrees/repo/task-1"])),
          taskWorktreeService: createDirectMergeTaskWorktreeService(null),
        },
        taskStoreWithTasks([task()], {
          "task-1": [
            createAgentSessionRecord({
              externalSessionId: "repo-root",
              startedAt: "2026-05-10T12:00:00.000Z",
              workingDirectory: "/repo",
            }),
            createAgentSessionRecord({
              externalSessionId: "task-worktree",
              startedAt: "2026-05-10T11:00:00.000Z",
              workingDirectory: "/worktrees/repo/task-1",
            }),
          ],
        }),
        "/repo",
        "task-1",
        "odt/task-1",
        "repo",
      ),
    );
    expect(cleanupTarget).toBe("/worktrees/repo/task-1");
    expect(calls).toEqual([{ type: "currentBranch", workingDir: "/worktrees/repo/task-1" }]);
  });

  test.skipIf(process.platform === "win32")(
    "keeps distinct POSIX paths that contain backslashes",
    async () => {
      const calls: unknown[] = [];
      const posixWorktree = String.raw`/repo/a\b`;
      const cleanupTarget = await Effect.runPromise(
        findLatestCleanupTarget(
          {
            gitPort: createDirectMergeGitPort({
              calls,
              currentBranches: {
                [posixWorktree]: { name: "odt/task-1", detached: false },
              },
            }),
            settingsConfig: createBuildSettingsConfig(new Set([posixWorktree])),
            taskWorktreeService: createDirectMergeTaskWorktreeService(null),
          },
          taskStoreWithTasks([task()], {
            "task-1": [
              createAgentSessionRecord({
                externalSessionId: "posix-backslash",
                startedAt: "2026-05-10T12:00:00.000Z",
                workingDirectory: posixWorktree,
              }),
            ],
          }),
          "/repo/a/b",
          "task-1",
          "odt/task-1",
          "repo",
        ),
      );

      expect(cleanupTarget).toBe(posixWorktree);
      expect(calls).toEqual([{ type: "currentBranch", workingDir: posixWorktree }]);
    },
  );

  test("returns undefined when every cleanup candidate is unusable", async () => {
    const calls: unknown[] = [];
    const cleanupTarget = await Effect.runPromise(
      findLatestCleanupTarget(
        {
          gitPort: createDirectMergeGitPort({
            calls,
            currentBranches: {
              "/worktrees/repo/detached": { detached: true },
              "/worktrees/repo/wrong-branch": { name: "odt/other-task", detached: false },
            },
          }),
          settingsConfig: createBuildSettingsConfig(
            new Set(["/worktrees/repo/detached", "/worktrees/repo/wrong-branch"]),
          ),
          taskWorktreeService: createDirectMergeTaskWorktreeService(null),
        },
        taskStoreWithTasks([task()], {
          "task-1": [
            createAgentSessionRecord({
              externalSessionId: "session-empty",
              startedAt: "2026-05-10T12:00:00.000Z",
              workingDirectory: " ",
            }),
            createAgentSessionRecord({
              externalSessionId: "session-detached",
              startedAt: "2026-05-10T11:00:00.000Z",
              workingDirectory: "/worktrees/repo/detached",
            }),
            createAgentSessionRecord({
              externalSessionId: "session-wrong-branch",
              startedAt: "2026-05-10T10:00:00.000Z",
              workingDirectory: "/worktrees/repo/wrong-branch",
            }),
          ],
        }),
        "/repo",
        "task-1",
        "odt/task-1",
        "repo",
      ),
    );

    expect(cleanupTarget).toBeUndefined();
    expect(calls).toEqual([
      { type: "currentBranch", workingDir: "/worktrees/repo/detached" },
      { type: "currentBranch", workingDir: "/worktrees/repo/wrong-branch" },
    ]);
  });

  test("removes the selected worktree and force-deletes an unmerged source branch", async () => {
    const calls: unknown[] = [];

    await Effect.runPromise(
      Effect.scoped(
        cleanupMergedTaskState(
          {
            ...noRemovalScriptServices,
            gitPort: createDirectMergeGitPort({
              calls,
              currentBranches: {
                "/worktrees/repo/task-1": { name: "odt/task-1", detached: false },
              },
              branches: {
                "/repo": [{ name: "odt/task-1", isCurrent: false, isRemote: false }],
              },
              ancestorResults: {
                "/repo|odt/task-1|main": false,
              },
            }),
            settingsConfig: createBuildSettingsConfig(new Set(["/repo", "/worktrees/repo/task-1"])),
            taskWorktreeService: createDirectMergeTaskWorktreeService("/worktrees/repo/task-1"),
            taskSessionLifecycleCoordinator: createTaskSessionLifecycleCoordinator(),
            terminalService: createTerminalCleanupService(calls),
            worktreeOwners: noWorktreeOwners,
            worktreeFiles: createBuildStartWorktreeFiles(calls),
          },
          {
            ...taskStoreWithTasks([task()]),
            releaseTaskBranchClaims: (input) =>
              Effect.sync(() => {
                calls.push({ type: "releaseClaims", branchNames: input.branchNames });
              }),
          },
          "/repo",
          "task-1",
          "odt/task-1",
          "main",
          {
            removeWorktree: true,
            cleanupTarget: "/worktrees/repo/task-1",
            beforeWorktreeRemoval: [],
          },
          "repo",
        ),
      ),
    );

    expect(calls).toEqual([
      { type: "acquireTerminalCleanup", repoPath: "/repo", taskIds: ["task-1"] },
      {
        type: "removeWorktree",
        repoPath: "/repo",
        worktreePath: "/worktrees/repo/task-1",
        force: false,
      },
      { type: "removePathIfPresent", path: "/worktrees/repo/task-1" },
      { type: "listBranches", workingDir: "/repo" },
      { type: "isAncestor", workingDir: "/repo", ancestor: "odt/task-1", descendant: "main" },
      { type: "deleteLocalBranch", repoPath: "/repo", branch: "odt/task-1", force: true },
      // A later branch of that name has no owner.
      { type: "releaseClaims", branchNames: ["odt/task-1"] },
      { type: "releaseTerminalCleanup" },
    ]);
  });

  test.each([
    ["exists", ["/repo", "/worktrees/repo/task-1"], "Failure"],
    ["is gone", ["/repo"], "Success"],
  ] as const)(
    "a broken shared settings file fails the cleanup read of a merged close only when the worktree %s",
    async (_name, paths, outcome) => {
      const services = {
        gitPort: createDirectMergeGitPort({
          calls: [],
          currentBranches: { "/worktrees/repo/task-1": { name: "odt/task-1", detached: false } },
        }),
        settingsConfig: createBuildSettingsConfig(new Set(paths)),
        taskWorktreeService: createDirectMergeTaskWorktreeService("/worktrees/repo/task-1"),
      };
      const saved = localRepoSettingsRead(
        repoConfigFixture({ workspaceId: "repo", repoPath: "/repo" }),
      );
      const brokenSettings = blockSharedSettings(saved, [...SHARED_SETTING_NAMES]);
      const scope = {
        workspaceId: "repo",
        repoPath: "/repo",
        taskId: "task-1",
        sourceBranch: "odt/task-1",
      };
      const store = taskStoreWithTasks([task()]);
      const removal = await Effect.runPromise(
        Effect.result(readMergedCloseCleanup(services, store, scope, true, brokenSettings)),
      );
      expect(removal._tag).toBe(outcome);
      // A close that keeps the worktree runs no command, so it needs no shared setting.
      expect(
        await Effect.runPromise(
          readMergedCloseCleanup(services, store, scope, false, brokenSettings),
        ),
      ).toEqual({ removeWorktree: false, cleanupTarget: null, beforeWorktreeRemoval: [] });
    },
  );

  test("runs the before worktree removal script before it removes the worktree of a merged task", async () => {
    const calls: unknown[] = [];

    await Effect.runPromise(
      Effect.scoped(
        cleanupMergedTaskState(
          {
            systemCommands: createBuildSystemCommands(calls),
            workspaceSettingsService: createBuildWorkspaceSettingsService({
              workspaceId: "repo",
              repoPath: "/repo",
              hooks: { beforeWorktreeRemoval: ["make clean"] },
            }),
            gitPort: createDirectMergeGitPort({
              calls,
              currentBranches: {
                "/worktrees/repo/task-1": { name: "odt/task-1", detached: false },
              },
              branches: {
                "/repo": [{ name: "odt/task-1", isCurrent: false, isRemote: false }],
              },
              ancestorResults: { "/repo|odt/task-1|main": true },
            }),
            settingsConfig: createBuildSettingsConfig(new Set(["/repo", "/worktrees/repo/task-1"])),
            taskWorktreeService: createDirectMergeTaskWorktreeService("/worktrees/repo/task-1"),
            taskSessionLifecycleCoordinator: createTaskSessionLifecycleCoordinator(),
            terminalService: createTerminalCleanupService(calls),
            worktreeOwners: noWorktreeOwners,
            worktreeFiles: createBuildStartWorktreeFiles(calls),
          },
          taskStoreWithTasks([task()]),
          "/repo",
          "task-1",
          "odt/task-1",
          "main",
          {
            removeWorktree: true,
            cleanupTarget: "/worktrees/repo/task-1",
            beforeWorktreeRemoval: ["make clean"],
          },
          "repo",
        ),
      ),
    );

    expect(calls.slice(0, 3)).toMatchObject([
      { type: "acquireTerminalCleanup", repoPath: "/repo", taskIds: ["task-1"] },
      { command: "make", args: ["clean"], options: { cwd: "/worktrees/repo/task-1" } },
      { type: "removeWorktree", repoPath: "/repo", worktreePath: "/worktrees/repo/task-1" },
    ]);
  });

  test("keeps the worktree of a merged task when a Claude chat keeps its native history there", async () => {
    const calls: unknown[] = [];
    const reads: unknown[] = [];

    const failure = await Effect.runPromise(
      Effect.flip(
        Effect.scoped(
          cleanupMergedTaskState(
            {
              ...noRemovalScriptServices,
              gitPort: createDirectMergeGitPort({
                calls,
                currentBranches: {
                  "/worktrees/repo/task-1": { name: "odt/task-1", detached: false },
                },
                branches: {
                  "/repo": [{ name: "odt/task-1", isCurrent: false, isRemote: false }],
                },
              }),
              settingsConfig: createBuildSettingsConfig(
                new Set(["/repo", "/worktrees/repo/task-1"]),
              ),
              taskWorktreeService: createDirectMergeTaskWorktreeService("/worktrees/repo/task-1"),
              taskSessionLifecycleCoordinator: createTaskSessionLifecycleCoordinator(),
              terminalService: createTerminalCleanupService(calls),
              worktreeOwners: {
                readOwners: (input) =>
                  Effect.sync(() => {
                    reads.push(input);
                    return {
                      owners: {
                        checkoutWorkspaces: [],
                        tasks: [],
                        chats: [],
                        historyChats: [{ workspaceId: "repo", sessionId: "fork-1", title: "Fork" }],
                      },
                      historyReadErrors: [],
                    };
                  }),
              },
              worktreeFiles: createBuildStartWorktreeFiles(calls),
            },
            taskStoreWithTasks([task()]),
            "/repo",
            "task-1",
            "odt/task-1",
            "main",
            {
              removeWorktree: true,
              cleanupTarget: "/worktrees/repo/task-1",
              beforeWorktreeRemoval: [],
            },
            "repo",
          ),
        ),
      ),
    );

    // No user confirms a pull request sync close, so it cannot warn about native history.
    expect(failure.message).toBe(
      "Cannot close task task-1 because others still need its worktree. Saved Claude sessions keep their native history in a removed worktree: “Fork”. These sessions cannot resume after this. Close the task yourself to confirm the removal.",
    );
    expect(reads).toEqual([
      {
        workspaceId: "repo",
        repoPath: "/repo",
        taskIds: ["task-1"],
        worktreePaths: ["/worktrees/repo/task-1"],
        history: "required",
      },
    ]);
    expect(calls).not.toContainEqual(expect.objectContaining({ type: "removeWorktree" }));
  });

  test("releases the task sessions under the worktree lock before it removes the worktree", async () => {
    const calls: unknown[] = [];
    const worktreePath = "/worktrees/repo/task-1";
    const coordinator = createTaskSessionLifecycleCoordinator();
    const reads: Fiber.Fiber<number>[] = [];
    const taskActivityGuard: TaskActivityGuardPort = {
      countLiveSessions: () => Effect.die(new Error("unexpected live session count")),
      ensureNoUnresolvedHandoff: () => Effect.void,
      cleanupTaskSessions: (input) =>
        Effect.sync(() => {
          calls.push({
            type: "cleanupTaskSessions",
            repoPath: input.repoPath,
            sessionIds: input.taskSessions.flatMap((entry) =>
              entry.sessions.map((session) => session.externalSessionId),
            ),
          });
          // A runtime read of the worktree must wait until the cleanup releases it.
          reads.push(
            Effect.runFork(
              coordinator.runWorktreeRead(
                worktreePath,
                Effect.sync(() => calls.push({ type: "worktreeRead" })),
              ),
            ),
          );
          return { stoppedSessionCount: 0 };
        }),
    };

    await Effect.runPromise(
      Effect.scoped(
        cleanupMergedTaskState(
          {
            ...noRemovalScriptServices,
            gitPort: createDirectMergeGitPort({
              calls,
              currentBranches: { [worktreePath]: { name: "odt/task-1", detached: false } },
              branches: {
                "/repo": [{ name: "odt/task-1", isCurrent: false, isRemote: false }],
              },
            }),
            settingsConfig: createBuildSettingsConfig(new Set(["/repo", worktreePath])),
            taskActivityGuard,
            taskWorktreeService: createDirectMergeTaskWorktreeService(worktreePath),
            taskSessionLifecycleCoordinator: coordinator,
            terminalService: createTerminalCleanupService(calls),
            worktreeOwners: noWorktreeOwners,
            worktreeFiles: createBuildStartWorktreeFiles(calls),
          },
          taskStoreWithTasks([task()], {
            "task-1": [
              createAgentSessionRecord({
                externalSessionId: "build-1",
                workingDirectory: worktreePath,
              }),
              createAgentSessionRecord({
                externalSessionId: "planner-1",
                role: "planner",
                workingDirectory: worktreePath,
              }),
            ],
          }),
          "/repo",
          "task-1",
          "odt/task-1",
          "main",
          {
            removeWorktree: true,
            cleanupTarget: "/worktrees/repo/task-1",
            beforeWorktreeRemoval: [],
          },
          "repo",
        ),
      ),
    );
    expect(reads).toHaveLength(1);
    await Effect.runPromise(Effect.forEach(reads, Fiber.join));

    // The cleanup read found the worktree before the close, so the close checks no branch.
    expect(calls.slice(0, 7)).toEqual([
      { type: "acquireTerminalCleanup", repoPath: "/repo", taskIds: ["task-1"] },
      { type: "cleanupTaskSessions", repoPath: "/repo", sessionIds: ["build-1", "planner-1"] },
      { type: "removeWorktree", repoPath: "/repo", worktreePath, force: false },
      { type: "removePathIfPresent", path: worktreePath },
      { type: "listBranches", workingDir: "/repo" },
      { type: "isAncestor", workingDir: "/repo", ancestor: "odt/task-1", descendant: "main" },
      { type: "deleteLocalBranch", repoPath: "/repo", branch: "odt/task-1", force: false },
    ]);
    // The scope end releases the terminals and the worktree lock in any order.
    expect(calls.slice(7)).toHaveLength(2);
    expect(calls.slice(7)).toEqual(
      expect.arrayContaining([{ type: "worktreeRead" }, { type: "releaseTerminalCleanup" }]),
    );
  });

  test("requires the activity guard before it removes the worktree of a task with sessions", async () => {
    const calls: unknown[] = [];
    const worktreePath = "/worktrees/repo/task-1";

    await expect(
      Effect.runPromise(
        Effect.scoped(
          cleanupMergedTaskState(
            {
              ...noRemovalScriptServices,
              gitPort: createDirectMergeGitPort({
                calls,
                currentBranches: { [worktreePath]: { name: "odt/task-1", detached: false } },
              }),
              settingsConfig: createBuildSettingsConfig(new Set(["/repo", worktreePath])),
              taskWorktreeService: createDirectMergeTaskWorktreeService(worktreePath),
              taskSessionLifecycleCoordinator: createTaskSessionLifecycleCoordinator(),
              terminalService: createTerminalCleanupService(calls),
              worktreeOwners: noWorktreeOwners,
              worktreeFiles: createBuildStartWorktreeFiles(calls),
            },
            taskStoreWithTasks([task()], {
              "task-1": [createAgentSessionRecord({ workingDirectory: worktreePath })],
            }),
            "/repo",
            "task-1",
            "odt/task-1",
            "main",
            {
              removeWorktree: true,
              cleanupTarget: "/worktrees/repo/task-1",
              beforeWorktreeRemoval: [],
            },
            "repo",
          ),
        ),
      ),
    ).rejects.toThrow("Merged task cleanup requires runtime session activity checks");

    expect(calls).not.toContainEqual(expect.objectContaining({ type: "removeWorktree" }));
  });

  test("does not remove the repository root when cleanup target normalizes to repo path", async () => {
    const calls: unknown[] = [];

    await Effect.runPromise(
      Effect.scoped(
        cleanupMergedTaskState(
          {
            ...noRemovalScriptServices,
            gitPort: createDirectMergeGitPort({
              calls,
              canonicalPaths: {
                "/repo/./task/..": "/repo",
              },
              currentBranches: {
                "/repo/./task/..": { name: "odt/task-1", detached: false },
              },
              branches: {
                "/repo": [{ name: "odt/task-1", isCurrent: false, isRemote: false }],
              },
            }),
            settingsConfig: createBuildSettingsConfig(new Set(["/repo", "/repo/./task/.."])),
            taskWorktreeService: createDirectMergeTaskWorktreeService("/repo/./task/.."),
            taskSessionLifecycleCoordinator: createTaskSessionLifecycleCoordinator(),
            terminalService: createTerminalCleanupService(calls),
            worktreeOwners: noWorktreeOwners,
            worktreeFiles: createBuildStartWorktreeFiles(calls),
          },
          taskStoreWithTasks([task()]),
          "/repo",
          "task-1",
          "odt/task-1",
          "main",
          {
            removeWorktree: true,
            cleanupTarget: "/worktrees/repo/task-1",
            beforeWorktreeRemoval: [],
          },
          "repo",
        ),
      ),
    );

    expect(calls).not.toContainEqual(
      expect.objectContaining({ type: "removeWorktree", worktreePath: "/repo/./task/.." }),
    );
    expect(calls).toContainEqual({
      type: "deleteLocalBranch",
      repoPath: "/repo",
      branch: "odt/task-1",
      force: false,
    });
  });

  test("rejects a task worktree symlink alias before calling Git", async () => {
    const calls: unknown[] = [];
    const symlinkPath = "/worktrees/repo/task-1";
    const targetPath = "/worktrees/repo/task-target";
    const settingsConfig = {
      ...createBuildSettingsConfig(new Set(["/repo", symlinkPath, targetPath])),
      canonicalizePath: (path: string) => Effect.succeed(path === symlinkPath ? targetPath : path),
    };
    const taskWorktreeService = createTaskWorktreeService({
      settingsConfig,
      workspaceSettingsService: createBuildWorkspaceSettingsService({
        workspaceId: "repo",
        repoPath: "/repo",
        hooks: emptyHooks,
      }),
    });

    await expect(
      Effect.runPromise(
        Effect.scoped(
          cleanupMergedTaskState(
            {
              ...noRemovalScriptServices,
              gitPort: createDirectMergeGitPort({
                calls,
                canonicalPaths: {
                  [symlinkPath]: targetPath,
                },
                currentBranches: {
                  [symlinkPath]: { name: "odt/task-1", detached: false },
                  [targetPath]: { name: "odt/task-1", detached: false },
                },
              }),
              settingsConfig,
              taskWorktreeService,
              taskSessionLifecycleCoordinator: createTaskSessionLifecycleCoordinator(),
              terminalService: createTerminalCleanupService(calls),
              worktreeOwners: noWorktreeOwners,
              worktreeFiles: {
                ...createBuildStartWorktreeFiles(calls),
                resolvePathWithinRoot: (_root, candidate) =>
                  Effect.succeed({
                    canonicalPath: targetPath,
                    cleanupPath: candidate,
                    isSymlink: candidate === symlinkPath,
                    kind: "descendant",
                  }),
              },
            },
            taskStoreWithTasks([task()]),
            "/repo",
            "task-1",
            "odt/task-1",
            "main",
            {
              removeWorktree: true,
              cleanupTarget: "/worktrees/repo/task-1",
              beforeWorktreeRemoval: [],
            },
            "repo",
          ),
        ),
      ),
    ).rejects.toThrow("outside managed roots");

    expect(calls).not.toContainEqual(
      expect.objectContaining({ type: "removeWorktree", worktreePath: symlinkPath }),
    );
    expect(calls).not.toContainEqual(
      expect.objectContaining({ type: "removeWorktree", worktreePath: targetPath }),
    );
  });

  test.skipIf(process.platform === "win32")(
    "removes a distinct POSIX worktree whose path contains a backslash",
    async () => {
      const calls: unknown[] = [];
      const repoPath = "/repo/a/b";
      const worktreePath = String.raw`/repo/a\b`;
      const existingPaths = new Set([repoPath, worktreePath]);
      const baseGitPort = createDirectMergeGitPort({
        calls,
        currentBranches: {
          [worktreePath]: { name: "odt/task-1", detached: false },
        },
        branches: {
          [repoPath]: [{ name: "odt/task-1", isCurrent: false, isRemote: false }],
        },
      });

      await Effect.runPromise(
        Effect.scoped(
          cleanupMergedTaskState(
            {
              ...noRemovalScriptServices,
              workspaceSettingsService: createBuildWorkspaceSettingsService({
                workspaceId: "repo",
                repoPath,
                hooks: emptyHooks,
              }),
              gitPort: extendGitPort(baseGitPort, {
                removeWorktree(repoPath, targetWorktreePath, force) {
                  return baseGitPort.removeWorktree(repoPath, targetWorktreePath, force).pipe(
                    Effect.tap(() =>
                      Effect.sync(() => {
                        existingPaths.delete(targetWorktreePath);
                      }),
                    ),
                  );
                },
              }),
              settingsConfig: createBuildSettingsConfig(existingPaths, repoPath),
              taskWorktreeService: createDirectMergeTaskWorktreeService(worktreePath),
              taskSessionLifecycleCoordinator: createTaskSessionLifecycleCoordinator(),
              terminalService: createTerminalCleanupService(calls),
              worktreeOwners: noWorktreeOwners,
              worktreeFiles: createBuildStartWorktreeFiles(calls),
            },
            taskStoreWithTasks([task()]),
            repoPath,
            "task-1",
            "odt/task-1",
            "main",
            {
              removeWorktree: true,
              cleanupTarget: worktreePath,
              beforeWorktreeRemoval: [],
            },
            "repo",
          ),
        ),
      );

      expect(calls).toContainEqual({
        type: "removeWorktree",
        repoPath,
        worktreePath,
        force: false,
      });
    },
  );

  test("propagates worktree removal failures before deleting the branch", async () => {
    const calls: unknown[] = [];

    await expect(
      Effect.runPromise(
        Effect.scoped(
          cleanupMergedTaskState(
            {
              ...noRemovalScriptServices,
              gitPort: createDirectMergeGitPort({
                calls,
                currentBranches: {
                  "/worktrees/repo/task-1": { name: "odt/task-1", detached: false },
                },
                branches: {
                  "/repo": [{ name: "odt/task-1", isCurrent: false, isRemote: false }],
                },
                removeWorktreeErrors: {
                  "/repo|/worktrees/repo/task-1|false": new Error("git worktree remove failed"),
                },
              }),
              settingsConfig: createBuildSettingsConfig(
                new Set(["/repo", "/worktrees/repo/task-1"]),
              ),
              taskWorktreeService: createDirectMergeTaskWorktreeService("/worktrees/repo/task-1"),
              taskSessionLifecycleCoordinator: createTaskSessionLifecycleCoordinator(),
              terminalService: createTerminalCleanupService(calls),
              worktreeOwners: noWorktreeOwners,
              worktreeFiles: createBuildStartWorktreeFiles(calls),
            },
            taskStoreWithTasks([task()]),
            "/repo",
            "task-1",
            "odt/task-1",
            "main",
            {
              removeWorktree: true,
              cleanupTarget: "/worktrees/repo/task-1",
              beforeWorktreeRemoval: [],
            },
            "repo",
          ),
        ),
      ),
    ).rejects.toThrow("git worktree remove failed");

    expect(calls).not.toContainEqual(
      expect.objectContaining({ type: "deleteLocalBranch", branch: "odt/task-1" }),
    );
  });
});
