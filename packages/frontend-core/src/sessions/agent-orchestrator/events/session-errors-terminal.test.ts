import { describe, expect, test } from "bun:test";
import { agentSessionIdentityKey } from "../../../lib/agent-session-identity";
import { createSessionTurnMetadata } from "../support/session-turn-metadata";
import { createSessionTurnTiming } from "../support/session-turn-timing";
import {
  buildSession,
  createRecordingSessionTodosUpdater,
  createSessionsRef,
  findSession,
  getLastSessionMessage,
  getSessionMessages,
  observeSession,
} from "./session-events-test-harness";

const READ_APPROVAL = {
  requestId: "perm-1",
  requestType: "permission_grant" as const,
  title: "Approve permission: read",
  summary: "Approval request for read.",
  affectedPaths: ["*.md"],
  action: { name: "read" },
  mutation: "read_only" as const,
  supportedReplyOutcomes: ["approve_once" as const, "approve_session" as const, "reject" as const],
};
const CONFIRM_QUESTION = {
  requestId: "question-1",
  questions: [
    { header: "Confirm", question: "Confirm", options: [], multiple: false, custom: false },
  ],
};

describe("agent-orchestrator session errors and terminal state", () => {
  test("shows a recoverable turn error and accepts the following idle event", async () => {
    const { handleEvent, sessionsRef } = await observeSession();

    handleEvent({
      type: "turn_error",
      externalSessionId: "session-1",
      messageId: "result-error-1",
      message: "Attachment could not be processed.",
      timestamp: "2026-02-22T08:00:10.000Z",
    });

    expect(findSession(sessionsRef, "session-1")?.status).toBe("running");
    expect(getLastSessionMessage(sessionsRef)).toMatchObject({
      id: "result-error-1",
      content: "Attachment could not be processed.",
      meta: {
        kind: "session_notice",
        tone: "error",
        reason: "session_error",
        title: "Error",
      },
    });

    handleEvent({
      type: "session_idle",
      externalSessionId: "session-1",
      timestamp: "2026-02-22T08:00:11.000Z",
    });
    expect(findSession(sessionsRef, "session-1")?.status).toBe("idle");
  });

  test("starts queued turn timing after a recoverable turn error", async () => {
    const sessionsRef = createSessionsRef([buildSession()]);
    const session = findSession(sessionsRef, "session-1");
    if (!session) {
      throw new Error("Expected session");
    }
    const sessionKey = agentSessionIdentityKey(session);
    const turnMetadata = createSessionTurnMetadata();
    const turnTiming = createSessionTurnTiming();
    turnMetadata.recordModel(sessionKey, {
      providerId: "claude",
      modelId: "sonnet",
      runtimeKind: "claude",
    });
    turnTiming.recordTurnUserMessageTimestamp(sessionKey, "2026-02-22T08:00:00.000Z");

    const { handleEvent } = await observeSession(sessionsRef, {
      turnMetadata,
      recordTurnUserMessageTimestamp: turnTiming.recordTurnUserMessageTimestamp,
      resolveTurnDurationMs: turnTiming.resolveTurnDurationMs,
      clearTurnDuration: turnTiming.clearTurnDuration,
    });

    handleEvent({
      type: "turn_error",
      externalSessionId: "session-1",
      message: "Attachment could not be processed.",
      timestamp: "2026-02-22T08:00:10.000Z",
    });
    expect(turnMetadata.readModel(sessionKey)).toBeUndefined();
    handleEvent({
      type: "user_message",
      externalSessionId: "session-1",
      messageId: "queued-user",
      message: "Continue without it.",
      parts: [{ kind: "text", text: "Continue without it." }],
      timestamp: "2026-02-22T08:00:11.000Z",
      state: "queued",
    });
    handleEvent({
      type: "assistant_message",
      externalSessionId: "session-1",
      messageId: "queued-answer",
      message: "Done.",
      timestamp: "2026-02-22T08:00:13.000Z",
    });

    expect(findSession(sessionsRef, "session-1")?.status).toBe("running");
    expect(getLastSessionMessage(sessionsRef)).toMatchObject({
      id: "queued-answer",
      meta: {
        kind: "assistant",
        durationMs: 2_000,
      },
    });
  });

  test("removes a running compaction notice when the compact turn fails", async () => {
    const { handleEvent, sessionsRef } = await observeSession();

    handleEvent({
      type: "session_compaction_started",
      externalSessionId: "session-1",
      timestamp: "2026-02-22T08:00:09.000Z",
      messageId: "compact-live",
      message: "Session compaction started.",
    });
    handleEvent({
      type: "turn_error",
      externalSessionId: "session-1",
      message: "Compaction failed.",
      timestamp: "2026-02-22T08:00:10.000Z",
    });
    handleEvent({
      type: "session_idle",
      externalSessionId: "session-1",
      timestamp: "2026-02-22T08:00:11.000Z",
    });

    expect(findSession(sessionsRef, "session-1")?.status).toBe("idle");
    expect(
      getSessionMessages(sessionsRef).some(
        (message) =>
          message.meta?.kind === "session_notice" &&
          message.meta.reason === "session_compacted" &&
          message.meta.compactionStatus === "running",
      ),
    ).toBe(false);
    expect(getLastSessionMessage(sessionsRef)).toMatchObject({
      content: "Compaction failed.",
      meta: {
        kind: "session_notice",
        tone: "error",
        reason: "session_error",
        title: "Error",
      },
    });
  });

  test("records session_error, clears blocking input, and keeps background questions", async () => {
    const sessionsRef = createSessionsRef([
      buildSession({
        pendingApprovals: [READ_APPROVAL],
        pendingQuestions: [
          CONFIRM_QUESTION,
          {
            requestId: "background-question",
            blocking: false,
            questions: [
              {
                header: "Environment",
                question: "Which environment?",
                options: [],
                multiple: false,
                custom: true,
              },
            ],
          },
        ],
      }),
    ]);

    const { handleEvent } = await observeSession(sessionsRef);

    handleEvent({
      type: "session_error",
      externalSessionId: "session-1",
      message: '{"message":"Aborted"}',
      timestamp: "2026-02-22T08:00:10.000Z",
    });

    expect(findSession(sessionsRef, "session-1")?.status).toBe("error");
    expect(findSession(sessionsRef, "session-1")?.pendingApprovals).toHaveLength(0);
    expect(findSession(sessionsRef, "session-1")?.pendingQuestions).toEqual([
      expect.objectContaining({ requestId: "background-question", blocking: false }),
    ]);
    const lastMessage = getLastSessionMessage(sessionsRef);
    expect(lastMessage?.content).toBe("Aborted");
    expect(lastMessage?.meta).toEqual({
      kind: "session_notice",
      tone: "error",
      reason: "session_error",
      title: "Error",
    });
  });

  test("keeps a terminal session error after the following finished event", async () => {
    const { handleEvent, sessionsRef } = await observeSession();

    handleEvent({
      type: "session_error",
      externalSessionId: "session-1",
      message: "SDK stream failed.",
      timestamp: "2026-02-22T08:00:10.000Z",
    });
    handleEvent({
      type: "session_finished",
      externalSessionId: "session-1",
      timestamp: "2026-02-22T08:00:11.000Z",
      message: "Session finished.",
    });

    expect(findSession(sessionsRef, "session-1")?.status).toBe("error");
    expect(getLastSessionMessage(sessionsRef)).toMatchObject({
      content: "SDK stream failed.",
      meta: {
        kind: "session_notice",
        tone: "error",
        reason: "session_error",
        title: "Error",
      },
    });
  });

  test("renders a cancelled session notice when a user-requested stop aborts", async () => {
    const sessionsRef = createSessionsRef([
      buildSession({
        stopRequestedAt: "2026-02-22T08:00:09.000Z",
        messages: [
          {
            id: "compact-running",
            role: "system",
            content: "Session compaction started.",
            timestamp: "2026-02-22T08:00:07.000Z",
            meta: {
              kind: "session_notice",
              tone: "info",
              reason: "session_compacted",
              title: "Compacting",
              compactionStatus: "running",
            },
          },
          {
            id: "tool-running",
            role: "tool",
            content: "Tool todowrite running...",
            timestamp: "2026-02-22T08:00:08.000Z",
            meta: {
              kind: "tool",
              partId: "part-tool-running",
              callId: "call-tool-running",
              tool: "todowrite",
              toolType: "todo",
              status: "running",
            },
          },
        ],
        pendingApprovals: [READ_APPROVAL],
      }),
    ]);

    const { handleEvent } = await observeSession(sessionsRef);

    handleEvent({
      type: "session_error",
      externalSessionId: "session-1",
      message: '{"message":"Aborted"}',
      timestamp: "2026-02-22T08:00:10.000Z",
    });

    const lastMessage = getLastSessionMessage(sessionsRef);
    expect(lastMessage?.content).toBe("Session stopped at your request.");
    expect(lastMessage?.meta).toEqual({
      kind: "session_notice",
      tone: "cancelled",
      reason: "user_stopped",
      title: "Stopped",
    });
    const toolMessage = getSessionMessages(sessionsRef).find(
      (message) => message.id === "tool-running",
    );
    expect(toolMessage?.meta?.kind).toBe("tool");
    if (toolMessage?.meta?.kind !== "tool") {
      throw new Error("Expected tool metadata");
    }
    expect(toolMessage.meta.status).toBe("error");
    expect(toolMessage.meta.error).toBe("Aborted");
    expect(findSession(sessionsRef, "session-1")?.status).toBe("stopped");
    expect(findSession(sessionsRef, "session-1")?.stopRequestedAt).toBeNull();
    expect(
      getSessionMessages(sessionsRef).some(
        (message) =>
          message.meta?.kind === "session_notice" &&
          message.meta.reason === "session_compacted" &&
          message.meta.compactionStatus === "running",
      ),
    ).toBe(false);
  });

  test("handles todo updates and terminal finish", async () => {
    const todosRecorder = createRecordingSessionTodosUpdater();
    const sessionsRef = createSessionsRef([buildSession()]);

    const { handleEvent } = await observeSession(sessionsRef, {
      updateSessionTodos: todosRecorder.updateSessionTodos,
    });

    handleEvent({
      type: "session_todos_updated",
      externalSessionId: "session-1",
      todos: [{ id: "todo-1", content: "Do it", status: "pending", priority: "high" }],
      timestamp: "2026-02-22T08:00:03.000Z",
    });
    handleEvent({
      type: "session_finished",
      externalSessionId: "session-1",
      timestamp: "2026-02-22T08:00:04.000Z",
      message: "Session finished.",
    });

    expect(todosRecorder.getTodos()).toHaveLength(1);
    expect(findSession(sessionsRef, "session-1")?.status).toBe("idle");
  });

  test("does not update runtime todos when the observed session is gone", async () => {
    const todosRecorder = createRecordingSessionTodosUpdater();
    const sessionsRef = createSessionsRef([buildSession()]);

    const { handleEvent } = await observeSession(sessionsRef, {
      updateSessionTodos: todosRecorder.updateSessionTodos,
    });
    sessionsRef.current = createSessionsRef([]).current;

    handleEvent({
      type: "session_todos_updated",
      externalSessionId: "session-1",
      todos: [{ id: "todo-1", content: "Do it", status: "pending", priority: "high" }],
      timestamp: "2026-02-22T08:00:03.000Z",
    });

    expect(todosRecorder.getTodos()).toEqual([]);
  });

  test("renders a cancelled session notice when a user-requested stop finishes normally", async () => {
    const sessionsRef = createSessionsRef([
      buildSession({
        stopRequestedAt: "2026-02-22T08:00:09.000Z",
        messages: [
          {
            id: "tool-running",
            role: "tool",
            content: "Tool todowrite running...",
            timestamp: "2026-02-22T08:00:08.000Z",
            meta: {
              kind: "tool",
              partId: "part-tool-running",
              callId: "call-tool-running",
              tool: "todowrite",
              toolType: "todo",
              status: "running",
            },
          },
        ],
        pendingApprovals: [READ_APPROVAL],
        pendingQuestions: [CONFIRM_QUESTION],
      }),
    ]);

    const { handleEvent } = await observeSession(sessionsRef);

    handleEvent({
      type: "session_finished",
      externalSessionId: "session-1",
      timestamp: "2026-02-22T08:00:10.000Z",
      message: "Session stopped",
    });

    const lastMessage = getLastSessionMessage(sessionsRef);
    expect(lastMessage?.content).toBe("Session stopped at your request.");
    expect(lastMessage?.meta).toEqual({
      kind: "session_notice",
      tone: "cancelled",
      reason: "user_stopped",
      title: "Stopped",
    });
    const toolMessage = getSessionMessages(sessionsRef).find(
      (message) => message.id === "tool-running",
    );
    expect(toolMessage?.meta?.kind).toBe("tool");
    if (toolMessage?.meta?.kind !== "tool") {
      throw new Error("Expected tool metadata");
    }
    expect(toolMessage.meta.status).toBe("error");
    expect(toolMessage.meta.error).toBe("Session stopped at your request.");
    expect(findSession(sessionsRef, "session-1")?.stopRequestedAt).toBeNull();
    expect(findSession(sessionsRef, "session-1")?.pendingApprovals).toHaveLength(0);
    expect(findSession(sessionsRef, "session-1")?.pendingQuestions).toHaveLength(0);
    expect(findSession(sessionsRef, "session-1")?.status).toBe("stopped");
  });

  test("keeps real failures on the error path even when stop intent was set", async () => {
    const sessionsRef = createSessionsRef([
      buildSession({
        stopRequestedAt: "2026-02-22T08:00:09.000Z",
      }),
    ]);

    const { handleEvent } = await observeSession(sessionsRef);

    handleEvent({
      type: "session_error",
      externalSessionId: "session-1",
      message: "Permission denied",
      timestamp: "2026-02-22T08:00:10.000Z",
    });

    expect(findSession(sessionsRef, "session-1")?.status).toBe("error");
    expect(
      getSessionMessages(sessionsRef).some((message) =>
        message.content.includes("Session stopped at your request."),
      ),
    ).toBe(false);
    const lastMessage = getLastSessionMessage(sessionsRef);
    expect(lastMessage?.content).toBe("Permission denied");
    expect(lastMessage?.meta).toEqual({
      kind: "session_notice",
      tone: "error",
      reason: "session_error",
      title: "Error",
    });
  });
});
