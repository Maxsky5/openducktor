import type { AgentSessionIdentity, AgentSessionState } from "../types/agent-orchestrator";
import { TEST_RUNNER_ID } from "./runner-fixture";
import { createAgentSessionFixture } from "./shared-test-fixtures";

export const sessionIdentity = (
  overrides: Partial<AgentSessionIdentity> = {},
): AgentSessionIdentity => ({
  runnerId: TEST_RUNNER_ID,
  externalSessionId: "external-1",
  runtimeKind: "opencode",
  workingDirectory: "/repo",
  ...overrides,
});

export const sessionState = (overrides: Partial<AgentSessionState> = {}): AgentSessionState =>
  createAgentSessionFixture(
    {
      ...sessionIdentity(),
      sessionAssociation: {
        kind: "workflow",
        workspaceId: "workspace-1",
        taskId: "task-1",
        role: "build",
      },
    },
    overrides,
  );

export const identityTarget = (identity = sessionIdentity()) => ({
  identity,
  sessionAssociation: { kind: "unbound" as const },
  selectedModel: null,
});

export const sessionTarget = (state = sessionState()) => ({
  identity: sessionIdentity(state),
  sessionAssociation: state.sessionAssociation,
  selectedModel: state.selectedModel,
});
