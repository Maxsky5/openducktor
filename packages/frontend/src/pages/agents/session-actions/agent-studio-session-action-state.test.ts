import { describe, expect, test } from "bun:test";
import { RUNTIME_DESCRIPTORS_BY_KIND } from "@openducktor/contracts";
import type { AgentSessionSummary } from "@openducktor/frontend-core/sessions/agent-sessions-store";
import { createAgentSessionFixture } from "@/test-utils/shared-test-fixtures";
import type { AgentChatMessage } from "@openducktor/frontend-core/types/agent-orchestrator";
import { EMPTY_SELECTED_SESSION_RUNTIME_DATA } from "@openducktor/frontend-core/types/selected-session-runtime-data";
import type { AgentStudioSelectedSessionState } from "../selected-session/selected-session-state";
import { deriveAgentStudioSessionActionState } from "./agent-studio-session-action-state";
import { TEST_RUNNER_ID } from "@openducktor/frontend-core/test-support/runner-fixture";

const selectedSession = {
  runnerId: TEST_RUNNER_ID,
  externalSessionId: "session-1",
  runtimeKind: "opencode" as const,
  workingDirectory: "/repo/worktree",
};

const createSummary = (overrides: Partial<AgentSessionSummary> = {}): AgentSessionSummary => ({
  ...selectedSession,
  workspaceId: "workspace-1",
  taskId: "task-1",
  role: "build",
  title: "Build session",
  startedAt: "2026-06-17T08:00:00.000Z",
  activityState: "running",
  waitingOnBackground: false,
  pendingApprovalCount: 0,
  pendingQuestionCount: 0,
  selectedModel: null,
  livePresence: "present",
  ...overrides,
});

const createSelectedSession = (
  overrides: Partial<AgentStudioSelectedSessionState> = {},
): AgentStudioSelectedSessionState => ({
  preparation: { ready: true, error: null },
  identity: selectedSession,
  activityState: null,
  selectedModel: null,
  loadedSession: null,
  runtimeData: EMPTY_SELECTED_SESSION_RUNTIME_DATA,
  runtimeReadiness: {
    state: "ready",
    message: null,
    isLoadingChecks: false,
    refreshChecks: async () => {},
  },
  transcriptState: { kind: "visible" },
  sessionAuxiliaryError: null,
  ...overrides,
});

describe("deriveAgentStudioSessionActionState", () => {
  test("uses the selected session summary while the full session is loading", () => {
    const selectedSessionSummary = createSummary();
    const state = deriveAgentStudioSessionActionState({
      selectedSession: createSelectedSession({
        activityState: selectedSessionSummary.activityState,
      }),
      runtimeDefinitions: [RUNTIME_DESCRIPTORS_BY_KIND.opencode],
    });

    expect(state).toMatchObject({
      isSessionWorking: true,
      isWaitingInput: false,
    });
  });

  test("prefers current runtime definitions over stale loaded session descriptors", () => {
    const staleOpenCodeDescriptor = {
      ...RUNTIME_DESCRIPTORS_BY_KIND.opencode,
      capabilities: {
        ...RUNTIME_DESCRIPTORS_BY_KIND.opencode.capabilities,
        messageDelivery: { minimumSteeringRuntimeVersion: "1.0.0" },
      },
    };

    const state = deriveAgentStudioSessionActionState({
      selectedSession: createSelectedSession({
        identity: {
          runnerId: TEST_RUNNER_ID,
          externalSessionId: "session-1",
          runtimeKind: "opencode",
          workingDirectory: "/repo/worktree",
        },
        activityState: "running",
        runtimeData: {
          ...EMPTY_SELECTED_SESSION_RUNTIME_DATA,
          modelCatalog: {
            runtime: staleOpenCodeDescriptor,
            models: [],
            defaultModelsByProvider: {},
          },
        },
      }),
      runtimeDefinitions: [RUNTIME_DESCRIPTORS_BY_KIND.opencode],
    });

    const messageDelivery = state.runtimeDescriptor?.capabilities.messageDelivery;
    expect(messageDelivery?.minimumSteeringRuntimeVersion).toBe("2.0.24");
  });

  test("treats a selected session without activity evidence as not working", () => {
    const state = deriveAgentStudioSessionActionState({
      selectedSession: createSelectedSession(),
      runtimeDefinitions: [RUNTIME_DESCRIPTORS_BY_KIND.opencode],
    });

    expect(state).toMatchObject({
      isSessionWorking: false,
      isWaitingInput: false,
    });
  });

  test("blocks the composer for blocking questions", () => {
    const state = deriveAgentStudioSessionActionState({
      selectedSession: createSelectedSession({
        activityState: "waiting_input",
        loadedSession: createAgentSessionFixture({
          pendingQuestions: [{ requestId: "question-1", questions: [] }],
        }),
      }),
      runtimeDefinitions: [RUNTIME_DESCRIPTORS_BY_KIND.opencode],
    });

    expect(state).toMatchObject({
      isSessionWorking: false,
      isWaitingInput: true,
    });
  });

  test("keeps the composer enabled for background questions", () => {
    const state = deriveAgentStudioSessionActionState({
      selectedSession: createSelectedSession({
        activityState: "waiting_input",
        loadedSession: createAgentSessionFixture({
          pendingQuestions: [{ requestId: "question-1", blocking: false, questions: [] }],
        }),
      }),
      runtimeDefinitions: [RUNTIME_DESCRIPTORS_BY_KIND.opencode],
    });

    expect(state).toMatchObject({
      isSessionWorking: false,
      isWaitingInput: false,
    });
  });

  test("blocks the composer for approvals", () => {
    const state = deriveAgentStudioSessionActionState({
      selectedSession: createSelectedSession({
        activityState: "waiting_input",
        loadedSession: createAgentSessionFixture({
          pendingApprovals: [
            {
              requestId: "approval-1",
              requestType: "permission_grant",
              title: "Approve read",
            },
          ],
        }),
      }),
      runtimeDefinitions: [RUNTIME_DESCRIPTORS_BY_KIND.opencode],
    });

    expect(state.isWaitingInput).toBe(true);
  });

  test("offers resume only from the effective runtime definitions", () => {
    const unfinishedUserTurn: AgentChatMessage = {
      id: "user-1",
      role: "user",
      content: "Continue the build.",
      timestamp: "2026-06-17T08:00:00.000Z",
    };
    const selectedSessionState = createSelectedSession({
      identity: {
        runnerId: TEST_RUNNER_ID,
        externalSessionId: "session-1",
        runtimeKind: "claude",
        workingDirectory: "/repo/worktree",
      },
      activityState: "idle",
      loadedSession: createAgentSessionFixture({ messages: [unfinishedUserTurn] }),
      runtimeData: {
        ...EMPTY_SELECTED_SESSION_RUNTIME_DATA,
        modelCatalog: {
          runtime: RUNTIME_DESCRIPTORS_BY_KIND.claude,
          models: [],
          defaultModelsByProvider: {},
        },
      },
    });

    const withoutDefinitions = deriveAgentStudioSessionActionState({
      selectedSession: selectedSessionState,
      runtimeDefinitions: [],
    });
    expect(withoutDefinitions.canResumeSession).toBe(false);

    const withDefinitions = deriveAgentStudioSessionActionState({
      selectedSession: selectedSessionState,
      runtimeDefinitions: [RUNTIME_DESCRIPTORS_BY_KIND.claude],
    });
    expect(withDefinitions.canResumeSession).toBe(true);
  });
});
