import { describe, expect, test } from "bun:test";
import {
  createAgentSessionSummaryFixture,
  createTaskCardFixture,
  createWorkflowAssociationFixture,
} from "./agent-studio-test-utils";
import {
  resolveAgentStudioBuilderSessionsForTask,
  resolveAgentStudioSessionSelection,
} from "./agents-page-selection";

const resolveAgentStudioSelectedSessionSummary = (args: {
  sessionsForTask: Parameters<typeof resolveAgentStudioSessionSelection>[0]["sessionsForTask"];
  sessionExternalId: Parameters<typeof resolveAgentStudioSessionSelection>[0]["sessionExternalId"];
  hasExplicitRoleParam: boolean;
  roleFromQuery: Parameters<typeof resolveAgentStudioSessionSelection>[0]["roleFromQuery"];
  selectedTask: Parameters<typeof resolveAgentStudioSessionSelection>[0]["selectedTask"];
}) => {
  return resolveAgentStudioSessionSelection(args).sessionSummary;
};

const sessionSummary = (
  role: string,
  externalSessionId: string,
  overrides: Parameters<typeof createAgentSessionSummaryFixture>[0] = {},
) =>
  createAgentSessionSummaryFixture({
    externalSessionId,
    sessionAssociation: createWorkflowAssociationFixture(role),
    ...overrides,
  });

describe("agents-page-selection", () => {
  test("keeps active session unresolved when explicit session param does not belong to active task", () => {
    const plannerSession = sessionSummary("planner", "planner-1");
    const buildSession = sessionSummary("build", "build-1");

    const resolved = resolveAgentStudioSelectedSessionSummary({
      sessionsForTask: [plannerSession, buildSession],
      sessionExternalId: "session-from-other-task",
      hasExplicitRoleParam: true,
      roleFromQuery: "planner",
      selectedTask: createTaskCardFixture({ id: "task-1", status: "in_progress" }),
    });

    expect(resolved).toBeNull();
  });

  test("falls back by role when no explicit session param is present", () => {
    const plannerSession = sessionSummary("planner", "planner-1");
    const buildSession = sessionSummary("build", "build-1");

    const resolved = resolveAgentStudioSelectedSessionSummary({
      sessionsForTask: [plannerSession, buildSession],
      sessionExternalId: null,
      hasExplicitRoleParam: true,
      roleFromQuery: "planner",
      selectedTask: createTaskCardFixture({ id: "task-1", status: "in_progress" }),
    });

    expect(resolved?.externalSessionId).toBe("planner-1");
  });

  test("keeps explicit role selection sessionless when requested", () => {
    const buildSession = sessionSummary("build", "build-1");

    const resolved = resolveAgentStudioSessionSelection({
      sessionsForTask: [buildSession],
      sessionExternalId: null,
      hasExplicitRoleParam: true,
      roleFromQuery: "build",
      selectedTask: createTaskCardFixture({ id: "task-1", status: "in_progress" }),
      keepExplicitRoleSessionless: true,
    });

    expect(resolved).toEqual({ sessionSummary: null, role: "build" });
  });

  test("prioritizes confirmed running sessions over stale work and status defaults", () => {
    const olderBuildSession = sessionSummary("build", "build-older", {
      status: "idle",
      startedAt: "2026-02-22T10:00:00.000Z",
    });
    const runningSpecSession = sessionSummary("spec", "spec-running", {
      status: "running",
      startedAt: "2026-02-22T09:00:00.000Z",
    });

    const resolved = resolveAgentStudioSelectedSessionSummary({
      sessionsForTask: [
        olderBuildSession,
        runningSpecSession,
        {
          ...olderBuildSession,
          activityState: "running",
          statusUnavailableReason: "Reconnect Claude.",
        },
      ],
      sessionExternalId: null,
      hasExplicitRoleParam: false,
      roleFromQuery: "build",
      selectedTask: createTaskCardFixture({ id: "task-1", status: "in_progress" }),
    });

    expect(resolved?.externalSessionId).toBe("spec-running");
  });

  test("prioritizes waiting-input session over status defaults even when idle", () => {
    const olderBuildSession = sessionSummary("build", "build-older", {
      status: "idle",
      startedAt: "2026-02-22T10:00:00.000Z",
    });
    const waitingSpecSession = sessionSummary("spec", "spec-waiting", {
      status: "idle",
      statusUnavailableReason: "Reconnect Claude.",
      startedAt: "2026-02-22T09:00:00.000Z",
      pendingQuestions: [
        {
          requestId: "question-1",
          questions: [
            {
              header: "Decision",
              question: "Which path should the agent take?",
              options: [{ label: "Continue", description: "Continue the session" }],
            },
          ],
        },
      ],
    });

    const resolved = resolveAgentStudioSelectedSessionSummary({
      sessionsForTask: [olderBuildSession, waitingSpecSession],
      sessionExternalId: null,
      hasExplicitRoleParam: false,
      roleFromQuery: "build",
      selectedTask: createTaskCardFixture({ id: "task-1", status: "in_progress" }),
    });

    expect(resolved?.externalSessionId).toBe("spec-waiting");
  });

  test("chooses the most recent running/starting session when multiple active sessions exist", () => {
    const olderRunningSession = sessionSummary("planner", "planner-running-older", {
      status: "running",
      startedAt: "2026-02-22T09:00:00.000Z",
    });
    const newerStartingSession = sessionSummary("qa", "qa-starting-newer", {
      status: "starting",
      startedAt: "2026-02-22T12:00:00.000Z",
    });

    const resolved = resolveAgentStudioSelectedSessionSummary({
      sessionsForTask: [olderRunningSession, newerStartingSession],
      sessionExternalId: null,
      hasExplicitRoleParam: false,
      roleFromQuery: "build",
      selectedTask: createTaskCardFixture({ id: "task-1", status: "human_review" }),
    });

    expect(resolved?.externalSessionId).toBe("qa-starting-newer");
  });

  test("selects required+available role for open tasks", () => {
    const specSession = sessionSummary("spec", "spec-1", { startedAt: "2026-02-22T11:00:00.000Z" });
    const buildSession = sessionSummary("build", "build-1", {
      startedAt: "2026-02-22T10:00:00.000Z",
    });

    const resolved = resolveAgentStudioSelectedSessionSummary({
      sessionsForTask: [buildSession, specSession],
      sessionExternalId: null,
      hasExplicitRoleParam: false,
      roleFromQuery: "spec",
      selectedTask: createTaskCardFixture({
        id: "task-1",
        status: "open",
        agentWorkflows: {
          spec: { required: true, canSkip: false, available: true, completed: false },
          planner: { required: false, canSkip: true, available: true, completed: false },
          build: { required: true, canSkip: false, available: true, completed: false },
          qa: { required: false, canSkip: true, available: false, completed: false },
        },
      }),
    });

    expect(resolved?.externalSessionId).toBe("spec-1");
  });

  test("returns null for open tasks when no required+available role exists", () => {
    const buildSession = sessionSummary("build", "build-1");

    const resolved = resolveAgentStudioSelectedSessionSummary({
      sessionsForTask: [buildSession],
      sessionExternalId: null,
      hasExplicitRoleParam: false,
      roleFromQuery: "build",
      selectedTask: createTaskCardFixture({
        id: "task-1",
        status: "open",
        agentWorkflows: {
          spec: { required: true, canSkip: false, available: false, completed: false },
          planner: { required: true, canSkip: false, available: false, completed: false },
          build: { required: true, canSkip: false, available: false, completed: false },
          qa: { required: false, canSkip: true, available: false, completed: false },
        },
      }),
    });

    expect(resolved).toBeNull();
  });

  test("selects latest spec session for spec_ready tasks", () => {
    const olderSpecSession = sessionSummary("spec", "spec-older", {
      startedAt: "2026-02-22T09:00:00.000Z",
    });
    const latestSpecSession = sessionSummary("spec", "spec-latest", {
      startedAt: "2026-02-22T11:00:00.000Z",
    });

    const resolved = resolveAgentStudioSelectedSessionSummary({
      sessionsForTask: [olderSpecSession, latestSpecSession],
      sessionExternalId: null,
      hasExplicitRoleParam: false,
      roleFromQuery: "planner",
      selectedTask: createTaskCardFixture({ id: "task-1", status: "spec_ready" }),
    });

    expect(resolved?.externalSessionId).toBe("spec-latest");
  });

  test("selects latest planner session for ready_for_dev tasks and falls back to spec", () => {
    const latestSpecSession = sessionSummary("spec", "spec-latest", {
      startedAt: "2026-02-22T11:00:00.000Z",
    });
    const latestPlannerSession = sessionSummary("planner", "planner-latest", {
      startedAt: "2026-02-22T12:00:00.000Z",
    });

    const resolvedWithPlanner = resolveAgentStudioSelectedSessionSummary({
      sessionsForTask: [latestSpecSession, latestPlannerSession],
      sessionExternalId: null,
      hasExplicitRoleParam: false,
      roleFromQuery: "build",
      selectedTask: createTaskCardFixture({ id: "task-1", status: "ready_for_dev" }),
    });

    const resolvedWithFallback = resolveAgentStudioSelectedSessionSummary({
      sessionsForTask: [latestSpecSession],
      sessionExternalId: null,
      hasExplicitRoleParam: false,
      roleFromQuery: "build",
      selectedTask: createTaskCardFixture({ id: "task-1", status: "ready_for_dev" }),
    });

    expect(resolvedWithPlanner?.externalSessionId).toBe("planner-latest");
    expect(resolvedWithFallback?.externalSessionId).toBe("spec-latest");
  });

  test("selects latest build session for in_progress, ai_review, and human_review tasks", () => {
    const olderBuildSession = sessionSummary("build", "build-older", {
      startedAt: "2026-02-22T08:00:00.000Z",
    });
    const latestBuildSession = sessionSummary("build", "build-latest", {
      startedAt: "2026-02-22T12:00:00.000Z",
    });

    const statuses: Array<"in_progress" | "ai_review" | "human_review"> = [
      "in_progress",
      "ai_review",
      "human_review",
    ];

    for (const status of statuses) {
      const resolved = resolveAgentStudioSelectedSessionSummary({
        sessionsForTask: [olderBuildSession, latestBuildSession],
        sessionExternalId: null,
        hasExplicitRoleParam: false,
        roleFromQuery: "spec",
        selectedTask: createTaskCardFixture({ id: "task-1", status }),
      });

      expect(resolved?.externalSessionId).toBe("build-latest");
    }
  });

  test("selects latest build session for blocked/closed and falls back to latest overall", () => {
    const latestSpecSession = sessionSummary("spec", "spec-latest", {
      startedAt: "2026-02-22T13:00:00.000Z",
    });
    const latestBuildSession = sessionSummary("build", "build-latest", {
      startedAt: "2026-02-22T12:00:00.000Z",
    });

    const statuses: Array<"blocked" | "closed"> = ["blocked", "closed"];

    for (const status of statuses) {
      const resolvedWithBuild = resolveAgentStudioSelectedSessionSummary({
        sessionsForTask: [latestSpecSession, latestBuildSession],
        sessionExternalId: null,
        hasExplicitRoleParam: false,
        roleFromQuery: "qa",
        selectedTask: createTaskCardFixture({ id: "task-1", status }),
      });

      const resolvedFallback = resolveAgentStudioSelectedSessionSummary({
        sessionsForTask: [latestSpecSession],
        sessionExternalId: null,
        hasExplicitRoleParam: false,
        roleFromQuery: "qa",
        selectedTask: createTaskCardFixture({ id: "task-1", status }),
      });

      expect(resolvedWithBuild?.externalSessionId).toBe("build-latest");
      expect(resolvedFallback?.externalSessionId).toBe("spec-latest");
    }
  });

  test("returns null when no selected task is available", () => {
    const buildSession = sessionSummary("build", "build-1");

    const resolved = resolveAgentStudioSelectedSessionSummary({
      sessionsForTask: [buildSession],
      sessionExternalId: null,
      hasExplicitRoleParam: false,
      roleFromQuery: "build",
      selectedTask: null,
    });

    expect(resolved).toBeNull();
  });

  test("resolves role from workflow default even when no session exists", () => {
    const selection = resolveAgentStudioSessionSelection({
      sessionsForTask: [],
      sessionExternalId: null,
      hasExplicitRoleParam: false,
      roleFromQuery: "spec",
      selectedTask: createTaskCardFixture({ id: "task-1", status: "human_review" }),
    });

    expect(selection.sessionSummary).toBeNull();
    expect(selection.role).toBe("build");
  });

  test("keeps explicit session authority over task-status defaults", () => {
    const qaSession = sessionSummary("qa", "qa-1", { startedAt: "2026-02-22T12:00:00.000Z" });

    const selection = resolveAgentStudioSessionSelection({
      sessionsForTask: [qaSession],
      sessionExternalId: qaSession.externalSessionId,
      hasExplicitRoleParam: false,
      roleFromQuery: "build",
      selectedTask: createTaskCardFixture({ id: "task-1", status: "human_review" }),
    });

    expect(selection.sessionSummary?.externalSessionId).toBe("qa-1");
    expect(selection.role).toBe("qa");
  });

  test("uses most recent overall session for blocked fallback even with unsorted input", () => {
    const olderSpecSession = sessionSummary("spec", "spec-older", {
      startedAt: "2026-02-22T09:00:00.000Z",
    });
    const newerQaSession = sessionSummary("qa", "qa-newer", {
      startedAt: "2026-02-22T13:00:00.000Z",
    });

    const selection = resolveAgentStudioSessionSelection({
      sessionsForTask: [olderSpecSession, newerQaSession],
      sessionExternalId: null,
      hasExplicitRoleParam: false,
      roleFromQuery: "spec",
      selectedTask: createTaskCardFixture({ id: "task-1", status: "blocked" }),
    });

    expect(selection.sessionSummary?.externalSessionId).toBe("qa-newer");
    expect(selection.role).toBe("qa");
  });

  test("falls back to any existing build session for the viewed task", () => {
    const buildSession = sessionSummary("build", "build-1");
    const otherTaskBuildSession = sessionSummary("build", "build-2", {
      sessionAssociation: createWorkflowAssociationFixture("build", "task-2"),
    });

    const resolved = resolveAgentStudioBuilderSessionsForTask({
      role: "build",
      taskId: "task-1",
      candidateSessions: [null, otherTaskBuildSession, null, buildSession, otherTaskBuildSession],
    })[0];

    expect(resolved?.externalSessionId).toBe("build-1");
  });

  test("returns a deduplicated ordered list of build sessions for the viewed task", () => {
    const activeBuildSession = sessionSummary("build", "build-active");
    const secondaryBuildSession = sessionSummary("build", "build-secondary");

    const sessions = resolveAgentStudioBuilderSessionsForTask({
      role: "build",
      taskId: "task-1",
      candidateSessions: [
        activeBuildSession,
        null,
        activeBuildSession,
        secondaryBuildSession,
        activeBuildSession,
        secondaryBuildSession,
      ],
    });

    expect(sessions.map((session) => session.externalSessionId)).toEqual([
      "build-active",
      "build-secondary",
    ]);
  });
});
