import { describe, expect, mock, test } from "bun:test";
import { createFeedbackFake } from "../../../test-support/feedback-fake";
import { createOrchestratorPublicOperations } from "./public-operations";
import { TEST_RUNNER_ID } from "../../../test-support/runner-fixture";

const SESSION_IDENTITY = {
  runnerId: TEST_RUNNER_ID,
  externalSessionId: "session-1",
  taskId: "task-1",
  role: "build" as const,
  runtimeKind: "opencode" as const,
  workingDirectory: "/repo/worktrees/session-1",
};

const codexRuntimePolicy = {
  kind: "codex" as const,
  policy: {
    sandboxMode: "workspace-write" as const,
    approvalPolicy: "on-request" as const,
    approvalsReviewer: "user" as const,
    commandNetworkAccess: false,
    approvalsReviewerApplies: true,
  },
};

type SessionActions = Parameters<typeof createOrchestratorPublicOperations>[0]["sessionActions"];
type PublicAgentEngine = Parameters<typeof createOrchestratorPublicOperations>[0]["agentEngine"];

const createSessionActions = (overrides: Partial<SessionActions> = {}): SessionActions => {
  return {
    sendAgentMessage: async () => null,
    manageAgentMessageQueue: async () => {},
    stopAgentSession: async () => {},
    continueInterruptedTurn: async () => undefined,
    cancelUsageLimitAutoResume: async () => {},
    updateAgentSessionModel: async () => {},
    replyAgentApproval: async () => {},
    answerAgentQuestion: async () => {},
    allowDeniedAction: async () => {},
    ...overrides,
  };
};

const createAgentEngine = (overrides: Partial<PublicAgentEngine> = {}): PublicAgentEngine => ({
  describeGeneratedImages: async () => {
    throw new Error("Unexpected image metadata read");
  },
  beginGeneratedImageBatch: async () => {
    throw new Error("Unexpected beginGeneratedImageBatch");
  },
  releaseGeneratedImageBatch: async () => {
    throw new Error("Unexpected releaseGeneratedImageBatch");
  },
  readGeneratedImage: async () => {
    throw new Error("Unexpected generated image read");
  },
  loadSessionTodos: async () => [],
  loadSessionHistory: async () => [],
  loadSessionHistoryPage: async () => {
    throw new Error("Unexpected session history page read");
  },
  loadSessionToolPart: async () => {
    throw new Error("Unexpected tool part read");
  },
  loadSessionSubagentHistory: async () => {
    throw new Error("Unexpected subagent history read");
  },
  ...overrides,
});

const createPublicOperations = (
  overrides: Partial<Parameters<typeof createOrchestratorPublicOperations>[0]> = {},
) =>
  createOrchestratorPublicOperations({
    agentEngine: createAgentEngine(),
    sessionActions: createSessionActions(),
    loadAgentSessionHistory: async () => null,
    loadEarlierAgentSessionHistory: async () => null,
    ...overrides,
    feedback: overrides.feedback ?? createFeedbackFake(),
    loadAgentSessionContext: overrides.loadAgentSessionContext ?? (async () => undefined),
  });

describe("agent-orchestrator-public-operations", () => {
  test("leaves post-start send error feedback to the notification policy", async () => {
    const feedback = createFeedbackFake();
    const sendAgentMessage = mock(async () => {
      throw new Error("send failed");
    });
    const operations = createPublicOperations({
      feedback,
      sessionActions: createSessionActions({ sendAgentMessage }),
    });

    await expect(
      operations.sendAgentMessage(SESSION_IDENTITY, [{ kind: "text", text: "hello" }], {
        mode: "steer",
      }),
    ).rejects.toThrow("send failed");
    expect(sendAgentMessage).toHaveBeenCalledWith(
      SESSION_IDENTITY,
      [{ kind: "text", text: "hello" }],
      { mode: "steer" },
    );
    expect(feedback.shownOf("error")).toEqual([]);
  });

  test("shows toast and rethrows stop errors", async () => {
    const feedback = createFeedbackFake();

    const operations = createPublicOperations({
      feedback,
      sessionActions: createSessionActions({
        stopAgentSession: async () => {
          throw new Error("stop failed");
        },
      }),
    });

    await expect(operations.stopAgentSession(SESSION_IDENTITY)).rejects.toThrow("stop failed");
    expect(feedback.shownOf("error")).toEqual([
      {
        kind: "error",
        message: "Could not stop session",
        options: { description: "stop failed" },
      },
    ]);
  });

  test("delegates session reads directly to the agent engine", async () => {
    const loadSessionTodos = mock(async () => []);
    const operations = createPublicOperations({
      agentEngine: createAgentEngine({
        loadSessionTodos,
      }),
    });
    const sessionRef = {
      runnerId: TEST_RUNNER_ID,
      workspaceId: "workspace-1",
      runtimeKind: "codex" as const,
      workingDirectory: "/repo/worktree",
      externalSessionId: "session-1",
      runtimePolicy: codexRuntimePolicy,
    };

    await operations.readSessionTodos(sessionRef);

    expect(loadSessionTodos).toHaveBeenCalledWith(sessionRef);
  });

  test("forwards full session history inputs without stripping transient context", async () => {
    const readSessionHistory = mock(async () => []);
    const operations = createPublicOperations({
      agentEngine: createAgentEngine({
        loadSessionHistory: readSessionHistory,
      }),
    });

    await operations.readSessionHistory({
      runnerId: TEST_RUNNER_ID,
      workspaceId: "workspace-a",
      runtimeKind: "codex",
      workingDirectory: "/repo-a/worktree",
      externalSessionId: "session-1",
      runtimePolicy: codexRuntimePolicy,
      systemPromptContext: {
        systemPrompt: "Use the repository rules.",
        startedAt: "2026-06-14T08:00:00.000Z",
      },
      limit: 50,
    });

    expect(readSessionHistory).toHaveBeenCalledWith({
      runnerId: TEST_RUNNER_ID,
      workspaceId: "workspace-a",
      runtimeKind: "codex",
      workingDirectory: "/repo-a/worktree",
      externalSessionId: "session-1",
      runtimePolicy: codexRuntimePolicy,
      systemPromptContext: {
        systemPrompt: "Use the repository rules.",
        startedAt: "2026-06-14T08:00:00.000Z",
      },
      limit: 50,
    });
  });
});
