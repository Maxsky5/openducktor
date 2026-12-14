import { describe, expect, mock, test } from "bun:test";
import {
  agentRuntimeEventSchema,
  agentSessionLiveSnapshotSchema,
  CODEX_APP_SERVER_SERVER_REQUEST_METHOD,
} from "@openducktor/contracts";
import type { AgentEvent } from "@openducktor/core";
import {
  codexSessionRuntimeRef,
  codexStartSessionInput,
  codexThreadFixture,
  codexTurnFixture,
  codexUserMessageInput,
  createAdapterWithTransport,
  createHarness,
  flushCodexAdapterWork,
  RecordingTransport,
  waitForEvent,
  TEST_RUNNER_ID,
} from "./codex-app-server-adapter.test-harness";
import type { CodexJsonRpcRequest } from "./index";
import { z } from "zod";

const runtimeEventReceivedAt = "2026-07-06T12:00:00.000Z";

type RuntimeEventInput = {
  runtimeId: string;
  kind: "notification" | "server_request";
  message: unknown;
};

type RuntimeListener = (event: RuntimeEventInput) => void;

const withRuntimeReceivedAt = (event: RuntimeEventInput) => ({
  ...event,
  receivedAt: runtimeEventReceivedAt,
});

type ApprovalRequiredEvent = {
  type: "approval_required";
  requestId: string;
  requestType: string;
};

const isApprovalRequiredEvent = <Event>(event: Event): event is Event & ApprovalRequiredEvent => {
  const parsed = agentRuntimeEventSchema.safeParse(event);
  return parsed.success && parsed.data.type === "approval_required";
};

const isQuestionRequiredEvent = (
  event: AgentEvent,
): event is Extract<AgentEvent, { type: "question_required" }> =>
  event.type === "question_required";

const isSessionErrorEvent = (
  event: AgentEvent,
): event is Extract<AgentEvent, { type: "session_error" }> => event.type === "session_error";

class ReloadedParentWithChildTransport extends RecordingTransport {
  async request(request: CodexJsonRpcRequest) {
    if (request.method === "thread/loaded/list") {
      this.calls.push(request);
      return { data: ["parent-thread", "child-thread"], nextCursor: null };
    }
    if (request.method === "thread/list") {
      this.calls.push(request);
      const { sourceKinds } = request.params;
      const includesSubagents = Array.isArray(sourceKinds) && sourceKinds.includes("subAgent");
      return {
        data: [
          codexThreadFixture({
            id: "parent-thread",
            createdAt: 1,
            preview: "Parent",
            status: { type: "active", activeFlags: [] },
          }),
          ...(includesSubagents
            ? [
                codexThreadFixture({
                  id: "child-thread",
                  createdAt: 2,
                  preview: "Child",
                  status: { type: "active", activeFlags: ["waitingOnApproval"] },
                  parentThreadId: "parent-thread",
                  source: {
                    subAgent: {
                      thread_spawn: {
                        parent_thread_id: "parent-thread",
                        depth: 1,
                        agent_path: "/root/explorer",
                        agent_nickname: "Explorer",
                        agent_role: "explorer",
                      },
                    },
                  },
                }),
              ]
            : []),
        ],
        nextCursor: null,
        backwardsCursor: null,
      };
    }
    return super.request(request);
  }
}

const requireTransport = (transports: Map<string, RecordingTransport>): RecordingTransport => {
  const transport = transports.get("runtime-live");
  if (!transport) throw new Error("Expected the runtime transport.");
  return transport;
};

describe("CodexAppServerAdapter approvals", () => {
  test("routes a child approval after reload discovers the subagent thread", async () => {
    const streamListeners: RuntimeListener[] = [];
    const subscribeEvents = mock((_runtimeId: string, listener) => {
      streamListeners.push((event) => listener(withRuntimeReceivedAt(event)));
      return () => {};
    });
    const respondServerRequest = mock(async () => {});
    const transport = new ReloadedParentWithChildTransport("runtime-live", false);
    const adapter = createAdapterWithTransport(transport, {
      subscribeEvents,
      respondServerRequest,
    });

    const events: AgentEvent[] = [];
    await adapter.subscribeEvents(codexSessionRuntimeRef("parent-thread"), (event) =>
      events.push(event),
    );

    streamListeners[0]?.({
      runtimeId: "runtime-live",
      kind: "server_request",
      message: {
        id: 0,
        method: CODEX_APP_SERVER_SERVER_REQUEST_METHOD.ITEM_COMMAND_EXECUTION_REQUEST_APPROVAL,
        params: {
          threadId: "child-thread",
          turnId: "child-turn",
          itemId: "child-command",
          startedAtMs: 1,
          environmentId: "local",
          command: "pwd",
          cwd: "/repo",
          commandActions: [{ type: "unknown", command: "pwd" }],
        },
      },
    });

    const approval = await waitForEvent(events, isApprovalRequiredEvent);
    expect(approval).toMatchObject({
      externalSessionId: "parent-thread",
      childExternalSessionId: "child-thread",
      parentExternalSessionId: "parent-thread",
    });
    expect(approval.requestId).not.toBe("0");

    await adapter.replyLiveApproval({
      runtimeId: "runtime-live",
      externalSessionId: "parent-thread",
      requestId: approval.requestId,
      outcome: "approve_once",
    });

    expect(respondServerRequest).toHaveBeenCalledWith(
      "runtime-live",
      0,
      { decision: "accept" },
      undefined,
      expect.any(Function),
    );
  });

  test("emits a session error for streamed server requests missing a thread identifier", async () => {
    const streamListeners: RuntimeListener[] = [];
    const subscribeEvents = mock((_runtimeId: string, listener) => {
      streamListeners.push((event) => listener(withRuntimeReceivedAt(event)));
      return () => {};
    });
    const { adapter } = createHarness({ subscribeEvents });

    await adapter.startSession(codexStartSessionInput());

    const events: AgentEvent[] = [];
    const unsubscribe = await adapter.subscribeEvents(
      codexSessionRuntimeRef("thread/start-runtime-live"),
      (event) => events.push(event),
    );

    streamListeners[0]?.({
      runtimeId: "runtime-live",
      kind: "server_request",
      message: { id: 71, method: "attestation/generate", params: {} },
    });

    await waitForEvent(
      events,
      (event) =>
        isSessionErrorEvent(event) && event.message.includes("missing a thread identifier"),
    );
    unsubscribe();
  });

  test("surfaces legacy exec command approvals routed by conversationId", async () => {
    const streamListeners: RuntimeListener[] = [];
    const subscribeEvents = mock((_runtimeId: string, listener) => {
      streamListeners.push((event) => listener(withRuntimeReceivedAt(event)));
      return () => {};
    });
    const { adapter, respondServerRequest } = createHarness({ subscribeEvents });

    await adapter.startSession(codexStartSessionInput());

    const events: AgentEvent[] = [];
    const unsubscribe = await adapter.subscribeEvents(
      codexSessionRuntimeRef("thread/start-runtime-live"),
      (event) => events.push(event),
    );

    streamListeners[0]?.({
      runtimeId: "runtime-live",
      kind: "server_request",
      message: {
        id: "legacy-exec-approval-1",
        method: CODEX_APP_SERVER_SERVER_REQUEST_METHOD.EXEC_COMMAND_APPROVAL,
        params: {
          conversationId: "thread/start-runtime-live",
          callId: "call-1",
          approvalId: null,
          command: ["curl", "-I", "https://example.com"],
          cwd: "/repo",
          reason: "Need network access.",
          parsedCmd: [],
        },
      },
    });

    const approval = await waitForEvent(events, isApprovalRequiredEvent);
    expect(approval).toMatchObject({
      requestType: "command_execution",
      title: "Bash approval requested",
      summary: "Need network access.",
      mutation: "unknown",
      action: { name: "Bash" },
      command: { command: "curl -I https://example.com", workingDirectory: "/repo" },
    });
    expect(approval.requestId).not.toBe("legacy-exec-approval-1");
    expect(approval).not.toHaveProperty("details");
    expect(respondServerRequest).not.toHaveBeenCalled();
    unsubscribe();
  });

  test("surfaces and resolves Codex permission approvals with string request ids", async () => {
    const requestResolved = Promise.withResolvers<void>();
    const respondServerRequest = mock(async (_runtimeId: string, requestId: string | number) => {
      if (requestId === "permission-request-1") {
        requestResolved.resolve();
      }
    });
    const streamListeners: RuntimeListener[] = [];
    const subscribeEvents = mock((_runtimeId: string, listener) => {
      streamListeners.push((event) => listener(withRuntimeReceivedAt(event)));
      return () => {};
    });
    const { adapter } = createHarness({ respondServerRequest, subscribeEvents });

    await adapter.startSession(codexStartSessionInput());
    const events: AgentEvent[] = [];
    const unsubscribe = await adapter.subscribeEvents(
      codexSessionRuntimeRef("thread/start-runtime-live"),
      (event) => events.push(event),
    );

    streamListeners[0]?.({
      runtimeId: "runtime-live",
      kind: "server_request",
      message: {
        id: "permission-request-1",
        method: CODEX_APP_SERVER_SERVER_REQUEST_METHOD.ITEM_PERMISSIONS_REQUEST_APPROVAL,
        params: {
          threadId: "thread/start-runtime-live",
          turnId: "turn-permission",
          itemId: "permission-item-1",
          startedAtMs: 1,
          environmentId: "local",
          cwd: "/repo",
          reason: "Need one-time network access.",
          permissions: {
            network: { enabled: true },
            fileSystem: null,
          },
        },
      },
    });

    const approval = await waitForEvent(events, isApprovalRequiredEvent);
    expect(approval).toMatchObject({
      requestType: "permission_grant",
      title: "Permission approval requested",
      summary: "Need one-time network access.",
      mutation: "unknown",
    });
    expect(approval.requestId).not.toBe("permission-request-1");
    expect(approval).not.toHaveProperty("details");

    await adapter.replyApproval({
      ...codexSessionRuntimeRef("thread/start-runtime-live"),
      externalSessionId: "thread/start-runtime-live",
      requestId: approval.requestId,
      outcome: "approve_once",
    });

    await requestResolved.promise;
    expect(respondServerRequest).toHaveBeenCalledWith(
      "runtime-live",
      "permission-request-1",
      { permissions: { network: { enabled: true } }, scope: "turn" },
      undefined,
      expect.any(Function),
    );
    unsubscribe();
  });

  test("rejects a concurrent duplicate reply to one pending approval", async () => {
    const firstReplyStarted = Promise.withResolvers<void>();
    const allowFirstReply = Promise.withResolvers<void>();
    let responseCount = 0;
    const respondServerRequest = mock(async () => {
      responseCount += 1;
      if (responseCount === 1) {
        firstReplyStarted.resolve();
        await allowFirstReply.promise;
      }
    });
    const streamListeners: RuntimeListener[] = [];
    const subscribeEvents = mock((_runtimeId: string, listener) => {
      streamListeners.push((event) => listener(withRuntimeReceivedAt(event)));
      return () => undefined;
    });
    const { adapter } = createHarness({ respondServerRequest, subscribeEvents });
    await adapter.startSession(codexStartSessionInput());
    const events: AgentEvent[] = [];
    await adapter.subscribeEvents(codexSessionRuntimeRef("thread/start-runtime-live"), (event) =>
      events.push(event),
    );
    streamListeners[0]?.({
      runtimeId: "runtime-live",
      kind: "server_request",
      message: {
        id: 72,
        method: "item/fileChange/requestApproval",
        params: {
          itemId: "item-concurrent-approval",
          startedAtMs: 1,
          threadId: "thread/start-runtime-live",
          turnId: "turn-concurrent-approval",
        },
      },
    });
    const approval = await waitForEvent(events, isApprovalRequiredEvent);
    const reply = {
      runtimeId: "runtime-live",
      externalSessionId: "thread/start-runtime-live",
      requestId: approval.requestId,
      outcome: "approve_once" as const,
    };

    const firstReply = adapter.replyLiveApproval(reply);
    await firstReplyStarted.promise;
    try {
      await expect(adapter.replyLiveApproval(reply)).rejects.toThrow(
        `Codex approval request '${approval.requestId}' already has a reply in flight.`,
      );
      expect(respondServerRequest).toHaveBeenCalledTimes(1);
    } finally {
      allowFirstReply.resolve();
      await firstReply;
    }
  });

  test("sends a secret answer to Codex and keeps it out of the transcript", async () => {
    const respondServerRequest = mock(async () => undefined);
    const streamListeners: RuntimeListener[] = [];
    const subscribeEvents = mock((_runtimeId: string, listener) => {
      streamListeners.push((event) => listener(withRuntimeReceivedAt(event)));
      return () => undefined;
    });
    const { adapter } = createHarness({ respondServerRequest, subscribeEvents });
    await adapter.startSession(codexStartSessionInput());
    const events: AgentEvent[] = [];
    await adapter.subscribeEvents(codexSessionRuntimeRef("thread/start-runtime-live"), (event) =>
      events.push(event),
    );
    streamListeners[0]?.({
      runtimeId: "runtime-live",
      kind: "server_request",
      message: {
        id: 74,
        method: CODEX_APP_SERVER_SERVER_REQUEST_METHOD.ITEM_TOOL_REQUEST_USER_INPUT,
        params: {
          autoResolutionMs: null,
          isBlocking: true,
          threadId: "thread/start-runtime-live",
          turnId: "turn-secret-question",
          itemId: "question-item",
          questions: [
            {
              id: "token",
              header: "Token",
              question: "Paste the deploy token",
              isOther: false,
              isSecret: true,
              options: null,
            },
            {
              id: "region",
              header: "Region",
              question: "Which region?",
              isOther: false,
              isSecret: false,
              options: null,
            },
          ],
        },
      },
    });
    const question = await waitForEvent(events, isQuestionRequiredEvent);
    expect(question.questions.map(({ secret }) => secret)).toEqual([true, undefined]);

    const completed = await adapter.replyLiveQuestion({
      runtimeId: "runtime-live",
      externalSessionId: "thread/start-runtime-live",
      requestId: question.requestId,
      answers: [["s3cr3t"], ["eu-west"]],
    });

    expect(respondServerRequest).toHaveBeenCalledWith(
      "runtime-live",
      74,
      { answers: { token: { answers: ["s3cr3t"] }, region: { answers: ["eu-west"] } } },
      undefined,
    );
    expect(JSON.stringify(completed)).not.toContain("s3cr3t");
    expect(completed).toMatchObject({
      type: "assistant_part",
      part: {
        output: JSON.stringify({
          answers: { token: { answers: ["[hidden]"] }, region: { answers: ["eu-west"] } },
        }),
      },
    });
  });

  test("rejects a concurrent duplicate reply to one pending question", async () => {
    const firstReplyStarted = Promise.withResolvers<void>();
    const allowFirstReply = Promise.withResolvers<void>();
    let responseCount = 0;
    const respondServerRequest = mock(async () => {
      responseCount += 1;
      if (responseCount === 1) {
        firstReplyStarted.resolve();
        await allowFirstReply.promise;
      }
    });
    const streamListeners: RuntimeListener[] = [];
    const subscribeEvents = mock((_runtimeId: string, listener) => {
      streamListeners.push((event) => listener(withRuntimeReceivedAt(event)));
      return () => undefined;
    });
    const { adapter } = createHarness({ respondServerRequest, subscribeEvents });
    await adapter.startSession(codexStartSessionInput());
    const events: AgentEvent[] = [];
    await adapter.subscribeEvents(codexSessionRuntimeRef("thread/start-runtime-live"), (event) =>
      events.push(event),
    );
    streamListeners[0]?.({
      runtimeId: "runtime-live",
      kind: "server_request",
      message: {
        id: 73,
        method: CODEX_APP_SERVER_SERVER_REQUEST_METHOD.ITEM_TOOL_REQUEST_USER_INPUT,
        params: {
          autoResolutionMs: null,
          isBlocking: true,
          threadId: "thread/start-runtime-live",
          turnId: "turn-concurrent-question",
          itemId: "question-item",
          questions: [
            {
              id: "question-1",
              header: "Confirm",
              question: "Continue?",
              isOther: false,
              isSecret: false,
              options: null,
            },
          ],
        },
      },
    });
    const question = await waitForEvent(events, isQuestionRequiredEvent);
    const requestId = question.requestId;
    const reply = {
      runtimeId: "runtime-live",
      externalSessionId: "thread/start-runtime-live",
      requestId,
      answers: [["yes"]],
    };

    const firstReply = adapter.replyLiveQuestion(reply);
    await firstReplyStarted.promise;
    try {
      await expect(adapter.replyLiveQuestion(reply)).rejects.toThrow(
        `Codex question request '${requestId}' already has a reply in flight.`,
      );
      expect(respondServerRequest).toHaveBeenCalledTimes(1);
    } finally {
      allowFirstReply.resolve();
      await firstReply;
    }
  });

  test("keeps an approval retryable when the native reply fails", async () => {
    let responseCount = 0;
    const respondServerRequest = mock(async () => {
      responseCount += 1;
      if (responseCount === 1) {
        throw new Error("native approval reply failed");
      }
    });
    const streamListeners: RuntimeListener[] = [];
    const subscribeEvents = mock((_runtimeId: string, listener) => {
      streamListeners.push((event) => listener(withRuntimeReceivedAt(event)));
      return () => undefined;
    });
    const { adapter } = createHarness({ respondServerRequest, subscribeEvents });
    await adapter.startSession(codexStartSessionInput());
    const events: AgentEvent[] = [];
    await adapter.subscribeEvents(codexSessionRuntimeRef("thread/start-runtime-live"), (event) =>
      events.push(event),
    );
    streamListeners[0]?.({
      runtimeId: "runtime-live",
      kind: "server_request",
      message: {
        id: 74,
        method: "item/fileChange/requestApproval",
        params: {
          itemId: "item-retry-approval",
          startedAtMs: 1,
          threadId: "thread/start-runtime-live",
          turnId: "turn-retry-approval",
        },
      },
    });
    const approval = await waitForEvent(events, isApprovalRequiredEvent);
    const reply = {
      runtimeId: "runtime-live",
      externalSessionId: "thread/start-runtime-live",
      requestId: approval.requestId,
      outcome: "approve_once" as const,
    };

    await expect(adapter.replyLiveApproval(reply)).rejects.toThrow("native approval reply failed");
    expect(adapter.listLiveSessionSnapshots("runtime-live")[0]?.pendingApprovals).toContainEqual(
      expect.objectContaining({ requestId: approval.requestId }),
    );

    await adapter.replyLiveApproval(reply);
    expect(respondServerRequest).toHaveBeenCalledTimes(2);
    expect(adapter.listLiveSessionSnapshots("runtime-live")[0]?.pendingApprovals).toHaveLength(0);
  });

  test("keeps a question retryable when the native reply fails", async () => {
    let responseCount = 0;
    const respondServerRequest = mock(async () => {
      responseCount += 1;
      if (responseCount === 1) {
        throw new Error("native question reply failed");
      }
    });
    const streamListeners: RuntimeListener[] = [];
    const subscribeEvents = mock((_runtimeId: string, listener) => {
      streamListeners.push((event) => listener(withRuntimeReceivedAt(event)));
      return () => undefined;
    });
    const { adapter } = createHarness({ respondServerRequest, subscribeEvents });
    await adapter.startSession(codexStartSessionInput());
    const events: AgentEvent[] = [];
    await adapter.subscribeEvents(codexSessionRuntimeRef("thread/start-runtime-live"), (event) =>
      events.push(event),
    );
    streamListeners[0]?.({
      runtimeId: "runtime-live",
      kind: "server_request",
      message: {
        id: 75,
        method: CODEX_APP_SERVER_SERVER_REQUEST_METHOD.ITEM_TOOL_REQUEST_USER_INPUT,
        params: {
          autoResolutionMs: null,
          isBlocking: true,
          threadId: "thread/start-runtime-live",
          turnId: "turn-retry-question",
          itemId: "question-item-retry",
          questions: [
            {
              id: "question-retry",
              header: "Confirm",
              question: "Continue?",
              isOther: false,
              isSecret: false,
              options: null,
            },
          ],
        },
      },
    });
    const question = await waitForEvent(events, isQuestionRequiredEvent);
    const requestId = question.requestId;
    const reply = {
      runtimeId: "runtime-live",
      externalSessionId: "thread/start-runtime-live",
      requestId,
      answers: [["yes"]],
    };

    await expect(adapter.replyLiveQuestion(reply)).rejects.toThrow("native question reply failed");
    expect(adapter.listLiveSessionSnapshots("runtime-live")[0]?.pendingQuestions).toContainEqual(
      expect.objectContaining({ requestId }),
    );
    const failedReplyHistory = await adapter.loadSessionHistory(
      codexSessionRuntimeRef("thread/start-runtime-live"),
    );
    expect(failedReplyHistory).toContainEqual(
      expect.objectContaining({
        messageId: `codex-question-${question.requestInstanceId}`,
        parts: [expect.objectContaining({ kind: "tool", status: "running" })],
      }),
    );

    await adapter.replyLiveQuestion(reply);
    expect(respondServerRequest).toHaveBeenCalledTimes(2);
    expect(adapter.listLiveSessionSnapshots("runtime-live")[0]?.pendingQuestions).toHaveLength(0);
  });

  test("preserves initial-turn approvals for late listeners and runtime snapshots", async () => {
    const streamListeners: RuntimeListener[] = [];
    const subscribeEvents = mock((_runtimeId: string, listener) => {
      streamListeners.push((event) => listener(withRuntimeReceivedAt(event)));
      return () => undefined;
    });
    const { adapter, transports } = createHarness({ subscribeEvents }, { deferTurnStart: true });
    await adapter.prepareRuntime("runtime-live");

    await adapter.startSession(codexStartSessionInput());
    // The turn stays in progress, so its server requests stay pending.
    requireTransport(transports).turnStartDeferred.resolve({
      turn: codexTurnFixture({ id: "turn-approval-initial", items: [], status: "inProgress" }),
    });
    await adapter.sendUserMessage(
      codexUserMessageInput({
        externalSessionId: "thread/start-runtime-live",
        parts: [{ kind: "text", text: "Start now" }],
      }),
    );
    streamListeners[0]?.({
      runtimeId: "runtime-live",
      kind: "server_request",
      message: {
        id: 31,
        method: "item/fileChange/requestApproval",
        params: {
          itemId: "item-approval-initial",
          startedAtMs: 1,
          threadId: "thread/start-runtime-live",
          turnId: "turn-approval-initial",
        },
      },
    });
    const replayedEvents: AgentEvent[] = [];
    await adapter.subscribeEvents(codexSessionRuntimeRef("thread/start-runtime-live"), (event) =>
      replayedEvents.push(event),
    );
    const approval = await waitForEvent(replayedEvents, isApprovalRequiredEvent);

    const snapshot = await adapter.readSessionRuntimeSnapshot({
      runnerId: TEST_RUNNER_ID,
      workspaceId: "repo",
      runtimeKind: "codex",
      workingDirectory: "/repo",
      externalSessionId: "thread/start-runtime-live",
    });
    expect(snapshot.availability).toBe("runtime");
    expect(snapshot.classification).toBe("waiting_for_permission");
    expect(snapshot.pendingApprovals).toHaveLength(1);
    const requestId = approval.requestId;
    expect(requestId).toMatch(/^pending-/);
    expect(requestId).not.toBe("31");
    expect(snapshot.pendingApprovals).toContainEqual(expect.objectContaining({ requestId }));
    const liveSnapshot = adapter.listLiveSessionSnapshots("runtime-live")[0];
    expect(liveSnapshot).toBeDefined();
    expect(liveSnapshot?.pendingApprovals[0]).not.toHaveProperty("requestInstanceId");
    expect(liveSnapshot?.pendingApprovals[0]).not.toHaveProperty("metadata");
    expect(agentSessionLiveSnapshotSchema.parse(liveSnapshot)).toEqual(liveSnapshot);
    expect(() =>
      agentSessionLiveSnapshotSchema.parse({
        ...liveSnapshot,
        pendingApprovals: [
          { ...liveSnapshot?.pendingApprovals[0], requestInstanceId: "private-native-route" },
        ],
      }),
    ).toThrow();
  });

  test.each([
    ["its turn ends", "turn/completed", "turn-question"],
    ["a new turn starts", "turn/started", "turn-next"],
  ] as const)("drops a pending Codex question when %s", async (_case, boundary, boundaryTurnId) => {
    const streamListeners: RuntimeListener[] = [];
    const subscribeEvents = mock((_runtimeId: string, listener) => {
      streamListeners.push((event) => listener(withRuntimeReceivedAt(event)));
      return () => undefined;
    });
    const { adapter, transports } = createHarness({ subscribeEvents }, { deferTurnStart: true });
    await adapter.prepareRuntime("runtime-live");

    await adapter.startSession(codexStartSessionInput());
    // The turn stays in progress, so its server requests stay pending.
    requireTransport(transports).turnStartDeferred.resolve({
      turn: codexTurnFixture({ id: "turn-question", items: [], status: "inProgress" }),
    });
    const events: AgentEvent[] = [];
    await adapter.subscribeEvents(codexSessionRuntimeRef("thread/start-runtime-live"), (event) =>
      events.push(event),
    );
    await adapter.sendUserMessage(
      codexUserMessageInput({
        externalSessionId: "thread/start-runtime-live",
        parts: [{ kind: "text", text: "Start now" }],
      }),
    );
    streamListeners[0]?.({
      runtimeId: "runtime-live",
      kind: "server_request",
      message: {
        id: 36,
        method: "item/tool/requestUserInput",
        params: {
          autoResolutionMs: null,
          isBlocking: true,
          threadId: "thread/start-runtime-live",
          turnId: "turn-question",
          itemId: "item-1",
          questions: [
            {
              id: "question-1",
              header: "Confirm",
              question: "Continue?",
              isOther: false,
              isSecret: false,
              options: null,
            },
          ],
        },
      },
    });
    const question = await waitForEvent(events, isQuestionRequiredEvent);

    const snapshot = await adapter.readSessionRuntimeSnapshot({
      runnerId: TEST_RUNNER_ID,
      workspaceId: "repo",
      runtimeKind: "codex",
      workingDirectory: "/repo",
      externalSessionId: "thread/start-runtime-live",
    });
    expect(snapshot.classification).toBe("waiting_for_question");
    expect(snapshot.pendingQuestions).toHaveLength(1);
    const { requestId } = question;
    if (!requestId) {
      throw new Error("expected pending question");
    }
    expect(snapshot.pendingQuestions).toContainEqual(expect.objectContaining({ requestId }));

    const emitTurn = async (method: "turn/started" | "turn/completed", turnId: string) => {
      const status = method === "turn/started" ? "inProgress" : "interrupted";
      streamListeners[0]?.({
        runtimeId: "runtime-live",
        kind: "notification",
        message: {
          method,
          params: {
            threadId: "thread/start-runtime-live",
            turn: z.json().parse(codexTurnFixture({ id: turnId, items: [], status })),
          },
        },
      });
      await flushCodexAdapterWork();
    };
    // A late end of an earlier turn keeps the question of the current turn.
    await emitTurn("turn/completed", "turn-earlier");
    expect(adapter.listLiveSessionSnapshots("runtime-live")[0]?.pendingQuestions).toHaveLength(1);

    // Codex drops the requests without a notice at a turn start and at the end of their turn.
    await emitTurn(boundary, boundaryTurnId);
    expect(adapter.listLiveSessionSnapshots("runtime-live")[0]?.pendingQuestions).toEqual([]);
    expect(events).toContainEqual(
      expect.objectContaining({ type: "question_resolved", requestId }),
    );
    await expect(
      adapter.replyQuestion({
        ...codexSessionRuntimeRef("thread/start-runtime-live"),
        externalSessionId: "thread/start-runtime-live",
        requestId,
        answers: [["yes"]],
      }),
    ).rejects.toThrow(`Unknown Codex question request '${requestId}'.`);
  });

  test("rejects malformed approval request ids before replying to the Codex server", async () => {
    const { adapter, respondServerRequest } = createHarness();

    await expect(
      adapter.replyApproval({
        ...codexSessionRuntimeRef("thread/start-runtime-live"),
        externalSessionId: "thread/start-runtime-live",
        requestId: " ",
        outcome: "approve_once",
      }),
    ).rejects.toThrow("Codex approval request id must not be empty.");

    expect(respondServerRequest).toHaveBeenCalledTimes(0);
  });

  test("rejects malformed question request ids before replying to the Codex server", async () => {
    const { adapter, respondServerRequest } = createHarness();

    await expect(
      adapter.replyQuestion({
        ...codexSessionRuntimeRef("thread/start-runtime-live"),
        externalSessionId: "thread/start-runtime-live",
        requestId: " ",
        answers: [["yes"]],
      }),
    ).rejects.toThrow("Codex question request id must not be empty.");

    expect(respondServerRequest).toHaveBeenCalledTimes(0);
  });
});
