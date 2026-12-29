import { repoConfigFixture } from "../../test-support/repo-config-fixture";
import { blockSharedSettings } from "../../test-support/repo-settings-test-doubles";
import { SHARED_SETTING_NAMES, type SharedSettingName } from "@openducktor/contracts";
import { localRepoSettingsRead } from "../workspaces/shared-repo-settings-reads";
import { builtinTaskWorkflows } from "../../test-support/task-workflows";
import { describe, expect, mock, test } from "bun:test";
import type {
  AgentSessionRecord,
  GitBranch,
  TaskCard,
  TaskMetadataPayload,
} from "@openducktor/contracts";
import { Deferred, Effect } from "effect";
import { HostOperationError } from "../../effect/host-errors";
import type { MachineGitPort } from "../../ports/git-port";
import type { TaskActivityGuardPort } from "../../ports/task-activity-guard-port";
import type { TaskStorePort } from "../../ports/task-repository-ports";
import type { MachineWorktreeFilePort } from "../../ports/worktree-file-port";
import type { TaskWorktreeOwnerReader } from "../../ports/task-worktree-owner-port";
import {
  createFilesystemPortTestDouble,
  createGitPortTestDouble,
  createSettingsConfigTestDouble,
  createWorkspaceSettingsServiceTestDouble,
  createWorktreeFilePortTestDouble,
  noTaskSessionsGuard,
  noWorktreeOwners,
} from "../../test-support/service-test-doubles";
import { createTaskStoreTestDouble } from "../../test-support/task-store-test-double";
import { TerminalServiceError } from "../terminals/terminal-service";
import type { WorkspaceSettingsService } from "../workspaces/workspace-settings-service";
import {
  type CreateTaskServiceInput,
  createTaskService as createProductionTaskService,
  createTaskServiceWithMutationProgress,
} from "../../test-support/test-task-service";
import { createEventPublishingTaskService } from "./event-publishing-task-service";
import {
  createEventBus,
  createTaskSyncServiceForTest,
} from "./sync/task-sync-service.test-support";
import {
  createTaskSessionLifecycleCoordinator,
  createWorktreeGates,
} from "./worktrees/task-session-lifecycle-coordinator";
import { createAgentSessionRecord, pullRequest, task } from "./test-support/task-workflow-harness";
import { TEST_RUNNER_ID } from "../../test-support/runner-id";

const run = <A>(effect: Effect.Effect<A, unknown>): Promise<A> => Effect.runPromise(effect);

const createTaskService = (input: Omit<CreateTaskServiceInput, "taskWorkflows">) =>
  createProductionTaskService({
    taskWorkflows: builtinTaskWorkflows,
    workspaceSettingsService: createWorkspaceSettingsService(),
    worktreeOwners: noWorktreeOwners,
    terminalService: {
      acquireTaskCleanup: () => Effect.succeed({ closedTerminalIds: [] }),
    },
    ...input,
  });

const closeInput = { workspaceId: "workspace-1", taskId: "task-1", removeWorktree: true };

const repoConfig = repoConfigFixture({
  workspaceId: "workspace-1",
  workspaceName: "Workspace",
  checkouts: [
    {
      runnerId: TEST_RUNNER_ID,
      checkout: { repoPath: "/repo", worktreeBasePath: "/worktrees/repo" },
    },
  ],
});

const createMetadata = (agentSessions: AgentSessionRecord[] = []): TaskMetadataPayload => ({
  artifacts: {
    spec: { markdown: "spec", updatedAt: "2026-05-10T10:00:00.000Z" },
    plan: { markdown: "plan", updatedAt: "2026-05-10T10:00:00.000Z" },
    qaReport: {
      markdown: "qa",
      verdict: "approved",
      updatedAt: "2026-05-10T10:00:00.000Z",
    },
  },
  agentSessions,
});

const createTaskStore = (
  tasks: ReturnType<typeof task>[],
  calls: string[] = [],
  sessionsByTaskId: Record<string, AgentSessionRecord[]> = {},
): TaskStorePort =>
  createTaskStoreTestDouble({
    listTasks: () => Effect.succeed(tasks),
    getTaskMetadata: (input: { taskId: string }) =>
      Effect.succeed(createMetadata(sessionsByTaskId[input.taskId] ?? [])),
    transitionTask: (input: { taskId: string; status: TaskCard["status"] }) => {
      const { taskId, status } = input;
      calls.push(`transition:${taskId}:${status}`);
      const current = tasks.find((entry) => entry.id === taskId);
      if (!current) {
        throw new Error(`Missing task ${taskId}`);
      }
      const updated = { ...current, status, updatedAt: "2026-05-10T12:00:00.000Z" };
      return Effect.succeed(updated);
    },
  });

/** The paths and the path checks of a machine with `existingPaths`. */
const createPathPorts = (existingPaths = new Set<string>()) => ({
  settingsConfig: createSettingsConfigTestDouble({}),
  paths: {
    defaultWorktreeBasePath: () => "/worktrees/repo",
    defaultRepoWorktreeBasePath: () => "/worktrees/repo",
    resolveConfiguredPath: (path: string) => path,
    join: (...paths: string[]) => paths.join("/"),
  },
  filesystem: createFilesystemPortTestDouble({
    canonicalize: (path: string) => Effect.succeed(path),
    exists: (path: string) => Effect.succeed(existingPaths.has(path)),
    join: (...paths: string[]) => paths.join("/"),
  }),
});

const createWorkspaceSettingsService = (
  blockedNames: readonly SharedSettingName[] = [],
): WorkspaceSettingsService =>
  createWorkspaceSettingsServiceTestDouble({
    readRepoSettings: () => {
      const read = localRepoSettingsRead(repoConfig);
      if (blockedNames.length === 0) return Effect.succeed(read);
      return Effect.succeed(blockSharedSettings(read, [...blockedNames]));
    },
  });

const createWorktreeFiles = (calls: string[] = []): MachineWorktreeFilePort =>
  createWorktreeFilePortTestDouble({
    resolveWorktreePath: (_repoPath: string, worktreePath: string) => worktreePath,
    resolvePathWithinRoot: (root: string, candidate: string) =>
      Effect.succeed({
        canonicalPath: candidate,
        cleanupPath: candidate,
        isSymlink: false,
        kind:
          candidate !== root && candidate.startsWith(`${root}/`)
            ? ("descendant" as const)
            : ("outside" as const),
      }),
    pathIsWithinRoot: (root: string, candidate: string) =>
      Effect.succeed(candidate === root || candidate.startsWith(`${root}/`)),
    removePathIfPresent: (path: string) => {
      calls.push(`remove-path:${path}`);
      return Effect.succeed(undefined);
    },
  });

const createGitPort = (input: {
  calls?: string[];
  branches?: GitBranch[];
  deleteBranchFails?: boolean;
  registered?: boolean;
}): MachineGitPort =>
  createGitPortTestDouble({
    canonicalizePath: (path: string) => Effect.succeed(path),
    isGitRepository: () => Effect.succeed(true),
    readCheckout: (path: string) => Effect.succeed({ root: path, commonDirectory: "/shared/.git" }),
    isRegisteredWorktree: () => Effect.succeed(input.registered ?? true),
    listBranches: () => Effect.succeed(input.branches ?? []),
    removeWorktree: (_repoPath: string, worktreePath: string) => {
      input.calls?.push(`remove-worktree:${worktreePath}`);
      return Effect.succeed(undefined);
    },
    deleteLocalBranch: (_repoPath: string, branchName: string) => {
      input.calls?.push(`delete-branch:${branchName}`);
      if (input.deleteBranchFails) {
        return Effect.fail(
          new HostOperationError({
            operation: "git.delete_branch",
            message: `Cannot delete ${branchName}`,
          }),
        );
      }
      return Effect.succeed(undefined);
    },
  });

describe("TaskService.closeTask", () => {
  test("closes an open task without local cleanup and preserves returned metadata", async () => {
    const calls: string[] = [];
    const service = createTaskService({
      taskStore: createTaskStore(
        [
          task({
            artifactSummary: { ...task().artifactSummary, spec: { present: true } },
            pullRequest: pullRequest(),
          }),
        ],
        calls,
      ),
      gitPort: createGitPort({ calls }),
      ...createPathPorts(),
      worktreeFiles: createWorktreeFiles(calls),
    });

    const closed = await run(service.closeTask(closeInput));

    expect(closed.status).toBe("closed");
    expect(closed.availableActions).not.toContain("close_task");
    expect(closed.artifactSummary.spec?.present).toBe(true);
    expect(closed.pullRequest?.number).toBe(12);
    expect(calls).toEqual(["transition:task-1:closed"]);
  });

  test("a close that keeps the worktree needs no shared setting", async () => {
    const calls: string[] = [];
    const service = createTaskService({
      taskStore: createTaskStore([task()], calls),
      gitPort: createGitPort({ calls }),
      ...createPathPorts(),
      workspaceSettingsService: createWorkspaceSettingsService(SHARED_SETTING_NAMES),
      worktreeFiles: createWorktreeFiles(calls),
    });
    const scope = { workspaceId: "workspace-1", repoPath: "/repo", taskId: "task-1" };
    await expect(run(service.closeTask({ ...scope, removeWorktree: true }))).rejects.toThrow(
      ".openducktor.json is not valid JSON.",
    );
    expect((await run(service.closeTask({ ...scope, removeWorktree: false }))).status).toBe(
      "closed",
    );
  });

  test("a removal with a saved task target does not need the shared default target", async () => {
    const calls: string[] = [];
    const service = createTaskService({
      taskStore: createTaskStore(
        [task({ targetBranch: { remote: "origin", branch: "main" } })],
        calls,
      ),
      gitPort: createGitPort({ calls }),
      ...createPathPorts(),
      // Local overrides cover the prefix and the cleanup commands, so only the default target
      // stays blocked.
      workspaceSettingsService: createWorkspaceSettingsService(["defaultTargetBranch"]),
      worktreeFiles: createWorktreeFiles(calls),
    });
    const closed = await run(service.closeTask(closeInput));
    expect(closed.status).toBe("closed");
  });

  test("returns an already closed task without requiring cleanup dependencies", async () => {
    const calls: string[] = [];
    const service = createProductionTaskService({
      taskWorkflows: builtinTaskWorkflows,
      taskStore: createTaskStore([task({ status: "closed" })], calls),
    });

    const closed = await run(service.closeTask(closeInput));

    expect(closed.status).toBe("closed");
    expect(calls).toEqual([]);
  });

  test("removes task worktree, deletes related branch, then closes", async () => {
    const calls: string[] = [];
    const service = createTaskService({
      taskStore: createTaskStore([task()], calls),
      gitPort: createGitPort({
        calls,
        branches: [
          {
            name: "odt/task-1",
            isCurrent: false,
            isRemote: false,
            worktreePath: "/worktrees/repo/task-1",
          },
        ],
      }),
      ...createPathPorts(new Set(["/worktrees/repo/task-1"])),
      worktreeFiles: createWorktreeFiles(calls),
    });

    await run(service.closeTask(closeInput));

    expect(calls).toEqual([
      "remove-worktree:/worktrees/repo/task-1",
      "remove-path:/worktrees/repo/task-1",
      "delete-branch:odt/task-1",
      "transition:task-1:closed",
    ]);
  });

  test.each(["succeeds", "fails"] as const)(
    "changes another task while the worktree removal runs, then %s",
    async (outcome) => {
      const calls: string[] = [];
      const removing = Deferred.makeUnsafe<void>();
      const finish = Deferred.makeUnsafe<void>();
      const taskStore = createTaskStore([task(), task({ id: "task-2" })], calls);
      const service = createEventPublishingTaskService({
        taskService: createTaskServiceWithMutationProgress({
          taskWorkflows: builtinTaskWorkflows,
          workspaceSettingsService: createWorkspaceSettingsService(),
          worktreeOwners: noWorktreeOwners,
          taskStore: {
            ...taskStore,
            updateTask: ({ taskId }) =>
              Effect.sync(() => {
                calls.push(`update:${taskId}`);
                return task({ id: taskId });
              }),
          },
          gitPort: {
            ...createGitPort({ calls }),
            removeWorktree: () =>
              Deferred.succeed(removing, undefined).pipe(
                Effect.andThen(Deferred.await(finish)),
                Effect.andThen(
                  outcome === "succeeds"
                    ? Effect.sync(() => void calls.push("remove-worktree"))
                    : Effect.fail(
                        new HostOperationError({
                          operation: "git.remove_worktree",
                          message: "A process holds a file.",
                        }),
                      ),
                ),
              ),
          },
          ...createPathPorts(new Set(["/worktrees/repo/task-1"])),
          terminalService: {
            acquireTaskCleanup: () => Effect.succeed({ closedTerminalIds: [] }),
          },
          worktreeFiles: createWorktreeFiles(),
        }),
        taskSyncService: createTaskSyncServiceForTest({
          eventBus: createEventBus().eventBus,
          taskService: {
            repoPullRequestSyncDetailed: () => Effect.die("Unexpected pull request sync"),
          },
          workspaceSettingsService: { listWorkspaces: () => Effect.succeed([]) },
        }),
      });
      const scope = { workspaceId: "workspace-1" };
      const closing = run(
        Effect.result(service.closeTask({ ...scope, taskId: "task-1", removeWorktree: true })),
      );
      await run(Deferred.await(removing));
      const ownUpdate = run(
        service.updateTask({ ...scope, taskId: "task-1", patch: { title: "Closing task" } }),
      );
      await run(service.updateTask({ ...scope, taskId: "task-2", patch: { title: "Other task" } }));
      expect(calls).toEqual(["update:task-2"]);

      await run(Deferred.succeed(finish, undefined));
      const result = await closing;
      await ownUpdate;

      if (outcome === "succeeds") {
        expect(result).toMatchObject({ _tag: "Success", success: { status: "closed" } });
        expect(calls).toEqual([
          "update:task-2",
          "remove-worktree",
          "transition:task-1:closed",
          "update:task-1",
        ]);
      } else {
        expect(result).toMatchObject({
          _tag: "Failure",
          failure: { message: "A process holds a file." },
        });
        expect(calls).toEqual(["update:task-2", "update:task-1"]);
      }
    },
  );

  test("keeps the task open while others still need its worktree", async () => {
    const calls: string[] = [];
    const readOwners = mock((_input: Parameters<TaskWorktreeOwnerReader["readOwners"]>[0]) =>
      Effect.succeed({
        historyReadErrors: [],
        owners: {
          checkoutWorkspaces: ["Other"],
          tasks: [{ workspaceId: "repo", taskId: "task-2", title: "Other task" }],
          chats: [{ workspaceId: "repo", sessionId: "chat-1", title: "Hi" }],
          historyChats: [],
        },
      }),
    );
    const service = createTaskService({
      taskStore: createTaskStore([task()], calls),
      gitPort: createGitPort({
        calls,
        branches: [
          {
            name: "odt/task-1",
            isCurrent: false,
            isRemote: false,
            worktreePath: "/worktrees/repo/task-1",
          },
        ],
      }),
      ...createPathPorts(new Set(["/worktrees/repo/task-1"])),
      worktreeOwners: { readOwners },
      worktreeFiles: createWorktreeFiles(calls),
    });

    await expect(run(service.closeTask(closeInput))).rejects.toThrow(
      "Cannot close task task-1 because others still need its worktree. Workspaces use a removed worktree as their repository checkout: Other. Remove these workspaces first. Open tasks use a removed worktree: Other task (task-2). Close these tasks first. Saved sessions work in a removed worktree: “Hi”. Archive these sessions first.",
    );
    // A confirmed close warns about native history in its confirmation, so it does not read it.
    expect(readOwners).toHaveBeenCalledWith({
      workspaceId: "workspace-1",
      repoPath: "/repo",
      taskIds: ["task-1"],
      worktreePaths: ["/worktrees/repo/task-1"],
      history: "none",
    });
    expect(calls).toEqual([]);
  });

  test("keeps the task worktree and branch when the close keeps the worktree", async () => {
    const calls: string[] = [];
    const service = createTaskService({
      taskStore: createTaskStore([task()], calls),
      gitPort: createGitPort({
        calls,
        branches: [
          {
            name: "odt/task-1",
            isCurrent: false,
            isRemote: false,
            worktreePath: "/worktrees/repo/task-1",
          },
        ],
      }),
      ...createPathPorts(new Set(["/worktrees/repo/task-1"])),
      worktreeFiles: createWorktreeFiles(calls),
      terminalService: {
        acquireTaskCleanup: () =>
          Effect.sync(() => {
            calls.push("stop-terminals");
            return { closedTerminalIds: [] };
          }),
      },
    });

    const closed = await run(service.closeTask({ ...closeInput, removeWorktree: false }));

    expect(closed.status).toBe("closed");
    expect(calls).toEqual(["stop-terminals", "transition:task-1:closed"]);
  });

  test("rejects task worktrees that resolve to the repository root before cleanup", async () => {
    const calls: string[] = [];
    const service = createTaskService({
      taskStore: createTaskStore([task()], calls),
      gitPort: createGitPort({ calls }),
      // The task worktree is a link to the repository checkout.
      ...createPathPorts(new Set(["/repo", "/worktrees/repo/task-1"])),
      filesystem: {
        ...createPathPorts(new Set(["/repo", "/worktrees/repo/task-1"])).filesystem,
        canonicalize: (path: string) =>
          Effect.succeed(path === "/worktrees/repo/task-1" ? "/repo" : path),
      },
      worktreeFiles: createWorktreeFiles(calls),
    });

    await expect(run(service.closeTask(closeInput))).rejects.toThrow(
      "The worktree path of task task-1 is the repository root.",
    );
    expect(calls).toEqual([]);
  });

  test("skips repo-root implementation session directories while closing", async () => {
    const calls: string[] = [];
    const buildSession = createAgentSessionRecord();
    const activityGuard: TaskActivityGuardPort = {
      ...noTaskSessionsGuard,
      cleanupTaskSessions: () => Effect.succeed({ stoppedSessionCount: 0 }),
    };
    const service = createTaskService({
      taskStore: createTaskStore([task()], calls, { "task-1": [buildSession] }),
      taskActivityGuard: activityGuard,
      gitPort: createGitPort({ calls }),
      ...createPathPorts(new Set(["/repo"])),
      worktreeFiles: createWorktreeFiles(calls),
    });

    const closed = await run(service.closeTask(closeInput));

    expect(closed.status).toBe("closed");
    expect(calls).toEqual(["transition:task-1:closed"]);
  });

  test("deletes only the branch of the task when its worktree has another branch", async () => {
    const calls: string[] = [];
    const service = createTaskService({
      taskStore: createTaskStore([task()], calls),
      gitPort: createGitPort({
        calls,
        branches: [
          { name: "feature/other", isCurrent: false, isRemote: false },
          { name: "odt/task-1", isCurrent: false, isRemote: false },
        ],
      }),
      ...createPathPorts(new Set(["/worktrees/repo/task-1"])),
      worktreeFiles: createWorktreeFiles(calls),
    });

    await run(service.closeTask(closeInput));

    expect(calls).toEqual([
      "remove-worktree:/worktrees/repo/task-1",
      "remove-path:/worktrees/repo/task-1",
      "delete-branch:odt/task-1",
      "transition:task-1:closed",
    ]);
  });

  test("rejects cleanup when another worktree has the task branch checked out", async () => {
    const calls: string[] = [];
    const service = createTaskService({
      taskStore: createTaskStore([task()], calls),
      gitPort: createGitPort({
        calls,
        branches: [{ name: "odt/task-1", isCurrent: true, isRemote: false, worktreePath: "/repo" }],
      }),
      ...createPathPorts(new Set(["/worktrees/repo/task-1"])),
      worktreeFiles: createWorktreeFiles(calls),
    });

    await expect(run(service.closeTask(closeInput))).rejects.toThrow(
      "Cannot close task task-1 because branch odt/task-1 is checked out in worktree /repo.",
    );
    expect(calls).toEqual([]);
  });

  test("retains an unrelated repository at the canonical managed path", async () => {
    const calls: string[] = [];
    const service = createTaskService({
      taskStore: createTaskStore([task()], calls),
      gitPort: createGitPort({ calls, registered: false }),
      ...createPathPorts(new Set(["/worktrees/repo/task-1"])),
      worktreeFiles: createWorktreeFiles(calls),
    });

    await expect(run(service.closeTask(closeInput))).rejects.toThrow(
      "is not a registered worktree",
    );
    expect(calls).toEqual([]);
  });

  test("dedupes task and session worktree paths before cleanup", async () => {
    const calls: string[] = [];
    const buildSession = createAgentSessionRecord({ workingDirectory: "/worktrees/repo/task-1/" });
    const activityGuard: TaskActivityGuardPort = {
      ...noTaskSessionsGuard,
      cleanupTaskSessions: () => Effect.succeed({ stoppedSessionCount: 0 }),
    };
    const service = createTaskService({
      taskStore: createTaskStore([task()], calls, { "task-1": [buildSession] }),
      taskActivityGuard: activityGuard,
      gitPort: createGitPort({
        calls,
        branches: [{ name: "odt/task-1", isCurrent: false, isRemote: false }],
      }),
      ...createPathPorts(new Set(["/worktrees/repo/task-1"])),
      worktreeFiles: createWorktreeFiles(calls),
    });

    await run(service.closeTask(closeInput));

    expect(calls).toEqual([
      "remove-worktree:/worktrees/repo/task-1",
      "remove-path:/worktrees/repo/task-1",
      "delete-branch:odt/task-1",
      "transition:task-1:closed",
    ]);
  });

  test("reports cleanup progress when branch deletion fails after worktree removal", async () => {
    const calls: string[] = [];
    const service = createTaskService({
      taskStore: createTaskStore([task()], calls),
      gitPort: createGitPort({
        calls,
        branches: [{ name: "odt/task-1", isCurrent: false, isRemote: false }],
        deleteBranchFails: true,
      }),
      ...createPathPorts(new Set(["/worktrees/repo/task-1"])),
      worktreeFiles: createWorktreeFiles(calls),
    });

    const failure = await run(service.closeTask(closeInput)).catch((error: Error) => error);
    expect(String(failure)).toContain("Already removed worktrees: /worktrees/repo/task-1.");
    // The worktree is gone, so the error names the branch that a retry may not find.
    expect(String(failure)).toContain("Delete them with git branch -D odt/task-1.");
    expect(calls).not.toContain("transition:task-1:closed");
  });

  test("releases a session of a role that the task version no longer binds", async () => {
    const calls: string[] = [];
    const qaSession = createAgentSessionRecord({
      role: "designer",
      workingDirectory: "/worktrees/repo/task-1",
    });
    const activityGuard: TaskActivityGuardPort = {
      ...noTaskSessionsGuard,
      cleanupTaskSessions: (input) => {
        calls.push(
          `close task:${input.workspaceId}:${input.taskSessions[0]?.sessions.length ?? 0} sessions`,
        );
        return Effect.succeed({ stoppedSessionCount: 0 });
      },
    };
    const service = createTaskService({
      taskStore: createTaskStore([task()], calls, { "task-1": [qaSession] }),
      taskActivityGuard: activityGuard,
      gitPort: createGitPort({ calls }),
      ...createPathPorts(),
      worktreeFiles: createWorktreeFiles(calls),
    });

    await run(service.closeTask(closeInput));

    expect(calls[0]).toBe("close task:workspace-1:1 sessions");
  });

  test("aborts destructive cleanup when task terminal termination fails", async () => {
    const calls: string[] = [];
    const service = createTaskService({
      taskStore: createTaskStore([task()], calls),
      gitPort: createGitPort({ calls }),
      ...createPathPorts(),
      terminalService: {
        acquireTaskCleanup: ({ workspaceId, taskIds }) => {
          calls.push(`terminals:${workspaceId}:${taskIds.join(",")}`);
          return Effect.fail(
            new TerminalServiceError({
              code: "close_failed",
              operation: "close_by_task",
              message: "Failed terminal terminal-1.",
              details: { terminalIds: ["terminal-1"] },
            }),
          );
        },
      },
      worktreeFiles: createWorktreeFiles(calls),
    });

    await expect(run(service.closeTask(closeInput))).rejects.toThrow("terminal-1");
    expect(calls).toContain("terminals:workspace-1:task-1");
    expect(calls).not.toContain("transition:task-1:closed");
  });

  test("holds task terminal cleanup admission through destructive close cleanup", async () => {
    const calls: string[] = [];
    const service = createTaskService({
      taskStore: createTaskStore([task()], calls),
      gitPort: createGitPort({ calls }),
      ...createPathPorts(),
      terminalService: {
        acquireTaskCleanup: ({ workspaceId, taskIds }) =>
          Effect.acquireRelease(
            Effect.sync(() => calls.push(`terminals:acquire:${workspaceId}:${taskIds.join(",")}`)),
            () => Effect.sync(() => calls.push("terminals:release")),
          ).pipe(Effect.as({ closedTerminalIds: ["terminal-1"] })),
      },
      worktreeFiles: createWorktreeFiles(calls),
    });

    await run(service.closeTask(closeInput));

    expect(calls.indexOf("terminals:acquire:workspace-1:task-1")).toBeLessThan(
      calls.indexOf("transition:task-1:closed"),
    );
    expect(calls.indexOf("terminals:release")).toBeGreaterThan(
      calls.indexOf("transition:task-1:closed"),
    );
  });

  test("holds the task lifecycle guard while close cleanup inputs are read", async () => {
    const metadataRead = Promise.withResolvers<void>();
    const metadataReadReleased = Promise.withResolvers<void>();
    const baseTaskStore = createTaskStore([task()]);
    const taskStore = {
      ...baseTaskStore,
      getTaskMetadata: () =>
        Effect.promise(async () => {
          metadataRead.resolve();
          await metadataReadReleased.promise;
          return createMetadata();
        }),
    } satisfies TaskStorePort;
    const taskSessionLifecycleCoordinator =
      createTaskSessionLifecycleCoordinator(createWorktreeGates());
    const service = createTaskService({
      taskStore,
      gitPort: createGitPort({}),
      ...createPathPorts(),
      taskSessionLifecycleCoordinator,
      worktreeFiles: createWorktreeFiles(),
    });

    const closing = run(service.closeTask(closeInput));
    await metadataRead.promise;
    const lifecycle = await run(
      Effect.result(
        Effect.scoped(
          taskSessionLifecycleCoordinator.acquireLifecycle(
            "workspace-1",
            ["task-1"],
            "start workflow session",
          ),
        ),
      ),
    );
    metadataReadReleased.resolve();
    await closing;

    expect(lifecycle._tag).toBe("Failure");
  });

  test("guards and cleans legacy Planner worktrees", async () => {
    const calls: string[] = [];
    const specSession = createAgentSessionRecord({ role: "spec" });
    const plannerSession = createAgentSessionRecord({
      externalSessionId: "session-2",
      role: "planner",
      workingDirectory: "/worktrees/repo/planner-session",
    });
    const activityGuard: TaskActivityGuardPort = {
      ...noTaskSessionsGuard,
      cleanupTaskSessions: (input) => {
        calls.push(
          `close task:${input.taskSessions[0]?.sessions.map((session) => session.role).join(",")}`,
        );
        return Effect.succeed({ stoppedSessionCount: 0 });
      },
    };
    const service = createTaskService({
      taskStore: createTaskStore([task()], calls, {
        "task-1": [specSession, plannerSession],
      }),
      taskActivityGuard: activityGuard,
      gitPort: createGitPort({
        calls,
      }),
      ...createPathPorts(new Set(["/repo", "/worktrees/repo/planner-session"])),
      worktreeFiles: createWorktreeFiles(calls),
    });

    const closed = await run(service.closeTask(closeInput));

    expect(closed.status).toBe("closed");
    expect(calls).toEqual([
      "close task:spec,planner",
      "remove-worktree:/worktrees/repo/planner-session",
      "remove-path:/worktrees/repo/planner-session",
      "transition:task-1:closed",
    ]);
  });

  test("reports stopped live sessions in cleanup progress when a later step fails", async () => {
    const calls: string[] = [];
    const buildSession = createAgentSessionRecord({ workingDirectory: "/worktrees/repo/task-1" });
    const activityGuard: TaskActivityGuardPort = {
      ...noTaskSessionsGuard,
      cleanupTaskSessions: () => Effect.succeed({ stoppedSessionCount: 2 }),
    };
    const service = createTaskService({
      taskStore: createTaskStore([task()], calls, { "task-1": [buildSession] }),
      taskActivityGuard: activityGuard,
      gitPort: createGitPort({ calls }),
      ...createPathPorts(new Set(["/repo"])),
      terminalService: {
        acquireTaskCleanup: ({ workspaceId, taskIds }) => {
          calls.push(`terminals:${workspaceId}:${taskIds.join(",")}`);
          return Effect.fail(
            new TerminalServiceError({
              code: "close_failed",
              operation: "close_by_task",
              message: "Failed terminal terminal-1.",
              details: { terminalIds: ["terminal-1"] },
            }),
          );
        },
      },
      worktreeFiles: createWorktreeFiles(calls),
    });

    await expect(run(service.closeTask(closeInput))).rejects.toThrow(/stopped 2 sessions\./);
    expect(calls).toContain("terminals:workspace-1:task-1");
  });

  test("aborts close before destructive work when stopping live sessions fails", async () => {
    const calls: string[] = [];
    const buildSession = createAgentSessionRecord({ workingDirectory: "/worktrees/repo/task-1" });
    const activityGuard: TaskActivityGuardPort = {
      ...noTaskSessionsGuard,
      cleanupTaskSessions: () =>
        Effect.fail(
          new HostOperationError({
            operation: "runtimeTaskActivityGuard.cleanupTaskSessions",
            message: "Failed stopping live build session session-1.",
          }),
        ),
    };
    const service = createTaskService({
      taskStore: createTaskStore([task()], calls, { "task-1": [buildSession] }),
      taskActivityGuard: activityGuard,
      gitPort: createGitPort({ calls }),
      ...createPathPorts(new Set(["/repo"])),
      worktreeFiles: createWorktreeFiles(calls),
    });

    await expect(run(service.closeTask(closeInput))).rejects.toThrow(
      "Failed stopping live build session session-1.",
    );
    expect(calls.some((entry) => entry.startsWith("remove-worktree"))).toBe(false);
    expect(calls.some((entry) => entry.startsWith("terminals:"))).toBe(false);
    expect(calls).not.toContain("transition:task-1:closed");
  });
});
