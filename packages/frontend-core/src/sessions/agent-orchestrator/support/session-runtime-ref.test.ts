import { describe, expect, test } from "bun:test";
import {
  type AgentSessionFixtureOverrides,
  createAgentSessionFixture,
} from "../../../test-support/shared-test-fixtures";
import type { AgentSessionState } from "../../../types/agent-orchestrator";
import { toRuntimeSessionRef } from "./session-runtime-ref";
import { TEST_RUNNER_ID } from "../../../test-support/runner-fixture";

const sessionFixture = (overrides: AgentSessionFixtureOverrides = {}): AgentSessionState =>
  createAgentSessionFixture(
    {
      runnerId: TEST_RUNNER_ID,
      externalSessionId: "session-1",
      sessionAssociation: {
        kind: "workflow",
        workspaceId: "workspace-1",
        taskId: "task-1",
        role: "build",
      },
      runtimeKind: "codex",

      status: "idle",
      runtimeStatusMessage: null,
      startedAt: "2026-02-22T08:00:00.000Z",
      workingDirectory: "/repo/worktree",
      historyLoadState: "not_requested",
    },
    overrides,
  );

describe("runtime session refs", () => {
  test("builds session refs from mandatory session runtime fields", () => {
    expect(
      toRuntimeSessionRef(" workspace-1 ", sessionFixture({ workingDirectory: " /repo/wt " })),
    ).toEqual({
      runnerId: TEST_RUNNER_ID,
      workspaceId: "workspace-1",
      runtimeKind: "codex",
      workingDirectory: "/repo/wt",
      externalSessionId: "session-1",
    });
  });

  test("fails fast when a session working directory is missing", () => {
    expect(() =>
      toRuntimeSessionRef("workspace-1", sessionFixture({ workingDirectory: " " })),
    ).toThrow("Session workingDirectory is required to reach session 'session-1'.");
  });
});
