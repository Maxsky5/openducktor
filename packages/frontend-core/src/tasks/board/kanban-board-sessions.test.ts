import { TEST_RUNNER_ID } from "../../test-support/runner-fixture";
import { describe, expect, test } from "bun:test";
import {
  type AgentSessionSummary,
  toAgentSessionSummary,
} from "../../sessions/agent-sessions-store";
import {
  type AgentSessionFixtureOverrides,
  createAgentSessionFixture,
  createTaskCardFixture,
} from "../../test-support/shared-test-fixtures";
import {
  deriveActiveTaskSessionContextByTaskId,
  buildTaskActivityStateByTaskId,
  buildTaskSessionsByTaskId,
  sortTasksByActivityState,
} from "./kanban-board-sessions";

const createSession = (overrides: AgentSessionFixtureOverrides = {}): AgentSessionSummary => {
  const session = createAgentSessionFixture(
    {
      runnerId: TEST_RUNNER_ID,
      runtimeKind: "opencode",
      externalSessionId: "external-1",
      sessionAssociation: {
        kind: "workflow",
        workspaceId: "workspace-1",
        taskId: "task-1",
        role: "build",
      },

      status: "running",
      runtimeStatusMessage: null,
      startedAt: "2026-03-17T10:00:00.000Z",
      workingDirectory: "/repo",
      historyLoadState: overrides.historyLoadState ?? "not_requested",
    },
    overrides,
  );
  return toAgentSessionSummary(session);
};

describe("kanban board sessions", () => {
  test("keeps unavailable sessions visible without counting stale work as active", () => {
    const unavailable = createSession({
      statusUnavailableReason: "Update Claude Code and reconnect the runtime.",
      status: "running",
    });
    const sessionsByTask = buildTaskSessionsByTaskId([unavailable]);
    expect(sessionsByTask.get("task-1")).toMatchObject([
      { statusUnavailableReason: unavailable.statusUnavailableReason },
    ]);
    expect(deriveActiveTaskSessionContextByTaskId(sessionsByTask).size).toBe(0);
    expect(
      buildTaskActivityStateByTaskId([createTaskCardFixture()], sessionsByTask).get("task-1"),
    ).toBe("idle");

    const waiting = {
      ...unavailable,
      activityState: "waiting_input" as const,
      pendingQuestionCount: 1,
    };
    expect(
      deriveActiveTaskSessionContextByTaskId(buildTaskSessionsByTaskId([waiting])).get("task-1"),
    ).toEqual({ role: "build" });
    expect(
      buildTaskActivityStateByTaskId(
        [createTaskCardFixture()],
        buildTaskSessionsByTaskId([waiting]),
      ).get("task-1"),
    ).toBe("waiting_input");
  });

  test("derives primary context across tasks without changing task insertion order", () => {
    const base = createSession();
    const sessionsByTask = buildTaskSessionsByTaskId([
      { ...base, taskId: "unavailable", statusUnavailableReason: "Reconnect runtime." },
      { ...base, taskId: "mixed", role: "spec", statusUnavailableReason: "Reconnect runtime." },
      { ...base, taskId: "waiting", role: "qa", activityState: "waiting_input" },
      { ...base, taskId: "mixed", role: "build", externalSessionId: "active" },
      { ...base, taskId: "waiting", role: "build" },
      { ...base, taskId: "inactive", activityState: "stopped" },
      { ...base, taskId: "starting", role: "planner", activityState: "starting" },
    ]);
    const contexts = deriveActiveTaskSessionContextByTaskId(sessionsByTask);

    expect([...sessionsByTask.keys()]).toEqual(["unavailable", "mixed", "waiting", "starting"]);
    expect([...contexts]).toEqual([
      ["mixed", { role: "build" }],
      ["waiting", { role: "qa" }],
      ["starting", { role: "planner" }],
    ]);
    for (const [taskId, context] of contexts) {
      expect(sessionsByTask.get(taskId)?.[0]).toMatchObject(context);
    }
  });

  test("keeps the first input session as primary on an exact comparator tie", () => {
    const first = createSession();
    const second = { ...first, role: "qa" as const };
    for (const sessions of [
      [first, second],
      [second, first],
    ]) {
      const sessionsByTask = buildTaskSessionsByTaskId(sessions);
      expect(sessionsByTask.get("task-1")?.map((session) => session.role)).toEqual(
        sessions.map((session) => session.role),
      );
      expect(deriveActiveTaskSessionContextByTaskId(sessionsByTask).get("task-1")).toEqual({
        role: sessions[0]!.role,
      });
    }
  });

  test("buildTaskSessionsByTaskId keeps waiting-input sessions even when they are idle", () => {
    const taskSessionsByTaskId = buildTaskSessionsByTaskId([
      createSession({
        externalSessionId: "session-starting",
        status: "starting",
        startedAt: "2026-03-17T11:00:00.000Z",
      }),
      createSession({
        externalSessionId: "session-running-older",
        status: "running",
        startedAt: "2026-03-17T09:00:00.000Z",
      }),
      createSession({
        externalSessionId: "session-running-newer",
        status: "running",
        startedAt: "2026-03-17T10:00:00.000Z",
        pendingQuestions: [
          {
            requestId: "question-1",
            questions: [
              {
                header: "Approval",
                question: "Need approval",
                options: [{ label: "Approve", description: "Approve the change" }],
              },
            ],
          },
        ],
      }),
      createSession({
        externalSessionId: "session-idle",
        status: "idle",
        pendingApprovals: [
          {
            requestId: "permission-2",
            requestType: "permission_grant" as const,
            title: `Approve permission: ${"tool"}`,
            summary: `Approval request for ${"tool"}.`,
            affectedPaths: ["odt_apply_workflow_event"],
            action: { name: "tool" },
            mutation: "read_only" as const,
            supportedReplyOutcomes: [
              "approve_once" as const,
              "approve_session" as const,
              "reject" as const,
            ],
          },
        ],
      }),
    ]);

    expect(taskSessionsByTaskId.get("task-1")).toEqual([
      expect.objectContaining({
        externalSessionId: "session-running-newer",
        activityState: "waiting_input",
      }),
      expect.objectContaining({
        externalSessionId: "session-idle",
        activityState: "waiting_input",
      }),
      expect.objectContaining({
        externalSessionId: "session-running-older",
        activityState: "running",
      }),
      expect.objectContaining({
        externalSessionId: "session-starting",
        activityState: "starting",
      }),
    ]);
  });

  test("sortTasksByActivityState preserves relative order within groups", () => {
    const tasks = [
      createTaskCardFixture({ id: "task-1-waiting" }),
      createTaskCardFixture({ id: "task-2-active" }),
      createTaskCardFixture({ id: "task-3-idle" }),
      createTaskCardFixture({ id: "task-4-waiting" }),
      createTaskCardFixture({ id: "task-5-active" }),
      createTaskCardFixture({ id: "task-6-idle" }),
    ];
    const taskSessionsByTaskId = buildTaskSessionsByTaskId([
      createSession({
        sessionAssociation: {
          kind: "workflow",
          workspaceId: "workspace-1",
          taskId: "task-1-waiting",
          role: "spec",
        },
        externalSessionId: "session-1",
        pendingQuestions: [
          {
            requestId: "question-1",
            questions: [
              {
                header: "Approval",
                question: "Need approval",
                options: [{ label: "Approve", description: "Approve the change" }],
              },
            ],
          },
        ],
      }),
      createSession({
        sessionAssociation: {
          kind: "workflow",
          workspaceId: "workspace-1",
          taskId: "task-2-active",
          role: "spec",
        },
        externalSessionId: "session-2",
      }),
      createSession({
        sessionAssociation: {
          kind: "workflow",
          workspaceId: "workspace-1",
          taskId: "task-4-waiting",
          role: "spec",
        },
        externalSessionId: "session-4",
        pendingApprovals: [
          {
            requestId: "permission-1",
            requestType: "permission_grant" as const,
            title: `Approve permission: ${"tool"}`,
            summary: `Approval request for ${"tool"}.`,
            affectedPaths: ["odt_read_task"],
            action: { name: "tool" },
            mutation: "read_only" as const,
            supportedReplyOutcomes: [
              "approve_once" as const,
              "approve_session" as const,
              "reject" as const,
            ],
          },
        ],
      }),
      createSession({
        sessionAssociation: {
          kind: "workflow",
          workspaceId: "workspace-1",
          taskId: "task-5-active",
          role: "spec",
        },
        externalSessionId: "session-5",
      }),
    ]);
    const taskActivityStateByTaskId = buildTaskActivityStateByTaskId(tasks, taskSessionsByTaskId);

    const sorted = sortTasksByActivityState(tasks, taskActivityStateByTaskId);

    expect(sorted.map((t) => t.id)).toEqual([
      "task-1-waiting",
      "task-4-waiting",
      "task-2-active",
      "task-5-active",
      "task-3-idle",
      "task-6-idle",
    ]);
  });

  test("sortTasksByActivityState throws when a task is missing activity state", () => {
    const tasks = [createTaskCardFixture({ id: "task-1" })];

    expect(() => sortTasksByActivityState(tasks, new Map())).toThrow(
      "Missing Kanban task activity state for task task-1",
    );
  });

  test("buildTaskActivityStateByTaskId marks tasks as waiting input when any displayed session is waiting", () => {
    const tasks = [
      createTaskCardFixture({ id: "task-waiting" }),
      createTaskCardFixture({ id: "task-active" }),
      createTaskCardFixture({ id: "task-idle" }),
    ];
    const taskSessionsByTaskId = buildTaskSessionsByTaskId([
      createSession({
        sessionAssociation: {
          kind: "workflow",
          workspaceId: "workspace-1",
          taskId: "task-waiting",
          role: "spec",
        },
        externalSessionId: "session-waiting",
      }),
      createSession({
        sessionAssociation: {
          kind: "workflow",
          workspaceId: "workspace-1",
          taskId: "task-waiting",
          role: "spec",
        },
        externalSessionId: "session-question",
        status: "idle",
        pendingQuestions: [
          {
            requestId: "question-2",
            questions: [
              {
                header: "Question",
                question: "Need answer",
                options: [{ label: "Answer", description: "Answer the question" }],
              },
            ],
          },
        ],
      }),
      createSession({
        sessionAssociation: {
          kind: "workflow",
          workspaceId: "workspace-1",
          taskId: "task-active",
          role: "spec",
        },
        externalSessionId: "session-active",
      }),
    ]);

    const taskActivityStateByTaskId = buildTaskActivityStateByTaskId(tasks, taskSessionsByTaskId);

    expect(taskActivityStateByTaskId.get("task-waiting")).toBe("waiting_input");
    expect(taskActivityStateByTaskId.get("task-active")).toBe("active");
    expect(taskActivityStateByTaskId.get("task-idle")).toBe("idle");
  });
});
