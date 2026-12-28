import { createExistingPathsFilesystemTestDouble } from "../../test-support/service-test-doubles";
import { Effect } from "effect";
import { HostOperationError } from "../../effect/host-errors";
import {
  createAgentSessionRecord,
  createBuildSettingsConfig,
  createBuildWorkspaceSettingsService,
  createDirectMergeGitPort,
  createTaskService,
  task,
  type TaskActivityGuardPort,
  type TaskStorePort,
} from "./test-support/task-workflow-harness";

type TestSession = ReturnType<typeof createAgentSessionRecord>;
type CountCall = { sessionIds: string[]; sessionRoles: string[] };

const createStopImpactTaskStore = (
  sessionsByTaskId: Record<string, TestSession[]>,
): TaskStorePort => ({
  getTask: ({ taskId }) => Effect.succeed(task({ id: taskId })),
  getTaskMetadata: ({ taskId }) =>
    Effect.succeed({ artifacts: {}, agentSessions: sessionsByTaskId[taskId] ?? [] }),
});

const makeGuard = (
  liveSessions: Set<string>,
  countCalls: CountCall[] = [],
): TaskActivityGuardPort => ({
  countLiveSessions(input) {
    return Effect.sync(() => {
      countCalls.push({
        sessionIds: input.taskSessions.flatMap((task) =>
          task.sessions.map((session) => session.externalSessionId),
        ),
        sessionRoles: [
          ...new Set(input.taskSessions.flatMap((task) => task.sessions.map((s) => s.role))),
        ],
      });
      return {
        liveSessionCount: input.taskSessions.reduce(
          (count, task) =>
            count +
            task.sessions.filter((session) => liveSessions.has(session.externalSessionId)).length,
          0,
        ),
      };
    });
  },
  ensureNoUnresolvedHandoff: () => Effect.void,
  cleanupTaskSessions() {
    return Effect.fail(new HostOperationError({ operation: "test", message: "unexpected stop" }));
  },
});

const createService = (
  sessionsByTaskId: Record<string, TestSession[]>,
  guard?: TaskActivityGuardPort,
  existingPaths = new Set(["/repo", "/worktrees/repo/task-1"]),
  /** Fails any read of the shared settings file. */
  brokenSharedFile = false,
) => {
  const settings = createBuildWorkspaceSettingsService({
    workspaceId: "repo",
    repoPath: "/repo",
    hooks: { beforeWorktreeRemoval: [] },
  });
  const input = {
    gitPort: createDirectMergeGitPort({ calls: [] }),
    settingsConfig: createBuildSettingsConfig(),
    filesystem: createExistingPathsFilesystemTestDouble(existingPaths),
    taskStore: createStopImpactTaskStore(sessionsByTaskId),
    taskWorktreeService: {
      getTaskWorktree: ({ taskId }: { taskId: string }) =>
        Effect.succeed(
          existingPaths.has(`/worktrees/repo/${taskId}`)
            ? { workingDirectory: `/worktrees/repo/${taskId}` }
            : null,
        ),
    },
    workspaceSettingsService: {
      ...settings,
      readRepoSettings: (workspace: Parameters<typeof settings.readRepoSettings>[0]) =>
        brokenSharedFile
          ? Effect.die(new Error("The preview must not read the shared settings file."))
          : settings.readRepoSettings(workspace),
    },
  };
  return createTaskService({ ...input, ...(guard && { taskActivityGuard: guard }) });
};

describe("getTaskStopImpact", () => {
  test("a close preview reads no shared setting and no worktree, because a close can keep it", async () => {
    const service = createService({}, undefined, undefined, true);
    const result = await Effect.runPromise(
      service.getTaskStopImpact({
        workspaceId: "repo",
        taskIds: ["task-1"],
        operation: "close",
      }),
    );
    expect(result).toEqual({ stoppableSessionCount: 0 });
  });

  test("previews no stoppable session without probing when tasks have no agent sessions", async () => {
    const countCalls: Array<{ sessionIds: string[]; sessionRoles: string[] }> = [];
    const service = createService({}, makeGuard(new Set(["live-1"]), countCalls));

    const result = await Effect.runPromise(
      service.getTaskStopImpact({
        workspaceId: "repo",
        taskIds: ["task-1"],
        operation: "delete",
      }),
    );

    expect(result).toEqual({ stoppableSessionCount: 0, removedWorktreeCount: 1 });
    expect(countCalls).toEqual([]);
  });

  test("reset task previews every workflow-role session including repo-root planner sessions", async () => {
    const countCalls: Array<{ sessionIds: string[]; sessionRoles: string[] }> = [];
    const guard = makeGuard(new Set(["root-planner"]), countCalls);
    const service = createService(
      {
        "task-1": [
          createAgentSessionRecord({
            externalSessionId: "root-planner",
            role: "planner",
          }),
          createAgentSessionRecord({
            externalSessionId: "idle-build",
            workingDirectory: "/worktrees/repo/task-1",
          }),
        ],
      },
      guard,
    );

    const result = await Effect.runPromise(
      service.getTaskStopImpact({
        workspaceId: "repo",
        taskIds: ["task-1"],
        operation: "reset_task",
      }),
    );

    expect(result).toEqual({ stoppableSessionCount: 1, removedWorktreeCount: 1 });
    expect(countCalls).toEqual([
      {
        sessionIds: ["root-planner", "idle-build"],
        sessionRoles: ["planner", "build"],
      },
    ]);
  });

  test("reset implementation ignores non-canonical spec and planner sessions that the host never targets", async () => {
    const countCalls: Array<{ sessionIds: string[]; sessionRoles: string[] }> = [];
    const guard = makeGuard(new Set(["root-planner", "canonical-build"]), countCalls);
    const service = createService(
      {
        "task-1": [
          createAgentSessionRecord({
            externalSessionId: "root-planner",
            role: "planner",
            workingDirectory: "/repo",
          }),
          createAgentSessionRecord({
            externalSessionId: "canonical-build",
            role: "build",
            workingDirectory: "/worktrees/repo/task-1",
          }),
        ],
      },
      guard,
    );

    const result = await Effect.runPromise(
      service.getTaskStopImpact({
        workspaceId: "repo",
        taskIds: ["task-1"],
        operation: "reset_implementation",
        eventId: "reset-implementation",
      }),
    );

    expect(result).toEqual({ stoppableSessionCount: 1 });
    expect(countCalls).toEqual([
      {
        sessionIds: ["canonical-build"],
        sessionRoles: ["build"],
      },
    ]);
  });

  test("duplicate task ids collapse to a single preview pass per task", async () => {
    const countCalls: Array<{ sessionIds: string[]; sessionRoles: string[] }> = [];
    const guard = makeGuard(new Set(["live-build"]), countCalls);
    const service = createService(
      {
        "task-1": [createAgentSessionRecord({ externalSessionId: "live-build" })],
      },
      guard,
    );

    const result = await Effect.runPromise(
      service.getTaskStopImpact({
        workspaceId: "repo",
        taskIds: ["task-1", "task-1"],
        operation: "delete",
      }),
    );

    expect(result).toEqual({ stoppableSessionCount: 1, removedWorktreeCount: 1 });
    expect(countCalls).toEqual([
      {
        sessionIds: ["live-build"],
        sessionRoles: ["build"],
      },
    ]);
  });

  test("close previews workflow-role sessions for the single task", async () => {
    const countCalls: Array<{ sessionIds: string[]; sessionRoles: string[] }> = [];
    const guard = makeGuard(new Set(["live-qa"]), countCalls);
    const service = createService(
      {
        "task-1": [
          createAgentSessionRecord({
            externalSessionId: "live-qa",
            role: "qa",
          }),
        ],
      },
      guard,
    );

    const result = await Effect.runPromise(
      service.getTaskStopImpact({
        workspaceId: "repo",
        taskIds: ["task-1"],
        operation: "close",
      }),
    );

    expect(result).toEqual({ stoppableSessionCount: 1 });
    expect(countCalls).toEqual([
      {
        sessionIds: ["live-qa"],
        sessionRoles: ["qa"],
      },
    ]);
  });

  test("counts only the task worktrees that still exist", async () => {
    const service = createService(
      {
        "task-1": [
          createAgentSessionRecord({
            externalSessionId: "approved-build",
            workingDirectory: "/worktrees/repo/task-1",
          }),
          createAgentSessionRecord({
            externalSessionId: "legacy-build",
            workingDirectory: "/worktrees/repo/legacy-build",
          }),
        ],
      },
      makeGuard(new Set()),
      // Approve removed the task worktree. The legacy worktree of an older Builder stays.
      new Set(["/repo", "/worktrees/repo/legacy-build"]),
    );

    const result = await Effect.runPromise(
      service.getTaskStopImpact({
        workspaceId: "repo",
        taskIds: ["task-1"],
        operation: "delete",
      }),
    );

    expect(result).toEqual({ stoppableSessionCount: 0, removedWorktreeCount: 1 });
  });

  test("probes no session when an implementation reset stops none", async () => {
    const service = createService({
      "task-1": [
        createAgentSessionRecord({
          externalSessionId: "root-spec",
          role: "spec",
          workingDirectory: "/repo",
        }),
      ],
    });

    const result = await Effect.runPromise(
      service.getTaskStopImpact({
        workspaceId: "repo",
        taskIds: ["task-1"],
        operation: "reset_implementation",
        eventId: "reset-implementation",
      }),
    );

    expect(result).toEqual({ stoppableSessionCount: 0 });
  });
});
