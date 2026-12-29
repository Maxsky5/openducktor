import { describe, expect, test } from "bun:test";
import { createTaskWorkflow, resolveWorkspaceBoard } from "@openducktor/workflows";
import {
  createWorkflowTaskCardFixture,
  reviewTaskDefinition,
  reviewTaskPromptTemplates,
  reviewTaskRoles,
} from "@openducktor/workflows/test-support";
import {
  createAgentSessionSummaryFixture,
  createTaskCardFixture,
} from "../../test-support/shared-test-fixtures";
import { buildSessionStartModalRequest } from "./session-start-orchestration";
import type { SessionStartFlowRequest } from "./session-start-types";
import { TEST_RUNNER_ID } from "../../test-support/runner-fixture";

const BUILD_SELECTION = {
  runtimeKind: "opencode" as const,
  providerId: "openai",
  modelId: "gpt-5",
  variant: "default",
  profileId: "build-agent",
};

const sessionIdentity = (
  externalSessionId: string,
  runtimeKind: "opencode" | "codex" = "opencode",
) => ({
  runnerId: TEST_RUNNER_ID,
  externalSessionId,
  runtimeKind,
  workingDirectory: "/tmp/repo/worktree",
});

const taskSession = (
  externalSessionId: string,
  role: "spec" | "build",
  startedAt = "2026-03-19T12:00:00.000Z",
) =>
  createAgentSessionSummaryFixture({
    externalSessionId,
    sessionAssociation: { kind: "workflow", workspaceId: "workspace-1", taskId: "TASK-1", role },
    startedAt,
  });

describe("session-start-orchestration", () => {
  // This test is fast, but a stalled Windows CI worker took 1.6 s to run it. The budget covers the stall.
  test("prefers the preferred reusable session and task defaults when building a modal request", () => {
    const latestSession = taskSession("builder-session-2", "build", "2026-03-20T12:00:00.000Z");
    const preferredSourceSession = taskSession(
      "builder-session-1",
      "build",
      "2026-03-19T12:00:00.000Z",
    );

    const request = buildSessionStartModalRequest({
      request: {
        taskId: "TASK-1",
        role: "build",
        launchActionId: "pull_request",
        postStartAction: "kickoff",
      },
      selectedModel: BUILD_SELECTION,
      taskSessions: [latestSession, preferredSourceSession],
      preferredSourceSession,
      selectedTask: createTaskCardFixture({
        id: "TASK-1",
        status: "human_review",
        targetBranch: {
          remote: "origin",
          branch: "release/2026.04",
        },
        targetBranchError: "saved target branch is invalid",
      }),
    });

    expect(request.selectedModel).toEqual(BUILD_SELECTION);
    expect(request.initialSourceSession).toEqual(sessionIdentity("builder-session-1"));
    expect(request.initialTargetBranch).toEqual({
      remote: "origin",
      branch: "release/2026.04",
    });
    expect(request.initialTargetBranchError).toBe("saved target branch is invalid");
    expect(request.existingSessionOptions).toEqual([
      expect.objectContaining({ sourceSession: sessionIdentity("builder-session-2") }),
      expect.objectContaining({ sourceSession: sessionIdentity("builder-session-1") }),
    ]);
  }, 5_000);

  test("falls back to the latest reusable session when no preferred source session matches", () => {
    const latestSession = taskSession("builder-session-2", "build", "2026-03-20T12:00:00.000Z");
    const olderSession = taskSession("builder-session-1", "build", "2026-03-19T12:00:00.000Z");

    const request = buildSessionStartModalRequest({
      request: {
        taskId: "TASK-1",
        role: "build",
        launchActionId: "pull_request",
        postStartAction: "kickoff",
      },
      selectedTask: createTaskCardFixture({ id: "TASK-1", status: "human_review" }),
      selectedModel: null,
      taskSessions: [latestSession, olderSession],
    });

    expect(request.initialSourceSession).toEqual(sessionIdentity("builder-session-2"));
  });

  test("does not auto-build reusable options for fresh-only launch actions and preserves overrides", () => {
    const request = buildSessionStartModalRequest({
      selectedTask: createTaskCardFixture({ id: "TASK-1" }),
      request: {
        taskId: "TASK-1",
        role: "spec",
        launchActionId: "spec_initial",
        postStartAction: "none",
        initialStartMode: "fresh",
        targetWorkingDirectory: "/repo/worktrees/TASK-1",
      },
      selectedModel: BUILD_SELECTION,
      taskSessions: [taskSession("spec-session-1", "spec")],
    });

    expect(request.existingSessionOptions).toBeUndefined();
    expect(request.initialSourceSession).toBeNull();
    expect(request.initialStartMode).toBe("fresh");
    expect(request.targetWorkingDirectory).toBe("/repo/worktrees/TASK-1");
  });

  test("keeps an explicit initial source session override even when another preferred source session matches", () => {
    const latestSession = taskSession("builder-session-2", "build", "2026-03-20T12:00:00.000Z");
    const preferredSourceSession = taskSession(
      "builder-session-1",
      "build",
      "2026-03-19T12:00:00.000Z",
    );

    const request = buildSessionStartModalRequest({
      request: {
        taskId: "TASK-1",
        role: "build",
        launchActionId: "build_implementation_start",
        initialSourceSession: sessionIdentity("builder-session-2"),
        postStartAction: "kickoff",
      },
      selectedTask: createTaskCardFixture({ id: "TASK-1" }),
      selectedModel: null,
      taskSessions: [latestSession, preferredSourceSession],
      preferredSourceSession,
    });

    expect(request.initialSourceSession).toEqual(sessionIdentity("builder-session-2"));
  });

  test("assesses a feedback launch in the state that its event gives", () => {
    const definition = reviewTaskDefinition();
    const write = definition.steps.find(({ id }) => id === "write")!;
    write.availableWhen = { stateIn: ["open", "writing", "paused"] };
    const workflow = createTaskWorkflow(definition, reviewTaskPromptTemplates, reviewTaskRoles);
    const board = resolveWorkspaceBoard([{ workflow, latest: true }]);
    const selectedTask = createWorkflowTaskCardFixture(workflow, board, {
      runnerId: TEST_RUNNER_ID,
      status: "approval",
    });
    const build = (eventId?: string) => {
      const request: SessionStartFlowRequest = {
        taskId: selectedTask.id,
        role: "writer",
        launchActionId: "write_feedback",
        postStartAction: "kickoff",
      };
      if (eventId) request.beforeStartAction = { eventId };
      return buildSessionStartModalRequest({
        request,
        selectedModel: BUILD_SELECTION,
        taskSessions: [],
        selectedTask,
      });
    };

    expect(build("request-rewrite")).toMatchObject({
      taskId: selectedTask.id,
      role: "writer",
      launchActionId: "write_feedback",
    });
    expect(() => build()).toThrow(
      `Workflow step for role "writer" is unavailable for task "${selectedTask.id}".`,
    );
  });
});
