import { TEST_RUNNER_ID } from "../../test-support/runner-id";
import { claudeTestRolePolicy } from "../../test-support/workflow-role-policy";
import type { AgentEvent, AgentRole, AgentSessionScope } from "@openducktor/core";
import { createClaudeCanUseTool as createClaudeCanUseToolBase } from "./claude-agent-sdk-permissions";
import { AsyncInputQueue } from "./claude-agent-sdk-queue";
import type { ClaudeSessionContext } from "./claude-agent-sdk-types";

const createClaudeCanUseTool = (
  input: Parameters<typeof createClaudeCanUseToolBase>[0],
): ReturnType<typeof createClaudeCanUseToolBase> =>
  createClaudeCanUseToolBase({
    canonicalizePath: async (path) => path,
    ...input,
  });

const createClaudePermissionTestSessionForScope = (
  sessionScope: AgentSessionScope,
): ClaudeSessionContext => ({
  acceptedUserMessages: [],
  transcriptEnvironment: {},
  checkoutPath: "/repo",
  activeSdkUserTurnCount: 0,
  abortController: new AbortController(),
  activity: "idle",
  externalSessionId: "session-1",
  input: {
    runnerId: TEST_RUNNER_ID,
    workspaceId: sessionScope.workspaceId,
    runtimeKind: "claude",
    workingDirectory: "/repo",
    externalSessionId: "session-1",
    runtimePolicy: { kind: "claude" },
    sessionScope,
  },
  model: undefined,
  pendingApprovals: new Map(),
  pendingQuestions: new Map(),
  pendingUserMessageAdmissions: new Map(),
  unreadSteeredUserMessages: new Map(),
  toolDenialsByCallId: new Map(),
  pendingUserTurnCount: 0,
  queue: new AsyncInputQueue(),
  runtimeId: "runtime-1",
  startedAt: "2026-06-25T12:00:00.000Z",
  summary: {
    externalSessionId: "session-1",
    runtimeKind: "claude",
    workingDirectory: "/repo",
    sessionAssociation: sessionScope,
    startedAt: "2026-06-25T12:00:00.000Z",
    status: "idle",
  },
  streamAssistantMessageOrdinal: 0,
  streamAssistantMessageIdsByBlockIndex: new Map(),
  subagentMessageIdsByTaskId: new Map(),
  subagentTaskIdsByToolUseId: new Map(),
  toolEndedAtMsByCallId: new Map(),
  toolInputsByCallId: new Map(),
  toolMessageIdsByCallId: new Map(),
  toolNamesByCallId: new Map(),
  toolStartedAtMsByCallId: new Map(),
  todosById: new Map(),
});

export const createClaudePermissionTestSession = (role: AgentRole = "spec"): ClaudeSessionContext =>
  createClaudePermissionTestSessionForScope({
    kind: "workflow",
    workspaceId: "repo",
    taskId: "task-1",
    role,
  });

export const createClaudeRepositoryPermissionTestSession = (): ClaudeSessionContext =>
  createClaudePermissionTestSessionForScope({ kind: "repository", workspaceId: "repo" });

/** A permission callback with fixed request ID and time. It records the events that it publishes. */
export const createClaudePermissionHarness = (
  session: ClaudeSessionContext = createClaudePermissionTestSession(),
  overrides: Partial<Parameters<typeof createClaudeCanUseTool>[0]> = {},
) => {
  const events: AgentEvent[] = [];
  const canUseTool = createClaudeCanUseTool({
    session,
    rolePolicy: claudeTestRolePolicy(session),
    now: () => "2026-06-25T12:00:00.000Z",
    randomId: () => "request-1",
    emit: (_session, event) => events.push(event),
    ...overrides,
  });
  return { canUseTool, events, session };
};

export const createQuestionPayload = () => ({
  questions: [
    {
      question: "How should X sign-in handle missing email?",
      header: "X email",
      multiSelect: false,
      options: [
        {
          label: "Require email",
          description: "Reject sign-in when X does not return email.",
        },
        {
          label: "Allow without email",
          description: "Allow X accounts without email.",
        },
      ],
    },
  ],
});
