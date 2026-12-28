import { describe, expect, test } from "bun:test";
import { toAgentSessionSummary } from "@openducktor/frontend-core/sessions/agent-sessions-store";
import { createAgentSessionFixture, createTaskCardFixture } from "./agent-studio-test-utils";
import { resolveAgentStudioViewSessionSelection } from "./agents-page-selection";
import { TEST_RUNNER_ID } from "@openducktor/frontend-core/test-support/runner-fixture";

describe("Agent Studio view session selection", () => {
  test("derives the selected route identity only after the read model materializes a summary", () => {
    const sessionSummary = toAgentSessionSummary(
      createAgentSessionFixture({
        runtimeKind: "opencode",
        externalSessionId: "session-reloaded",
        sessionAssociation: {
          kind: "workflow",
          workspaceId: "workspace-1",
          taskId: "task-1",
          role: "build",
        },

        status: "idle",
        startedAt: "2026-02-22T12:00:00.000Z",
        workingDirectory: "/repo/live",
      }),
    );

    const sessionExternalId = sessionSummary.externalSessionId;
    const loadingSelection = resolveAgentStudioViewSessionSelection({
      sessionSummaries: [],
      sessionExternalId,
      sessionIdentity: null,
      hasExplicitRoleParam: true,
      roleFromQuery: "build",
      selectedTask: createTaskCardFixture({ id: "task-1", status: "in_progress" }),
    });

    expect(loadingSelection).toEqual({
      role: "build",
      sessionSummary: null,
      sessionIdentity: null,
    });

    const materializedSelection = resolveAgentStudioViewSessionSelection({
      sessionSummaries: [sessionSummary],
      sessionExternalId,
      sessionIdentity: null,
      hasExplicitRoleParam: true,
      roleFromQuery: "build",
      selectedTask: createTaskCardFixture({ id: "task-1", status: "in_progress" }),
    });

    expect(materializedSelection.sessionSummary).toBe(sessionSummary);
    expect(materializedSelection.sessionIdentity).toEqual({
      runnerId: TEST_RUNNER_ID,
      externalSessionId: sessionSummary.externalSessionId,
      runtimeKind: "opencode",
      workingDirectory: "/repo/live",
    });
  });

  test("uses a concrete selected identity before summaries materialize", () => {
    const sessionIdentity = {
      runnerId: TEST_RUNNER_ID,
      externalSessionId: "session-started",
      runtimeKind: "codex" as const,
      workingDirectory: "/repo/live",
    };
    const selection = resolveAgentStudioViewSessionSelection({
      sessionSummaries: [],
      sessionExternalId: "session-started",
      sessionIdentity,
      hasExplicitRoleParam: true,
      roleFromQuery: "build",
      selectedTask: createTaskCardFixture({ id: "task-1", status: "in_progress" }),
    });

    expect(selection).toEqual({
      role: "build",
      sessionSummary: null,
      sessionIdentity,
    });
  });

  test("selects no session for an address whose session is not in the task", () => {
    const sessionSummary = toAgentSessionSummary(
      createAgentSessionFixture({
        runtimeKind: "opencode",
        externalSessionId: "session-summary",
        sessionAssociation: {
          kind: "workflow",
          workspaceId: "workspace-1",
          taskId: "task-1",
          role: "build",
        },

        status: "idle",
        startedAt: "2026-02-22T12:00:00.000Z",
        workingDirectory: "/repo/live",
      }),
    );

    expect(
      resolveAgentStudioViewSessionSelection({
        sessionExternalId: "session-other-task",
        sessionIdentity: null,
        sessionSummaries: [sessionSummary],
        hasExplicitRoleParam: false,
        roleFromQuery: "build",
        selectedTask: createTaskCardFixture({ id: "task-1", status: "in_progress" }),
      }).sessionIdentity?.externalSessionId,
    ).toBeUndefined();
  });
});
