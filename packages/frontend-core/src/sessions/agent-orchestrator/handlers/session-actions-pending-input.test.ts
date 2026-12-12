import { describe, expect, test } from "bun:test";
import type {
  AgentSessionLiveAllowDeniedActionInput,
  AgentSessionLiveReplyApprovalInput,
  AgentSessionLiveReplyQuestionInput,
} from "@openducktor/contracts";
import { HostInvokeError } from "@openducktor/host-client";
import {
  agentSessionIdentityKey,
  toAgentSessionIdentity,
} from "../../../lib/agent-session-identity";
import { sessionMessagesToArray } from "../../../test-support/session-message-test-helpers";
import type {
  AgentApprovalRequest,
  AgentQuestionRequest,
  AgentSessionState,
} from "../../../types/agent-orchestrator";
import {
  buildSession,
  createSessionActions,
  createSessionTurnStateFixture,
  createSessionsRef,
  getSession,
} from "./session-actions.test-helpers";
import { TEST_RUNNER_ID } from "../../../test-support/runner-fixture";

const readPendingApproval = (session: ReturnType<typeof getSession>, requestId: string) => {
  const request = session.pendingApprovals.find((approval) => approval.requestId === requestId);
  if (!request) {
    throw new Error(`Expected pending approval '${requestId}'`);
  }
  return request;
};

const readPendingQuestion = (session: ReturnType<typeof getSession>, requestId: string) => {
  const request = session.pendingQuestions.find((question) => question.requestId === requestId);
  if (!request) {
    throw new Error(`Expected pending question '${requestId}'`);
  }
  return request;
};

const approvalRequest = (requestId: string): AgentApprovalRequest => ({
  requestId,
  requestType: "permission_grant",
  title: "Approve permission: read",
  summary: "Approval request for read.",
  action: { name: "read" },
  mutation: "read_only",
  supportedReplyOutcomes: ["approve_once", "reject"],
});

const questionRequest = (requestId: string): AgentQuestionRequest => ({
  requestId,
  questions: [
    {
      header: "Confirm",
      question: "Continue?",
      options: [],
      multiple: false,
      custom: false,
    },
  ],
});

type PendingInputActionHarness = {
  actions: ReturnType<typeof createSessionActions>;
  approvalReplies: AgentSessionLiveReplyApprovalInput[];
  questionReplies: AgentSessionLiveReplyQuestionInput[];
};

const createPendingInputActionHarness = (
  sessions: AgentSessionState[] = [],
): PendingInputActionHarness => {
  const approvalReplies: AgentSessionLiveReplyApprovalInput[] = [];
  const questionReplies: AgentSessionLiveReplyQuestionInput[] = [];
  const actions = createSessionActions({
    workspaceId: "active-repository",
    sessionsRef: createSessionsRef(sessions),
    liveSessionHost: {
      agentSessionLiveAllowDeniedAction: async () => {},
      agentSessionLiveReplyApproval: async (input) => {
        approvalReplies.push(input);
      },
      agentSessionLiveReplyQuestion: async (input) => {
        questionReplies.push(input);
      },
    },
  });

  return { actions, approvalReplies, questionReplies };
};

describe("agent-orchestrator/handlers/session-actions pending input", () => {
  test("routes an approval through the generic host without mutating the live projection locally", async () => {
    const request = approvalRequest("perm-1");
    const sessionsRef = createSessionsRef([buildSession({ pendingApprovals: [request] })]);
    const replies: AgentSessionLiveReplyApprovalInput[] = [];
    const actions = createSessionActions({
      sessionsRef,
      liveSessionHost: {
        agentSessionLiveAllowDeniedAction: async () => {},
        agentSessionLiveReplyApproval: async (input) => {
          replies.push(input);
        },
        agentSessionLiveReplyQuestion: async () => {},
      },
    });

    const session = getSession(sessionsRef);
    await actions.replyAgentApproval(
      session,
      readPendingApproval(session, "perm-1"),
      "approve_once",
    );

    expect(replies).toEqual([
      {
        runnerId: TEST_RUNNER_ID,
        workspaceId: "workspace-1",
        externalSessionId: "session-1",
        runtimeKind: "opencode",
        workingDirectory: "/tmp/repo/worktree",
        requestId: "perm-1",
        outcome: "approve_once",
      },
    ]);
    expect(getSession(sessionsRef).pendingApprovals).toEqual([request]);
  });

  test("allows a denied call of the session by its call id", async () => {
    const sessionsRef = createSessionsRef([buildSession()]);
    const allowed: AgentSessionLiveAllowDeniedActionInput[] = [];
    const actions = createSessionActions({
      sessionsRef,
      liveSessionHost: {
        agentSessionLiveAllowDeniedAction: async (input) => {
          allowed.push(input);
        },
        agentSessionLiveReplyApproval: async () => {},
        agentSessionLiveReplyQuestion: async () => {},
      },
    });

    await actions.allowDeniedAction(getSession(sessionsRef), "call-7");

    expect(allowed).toEqual([
      {
        runnerId: TEST_RUNNER_ID,
        workspaceId: "workspace-1",
        externalSessionId: "session-1",
        runtimeKind: "opencode",
        workingDirectory: "/tmp/repo/worktree",
        callId: "call-7",
      },
    ]);
  });

  test("fails closed when an approval target has no recorded repository context", async () => {
    const { actions, approvalReplies } = createPendingInputActionHarness();

    await expect(
      actions.replyAgentApproval(
        {
          runnerId: TEST_RUNNER_ID,
          externalSessionId: "missing-session",
          runtimeKind: "opencode",
          workingDirectory: "/missing/session",
        },
        approvalRequest("perm-missing"),
        "approve_once",
      ),
    ).rejects.toThrow(
      "Cannot reply to pending input for session 'missing-session' because its repository context is unavailable.",
    );
    expect(approvalReplies).toHaveLength(0);
  });

  test("routes a UI-shaped repository approval through the active workspace", async () => {
    const request = approvalRequest("perm-repository");
    const session = buildSession({
      sessionAssociation: { kind: "repository", workspaceId: "workspace-1" },
      pendingApprovals: [request],
    });
    const { actions, approvalReplies } = createPendingInputActionHarness([session]);

    await actions.replyAgentApproval(toAgentSessionIdentity(session), request, "approve_once");

    expect(approvalReplies[0]?.workspaceId).toBe("active-repository");
  });

  test("routes a mirrored subagent approval to its response session", async () => {
    const childSession = buildSession({
      externalSessionId: "session-child",
      sessionAssociation: { kind: "repository", workspaceId: "workspace-1" },
      selectedModel: { providerId: "openai", modelId: "child-model" },
    });
    const request: AgentApprovalRequest = {
      ...approvalRequest("perm-child"),
      responseSession: {
        ...toAgentSessionIdentity(childSession),
        sessionAssociation: childSession.sessionAssociation,
      },
      source: {
        kind: "subagent",
        parentExternalSessionId: "session-parent",
        childExternalSessionId: childSession.externalSessionId,
      },
    };
    const parentSession = buildSession({
      externalSessionId: "session-parent",
      pendingApprovals: [request],
      selectedModel: { providerId: "openai", modelId: "parent-model" },
    });
    const sessionsRef = createSessionsRef([
      parentSession,
      { ...childSession, pendingApprovals: [request] },
    ]);
    const replies: AgentSessionLiveReplyApprovalInput[] = [];
    const sessionTurnState = createSessionTurnStateFixture();
    const actions = createSessionActions({
      sessionsRef,
      sessionTurnState: sessionTurnState.sessionTurnState,
      liveSessionHost: {
        agentSessionLiveAllowDeniedAction: async () => {},
        agentSessionLiveReplyApproval: async (input) => {
          replies.push(input);
        },
        agentSessionLiveReplyQuestion: async () => {},
      },
    });

    await actions.replyAgentApproval(
      toAgentSessionIdentity(getSession(sessionsRef, "session-parent")),
      request,
      "approve_once",
    );

    expect(replies[0]?.externalSessionId).toBe("session-child");
    expect(getSession(sessionsRef, "session-parent").pendingApprovals).toEqual([request]);
    expect(getSession(sessionsRef, "session-child").pendingApprovals).toEqual([request]);
    expect(
      sessionTurnState.turnMetadata.readModel(
        agentSessionIdentityKey(toAgentSessionIdentity(childSession)),
      ),
    ).toEqual(childSession.selectedModel);
  });

  test("routes a subagent approval before its response session is loaded", async () => {
    const childSession = buildSession({
      runnerId: TEST_RUNNER_ID,
      externalSessionId: "claude-child",
      runtimeKind: "claude",
      workingDirectory: "/claude/session/repository",
      sessionAssociation: { kind: "repository", workspaceId: "workspace-1" },
    });
    const request: AgentApprovalRequest = {
      ...approvalRequest("perm-claude-child"),
      responseSession: {
        runnerId: TEST_RUNNER_ID,
        externalSessionId: childSession.externalSessionId,
        runtimeKind: childSession.runtimeKind,
        workingDirectory: childSession.workingDirectory,
        sessionAssociation: childSession.sessionAssociation,
      },
      source: {
        kind: "subagent",
        parentExternalSessionId: "claude-parent",
        childExternalSessionId: childSession.externalSessionId,
      },
    };
    const parentSession = buildSession({
      runnerId: TEST_RUNNER_ID,
      externalSessionId: "claude-parent",
      runtimeKind: "claude",
      workingDirectory: "/claude/session/repository",
      sessionAssociation: { kind: "repository", workspaceId: "workspace-1" },
      pendingApprovals: [request],
    });
    const { actions, approvalReplies } = createPendingInputActionHarness([parentSession]);

    await actions.replyAgentApproval(
      toAgentSessionIdentity(parentSession),
      request,
      "approve_once",
    );

    expect(approvalReplies[0]).toMatchObject({
      runnerId: TEST_RUNNER_ID,
      workspaceId: "active-repository",
      externalSessionId: "claude-child",
      runtimeKind: "claude",
      workingDirectory: "/claude/session/repository",
    });
  });

  test("routes a question through the generic host without annotating transcript state locally", async () => {
    const request = questionRequest("question-1");
    const sessionsRef = createSessionsRef([buildSession({ pendingQuestions: [request] })]);
    const replies: AgentSessionLiveReplyQuestionInput[] = [];
    const actions = createSessionActions({
      sessionsRef,
      liveSessionHost: {
        agentSessionLiveAllowDeniedAction: async () => {},
        agentSessionLiveReplyApproval: async () => {},
        agentSessionLiveReplyQuestion: async (input) => {
          replies.push(input);
        },
      },
    });

    const session = getSession(sessionsRef);
    await actions.answerAgentQuestion(session, readPendingQuestion(session, "question-1"), [
      ["yes"],
    ]);

    expect(replies).toEqual([
      {
        runnerId: TEST_RUNNER_ID,
        workspaceId: "workspace-1",
        externalSessionId: "session-1",
        runtimeKind: "opencode",
        workingDirectory: "/tmp/repo/worktree",
        requestId: "question-1",
        answers: [["yes"]],
      },
    ]);
    expect(getSession(sessionsRef).pendingQuestions).toEqual([request]);
  });

  test("closes a background question after the host accepts its reply", async () => {
    const request = { ...questionRequest("question-1"), blocking: false as const };
    const session = buildSession({
      runtimeKind: "codex",
      sessionAssociation: { kind: "repository", workspaceId: "workspace-1" },
      pendingQuestions: [request],
    });
    const sessionsRef = createSessionsRef([session]);
    const actions = createSessionActions({
      workspaceId: "active-repository",
      sessionsRef,
      liveSessionHost: {
        agentSessionLiveAllowDeniedAction: async () => {},
        agentSessionLiveReplyApproval: async () => {},
        agentSessionLiveReplyQuestion: async () => {},
      },
    });

    await actions.answerAgentQuestion(toAgentSessionIdentity(session), request, [["yes"]]);

    const current = getSession(sessionsRef);
    expect(current.pendingQuestions).toEqual([]);
  });

  test("closes a grandchild background question in each ancestor after reply", async () => {
    const ownerRequest = {
      ...questionRequest("grandchild-question"),
      blocking: false as const,
    };
    const responseSession = {
      runnerId: TEST_RUNNER_ID,
      externalSessionId: "grandchild-session",
      runtimeKind: "codex" as const,
      workingDirectory: "/tmp/repo/worktree",
      sessionAssociation: { kind: "repository" as const, workspaceId: "workspace-1" },
    };
    const rootRequest: AgentQuestionRequest = {
      ...ownerRequest,
      responseSession,
      source: {
        kind: "subagent",
        parentExternalSessionId: "root-session",
        childExternalSessionId: "grandchild-session",
      },
    };
    const childRequest: AgentQuestionRequest = {
      ...ownerRequest,
      responseSession,
      source: {
        kind: "subagent",
        parentExternalSessionId: "child-session",
        childExternalSessionId: "grandchild-session",
      },
    };
    const root = buildSession({
      externalSessionId: "root-session",
      runtimeKind: "codex",
      sessionAssociation: { kind: "repository", workspaceId: "workspace-1" },
      pendingQuestions: [rootRequest],
    });
    const child = buildSession({
      externalSessionId: "child-session",
      runtimeKind: "codex",
      sessionAssociation: { kind: "repository", workspaceId: "workspace-1" },
      liveParentExternalSessionId: "root-session",
      pendingQuestions: [childRequest],
    });
    const grandchild = buildSession({
      externalSessionId: "grandchild-session",
      runtimeKind: "codex",
      sessionAssociation: { kind: "repository", workspaceId: "workspace-1" },
      liveParentExternalSessionId: "child-session",
      pendingQuestions: [ownerRequest],
    });
    const sessionsRef = createSessionsRef([root, child, grandchild]);
    const actions = createSessionActions({
      workspaceId: "active-repository",
      sessionsRef,
      liveSessionHost: {
        agentSessionLiveAllowDeniedAction: async () => {},
        agentSessionLiveReplyApproval: async () => {},
        agentSessionLiveReplyQuestion: async () => {},
      },
    });

    await actions.answerAgentQuestion(toAgentSessionIdentity(root), rootRequest, [["yes"]]);

    expect(getSession(sessionsRef, "root-session").pendingQuestions).toEqual([]);
    expect(getSession(sessionsRef, "child-session").pendingQuestions).toEqual([]);
    expect(getSession(sessionsRef, "grandchild-session").pendingQuestions).toEqual([]);
  });

  test("keeps an accepted background reply when the host cannot publish it", async () => {
    const request = { ...questionRequest("question-1"), blocking: false as const };
    const session = buildSession({
      runtimeKind: "codex",
      sessionAssociation: { kind: "repository", workspaceId: "workspace-1" },
      pendingQuestions: [request],
    });
    const sessionsRef = createSessionsRef([session]);
    const acceptedMessage = {
      type: "user_message" as const,
      externalSessionId: session.externalSessionId,
      timestamp: "2026-09-20T12:00:00.000Z",
      messageId: "accepted-question-reply",
      message: "> Continue?\n\nyes",
      parts: [],
      state: "read" as const,
      resolvedQuestionRequestIds: [request.requestId],
    };
    const actions = createSessionActions({
      workspaceId: "active-repository",
      sessionsRef,
      liveSessionHost: {
        agentSessionLiveAllowDeniedAction: async () => {},
        agentSessionLiveReplyApproval: async () => {},
        agentSessionLiveReplyQuestion: async () => {
          throw new HostInvokeError(
            "The runtime accepted the message, but the session update failed.",
            {
              kind: "agent_session_message_accepted",
              stage: "live_update",
              acceptedMessage,
              sessionRef: {
                runnerId: TEST_RUNNER_ID,
                workspaceId: "active-repository",
                runtimeKind: session.runtimeKind,
                workingDirectory: session.workingDirectory,
                externalSessionId: session.externalSessionId,
              },
            },
          );
        },
      },
    });

    await expect(
      actions.answerAgentQuestion(toAgentSessionIdentity(session), request, [["yes"]]),
    ).resolves.toBeUndefined();

    const current = getSession(sessionsRef);
    expect(current.pendingQuestions).toEqual([]);
    expect(sessionMessagesToArray(current)).toEqual([
      expect.objectContaining({
        id: acceptedMessage.messageId,
        role: "user",
        content: acceptedMessage.message,
      }),
      expect.objectContaining({
        role: "system",
        content: expect.stringContaining("Reload the session to sync the transcript."),
      }),
    ]);
  });

  test("routes a UI-shaped repository question through the active workspace", async () => {
    const request = questionRequest("question-repository");
    const session = buildSession({
      sessionAssociation: { kind: "repository", workspaceId: "workspace-1" },
      pendingQuestions: [request],
    });
    const { actions, questionReplies } = createPendingInputActionHarness([session]);

    await actions.answerAgentQuestion(toAgentSessionIdentity(session), request, [["yes"]]);

    expect(questionReplies[0]?.workspaceId).toBe("active-repository");
  });

  test("routes a mirrored subagent question to its response session", async () => {
    const childSession = {
      runnerId: TEST_RUNNER_ID,
      externalSessionId: "session-child",
      runtimeKind: "opencode" as const,
      workingDirectory: "/tmp/repo/worktree",
      sessionAssociation: { kind: "repository" as const, workspaceId: "workspace-1" },
    };
    const request: AgentQuestionRequest = {
      ...questionRequest("question-child"),
      responseSession: childSession,
      source: {
        kind: "subagent",
        parentExternalSessionId: "session-parent",
        childExternalSessionId: childSession.externalSessionId,
      },
    };
    const sessionsRef = createSessionsRef([
      buildSession({ externalSessionId: "session-parent", pendingQuestions: [request] }),
      buildSession({
        externalSessionId: "session-child",
        sessionAssociation: { kind: "repository", workspaceId: "workspace-1" },
        pendingQuestions: [request],
      }),
    ]);
    const replies: AgentSessionLiveReplyQuestionInput[] = [];
    const actions = createSessionActions({
      sessionsRef,
      liveSessionHost: {
        agentSessionLiveAllowDeniedAction: async () => {},
        agentSessionLiveReplyApproval: async () => {},
        agentSessionLiveReplyQuestion: async (input) => {
          replies.push(input);
        },
      },
    });

    await actions.answerAgentQuestion(
      toAgentSessionIdentity(getSession(sessionsRef, "session-parent")),
      request,
      [["yes"]],
    );

    expect(replies[0]?.externalSessionId).toBe("session-child");
    expect(getSession(sessionsRef, "session-parent").pendingQuestions).toEqual([request]);
    expect(getSession(sessionsRef, "session-child").pendingQuestions).toEqual([request]);
  });

  test("routes a UI-shaped Claude subagent question through the active workspace", async () => {
    const childSession = buildSession({
      runnerId: TEST_RUNNER_ID,
      externalSessionId: "claude-child",
      runtimeKind: "claude",
      workingDirectory: "/claude/session/repository",
      sessionAssociation: { kind: "repository", workspaceId: "workspace-1" },
    });
    const request: AgentQuestionRequest = {
      ...questionRequest("question-claude-child"),
      responseSession: {
        runnerId: TEST_RUNNER_ID,
        externalSessionId: childSession.externalSessionId,
        runtimeKind: childSession.runtimeKind,
        workingDirectory: childSession.workingDirectory,
        sessionAssociation: childSession.sessionAssociation,
      },
      source: {
        kind: "subagent",
        parentExternalSessionId: "claude-parent",
        childExternalSessionId: childSession.externalSessionId,
      },
    };
    const parentSession = buildSession({
      runnerId: TEST_RUNNER_ID,
      externalSessionId: "claude-parent",
      runtimeKind: "claude",
      workingDirectory: "/claude/session/repository",
      sessionAssociation: { kind: "repository", workspaceId: "workspace-1" },
      pendingQuestions: [request],
    });
    const { actions, questionReplies } = createPendingInputActionHarness([
      parentSession,
      childSession,
    ]);

    await actions.answerAgentQuestion(toAgentSessionIdentity(parentSession), request, [["yes"]]);

    expect(questionReplies[0]).toMatchObject({
      runnerId: TEST_RUNNER_ID,
      workspaceId: "active-repository",
      externalSessionId: "claude-child",
      runtimeKind: "claude",
      workingDirectory: "/claude/session/repository",
    });
  });

  test("routes a subagent question before its response session is loaded", async () => {
    const childSession = {
      runnerId: TEST_RUNNER_ID,
      externalSessionId: "claude-child",
      runtimeKind: "claude" as const,
      workingDirectory: "/claude/session/repository",
      sessionAssociation: { kind: "repository" as const, workspaceId: "workspace-1" },
    };
    const request: AgentQuestionRequest = {
      ...questionRequest("question-unloaded-child"),
      responseSession: childSession,
      source: {
        kind: "subagent",
        parentExternalSessionId: "claude-parent",
        childExternalSessionId: childSession.externalSessionId,
      },
    };
    const parentSession = buildSession({
      runnerId: TEST_RUNNER_ID,
      externalSessionId: "claude-parent",
      runtimeKind: "claude",
      workingDirectory: "/claude/session/repository",
      sessionAssociation: { kind: "repository", workspaceId: "workspace-1" },
      pendingQuestions: [request],
    });
    const { actions, questionReplies } = createPendingInputActionHarness([parentSession]);

    await actions.answerAgentQuestion(toAgentSessionIdentity(parentSession), request, [["yes"]]);

    expect(questionReplies[0]).toMatchObject({
      runnerId: TEST_RUNNER_ID,
      workspaceId: "active-repository",
      externalSessionId: "claude-child",
      runtimeKind: "claude",
      workingDirectory: "/claude/session/repository",
    });
  });

  test("keeps pending input committed when the host reply fails", async () => {
    const request = approvalRequest("perm-1");
    const sessionsRef = createSessionsRef([buildSession({ pendingApprovals: [request] })]);
    const actions = createSessionActions({
      sessionsRef,
      liveSessionHost: {
        agentSessionLiveAllowDeniedAction: async () => {},
        agentSessionLiveReplyApproval: async () => {
          throw new Error("native reply failed");
        },
        agentSessionLiveReplyQuestion: async () => {},
      },
    });

    const session = getSession(sessionsRef);
    await expect(
      actions.replyAgentApproval(session, readPendingApproval(session, "perm-1"), "approve_once"),
    ).rejects.toThrow("native reply failed");
    expect(getSession(sessionsRef).pendingApprovals).toEqual([request]);
  });
});
