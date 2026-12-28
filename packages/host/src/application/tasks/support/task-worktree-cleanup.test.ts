import { describe, expect, test } from "bun:test";
import {
  RUNTIME_DESCRIPTORS_BY_KIND,
  SHARED_SETTING_NAMES,
  type RuntimeDescriptor,
  type RuntimeSupportedScope,
} from "@openducktor/contracts";
import type { MergedCloseRemoval } from "@openducktor/contracts/runner-link";
import { specPlanBuildWorkflow } from "@openducktor/workflows";
import { Effect, Fiber } from "effect";
import type { TaskActivityGuardPort } from "../../../ports/task-activity-guard-port";
import type { TaskCleanupPort } from "../../../ports/task-cleanup-port";
import type { TaskStorePort } from "../../../ports/task-repository-ports";
import type { TaskWorktreeOwnerReader } from "../../../ports/task-worktree-owner-port";
import { repoConfigFixture } from "../../../test-support/repo-config-fixture";
import { blockSharedSettings } from "../../../test-support/repo-settings-test-doubles";
import { TEST_RUNNER_ID } from "../../../test-support/runner-id";
import { noWorktreeOwners, unexpectedEffectCall } from "../../../test-support/service-test-doubles";
import { createTaskStoreTestDouble } from "../../../test-support/task-store-test-double";
import { localRepoSettingsRead } from "../../workspaces/shared-repo-settings-reads";
import type { TaskTerminalCleanupPort } from "../task-service";
import {
  createAgentSessionRecord,
  createBuildSettingsConfig,
} from "../test-support/task-workflow-harness";
import {
  createTaskSessionLifecycleCoordinator,
  createWorktreeGates,
  type TaskSessionLifecycleCoordinator,
} from "../worktrees/task-session-lifecycle-coordinator";
import {
  cleanupMergedTaskState,
  findMergedCloseTarget,
  readMergedCloseCleanup,
  resolveRuntimeDescriptorForTaskSession,
} from "./task-worktree-cleanup";

// The server part of the cleanup of a merged close. The runner finds and removes the worktree and
// the source branch in its coarse `taskCleanup.*` steps, so these tests check the calls of the
// server to a recording task cleanup port. `task-cleanup-machine.test.ts` checks the Git calls of
// those steps.

const taskWorktree = "/worktrees/repo/task-1";
const scope = {
  workspaceId: "repo",
  repoPath: "/repo",
  taskId: "task-1",
  sourceBranch: "odt/task-1",
};

/** The task store of one task with its agent sessions. */
const taskStoreWith = (
  sessions: ReturnType<typeof createAgentSessionRecord>[] = [],
): TaskStorePort =>
  createTaskStoreTestDouble({
    getTaskMetadata: () => Effect.succeed({ artifacts: {}, agentSessions: sessions }),
  });

/** The task cleanup port of the runner. It records each call before its answer runs. */
const taskCleanupWith = (
  calls: unknown[],
  {
    findMergedCloseTarget = unexpectedEffectCall("task cleanup", "findMergedCloseTarget"),
    removeMergedCloseState = unexpectedEffectCall("task cleanup", "removeMergedCloseState"),
  }: Partial<TaskCleanupPort>,
) =>
  // SAFETY: the code under test calls only these two methods of the port.
  ({
    findMergedCloseTarget: (input) => {
      calls.push({ method: "findMergedCloseTarget", input });
      return findMergedCloseTarget(input);
    },
    removeMergedCloseState: (input) => {
      calls.push({ method: "removeMergedCloseState", input });
      return removeMergedCloseState(input);
    },
  }) as TaskCleanupPort;

const createTerminalCleanupService = (calls: unknown[]): TaskTerminalCleanupPort => ({
  acquireTaskCleanup: ({ workspaceId, taskIds }) =>
    Effect.acquireRelease(
      Effect.sync(() => {
        calls.push({ type: "acquireTerminalCleanup", workspaceId, taskIds });
        return { closedTerminalIds: [] };
      }),
      () =>
        Effect.sync(() => {
          calls.push({ type: "releaseTerminalCleanup" });
        }),
    ),
});

/** The removal that the server sends for the task worktree. */
const removal: MergedCloseRemoval = {
  workspaceId: "repo",
  repoPath: "/repo",
  worktreePath: taskWorktree,
  beforeWorktreeRemoval: [],
  sourceBranch: "odt/task-1",
  targetBranch: "main",
};

/** Cleans up the merged close of task-1 that removes the task worktree. */
const cleanUp = ({
  calls,
  taskStore = taskStoreWith(),
  taskActivityGuard,
  worktreeOwners = noWorktreeOwners,
  coordinator = createTaskSessionLifecycleCoordinator(createWorktreeGates()),
  mergedHeadOid = "merged-head",
  includedHead = "merged-head",
}: {
  calls: unknown[];
  taskStore?: TaskStorePort;
  taskActivityGuard?: TaskActivityGuardPort;
  worktreeOwners?: TaskWorktreeOwnerReader;
  coordinator?: TaskSessionLifecycleCoordinator;
  mergedHeadOid?: string | null;
  /** The commit that has every commit of the task branch. */
  includedHead?: string;
}) =>
  Effect.scoped(
    cleanupMergedTaskState(
      {
        gitPort: {
          isBranchIncluded: (_repo, _branch, commit) => Effect.succeed(commit === includedHead),
        },
        settingsConfig: createBuildSettingsConfig(),
        taskActivityGuard,
        taskSessionLifecycleCoordinator: coordinator,
        terminalService: createTerminalCleanupService(calls),
        worktreeOwners,
        taskCleanup: taskCleanupWith(calls, { removeMergedCloseState: () => Effect.void }),
        taskStore,
      },
      {
        workspaceId: "repo",
        repoPath: "/repo",
        taskId: "task-1",
        sourceBranch: "odt/task-1",
        targetBranch: "main",
        mergedHeadOid,
        cleanup: {
          removeWorktree: true,
          cleanupTarget: taskWorktree,
          beforeWorktreeRemoval: [],
        },
      },
    ),
  );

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

  test("asks the runner for the target of the task with every session, newest first", async () => {
    const calls: unknown[] = [];
    const taskCleanup = taskCleanupWith(calls, {
      findMergedCloseTarget: () => Effect.succeed({ cleanupTarget: null, removesTarget: false }),
    });

    await Effect.runPromise(
      findMergedCloseTarget(
        { taskCleanup },
        taskStoreWith([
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
        ]),
        scope,
        repoConfigFixture({
          workspaceId: "repo",
          checkouts: [{ runnerId: TEST_RUNNER_ID, checkout: { repoPath: "/repo" } }],
        }),
      ),
    );

    expect(calls).toEqual([
      {
        method: "findMergedCloseTarget",
        input: {
          workspaceId: "repo",
          taskId: "task-1",
          repoPath: "/repo",
          checkoutRepoPath: "/repo",
          sessionDirectories: ["/worktrees/repo/editor", "/worktrees/repo/writer"],
          sourceBranch: "odt/task-1",
        },
      },
    ]);
  });

  test.each([
    ["removes", true, "Failure"],
    ["keeps", false, "Success"],
  ] as const)(
    "a broken shared settings file fails the cleanup read of a merged close only when it %s a worktree",
    async (_name, removesTarget, outcome) => {
      const taskCleanup = taskCleanupWith([], {
        findMergedCloseTarget: () => Effect.succeed({ cleanupTarget: taskWorktree, removesTarget }),
      });
      const services = { settingsConfig: createBuildSettingsConfig(), taskCleanup };
      const saved = localRepoSettingsRead(repoConfigFixture({ workspaceId: "repo" }));
      const brokenSettings = blockSharedSettings(saved, [...SHARED_SETTING_NAMES]);
      const store = taskStoreWith();

      const removal = await Effect.runPromise(
        Effect.result(readMergedCloseCleanup(services, store, scope, true, brokenSettings)),
      );

      expect(removal._tag).toBe(outcome);
      // A close that keeps the worktree runs no command, so it needs no shared setting.
      expect(
        await Effect.runPromise(
          readMergedCloseCleanup(services, store, scope, false, brokenSettings),
        ),
      ).toEqual({
        removeWorktree: false,
        cleanupTarget: null,
        beforeWorktreeRemoval: [],
      });
    },
  );

  test("keeps the worktree of a merged task when a Claude chat keeps its native history there", async () => {
    const calls: unknown[] = [];
    const reads: unknown[] = [];

    const failure = await Effect.runPromise(
      Effect.flip(
        cleanUp({
          calls,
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
        }),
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
        worktreePaths: [taskWorktree],
        history: "required",
      },
    ]);
    expect(calls).toEqual([]);
  });

  test("releases the task sessions under the worktree lock before it removes the worktree", async () => {
    const calls: unknown[] = [];
    const coordinator = createTaskSessionLifecycleCoordinator(createWorktreeGates());
    const reads: Fiber.Fiber<number>[] = [];
    const taskActivityGuard: TaskActivityGuardPort = {
      countLiveSessions: () => Effect.die(new Error("unexpected live session count")),
      ensureNoUnresolvedHandoff: () => Effect.void,
      cleanupTaskSessions: (input) =>
        Effect.sync(() => {
          calls.push({
            type: "cleanupTaskSessions",
            workspaceId: input.workspaceId,
            sessionIds: input.taskSessions.flatMap((entry) =>
              entry.sessions.map((session) => session.externalSessionId),
            ),
          });
          // A runtime read of the worktree must wait until the cleanup releases it.
          reads.push(
            Effect.runFork(
              coordinator.runWorktreeRead(
                taskWorktree,
                Effect.sync(() => calls.push({ type: "worktreeRead" })),
              ),
            ),
          );
          return { stoppedSessionCount: 0 };
        }),
    };

    await Effect.runPromise(
      cleanUp({
        calls,
        coordinator,
        taskActivityGuard,
        taskStore: taskStoreWith([
          createAgentSessionRecord({
            externalSessionId: "build-1",
            workingDirectory: taskWorktree,
          }),
          createAgentSessionRecord({
            externalSessionId: "planner-1",
            role: "planner",
            workingDirectory: taskWorktree,
          }),
        ]),
      }),
    );
    expect(reads).toHaveLength(1);
    await Effect.runPromise(Effect.forEach(reads, Fiber.join));

    expect(calls.slice(0, 3)).toEqual([
      { type: "acquireTerminalCleanup", workspaceId: "repo", taskIds: ["task-1"] },
      { type: "cleanupTaskSessions", workspaceId: "repo", sessionIds: ["build-1", "planner-1"] },
      { method: "removeMergedCloseState", input: removal },
    ]);
    // The scope end releases the terminals and the worktree lock in any order.
    expect(calls.slice(3)).toHaveLength(2);
    expect(calls.slice(3)).toEqual(
      expect.arrayContaining([{ type: "worktreeRead" }, { type: "releaseTerminalCleanup" }]),
    );
  });

  test.each([
    ["has a commit that the pull request does not have", { includedHead: "local-commit" }],
    ["cannot be checked, because the merged commit is unknown", { mergedHeadOid: null }],
  ])("stops the task but keeps its worktree and branch when the branch %s", async (_case, head) => {
    const calls: unknown[] = [];

    await Effect.runPromise(cleanUp({ calls, ...head }));

    expect(calls).toContainEqual(expect.objectContaining({ type: "acquireTerminalCleanup" }));
    expect(calls).not.toContainEqual(expect.objectContaining({ method: "removeMergedCloseState" }));
  });

  test("requires the activity guard before it removes the worktree of a task with sessions", async () => {
    const calls: unknown[] = [];

    await expect(
      Effect.runPromise(
        cleanUp({
          calls,
          taskStore: taskStoreWith([createAgentSessionRecord({ workingDirectory: taskWorktree })]),
        }),
      ),
    ).rejects.toThrow("Merged task cleanup requires runtime session activity checks");

    expect(calls).not.toContainEqual(expect.objectContaining({ method: "removeMergedCloseState" }));
  });
});
