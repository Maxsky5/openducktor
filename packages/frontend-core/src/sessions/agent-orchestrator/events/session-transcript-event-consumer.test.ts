import { specPlanBuildWorkflow } from "@openducktor/workflows";

import { describe, expect, test } from "bun:test";
import { agentSessionIdentityKey } from "../../../lib/agent-session-identity";
import { hasUnfinishedLatestTurn } from "../../../lib/agent-session-interrupted-turn";
import type { AgentSessionLiveEnvelope, AgentSessionTranscriptEvent } from "@openducktor/contracts";
import { getAgentSession } from "../../agent-session-collection";
import { createSettingsSnapshotFixture } from "../../../test-support/shared-test-fixtures";
import { applyAgentSessionLiveDelta } from "../session-read-model/agent-session-live-projection";
import { loadSessionHistoryIntoStore } from "../history/session-history-loader";
import { createSessionHistoryReadGeneration } from "../history/session-history-read-generation";
import { createSessionTurnState } from "../support/session-turn-state";
import { historyToChatMessages } from "../support/session-history-chat-messages";
import type { UpdateSession } from "./session-event-types";
import {
  buildSession,
  createRecordingSessionTodosUpdater,
  createSessionsRef,
  createSessionUpdater,
  getSession,
  getSessionMessages,
} from "./session-events-test-harness";
import { createFeedbackFake } from "../../../test-support/feedback-fake";
import { createAgentSessionTranscriptEventConsumer } from "./session-transcript-events";
import { TEST_RUNNER_ID } from "../../../test-support/runner-fixture";

const sessionRef = {
  runnerId: TEST_RUNNER_ID,
  workspaceId: "workspace-1",
  runtimeKind: "codex",
  workingDirectory: "/tmp/repo",
  externalSessionId: "session-1",
} as const;

const createConsumerHarness = (
  batchWindowMs = 0,
  session = buildSession({ runtimeKind: "codex" }),
) => {
  const sessionsRef = createSessionsRef([session]);
  const updateSession = createSessionUpdater(sessionsRef);
  const guardedUpdateSession: UpdateSession = (identity, updater) =>
    updateSession(identity, updater);
  const { updateSessionTodos, getTodos } = createRecordingSessionTodosUpdater();
  const sessionTurnState = createSessionTurnState();
  const consumer = createAgentSessionTranscriptEventConsumer(
    {
      feedback: createFeedbackFake(),
      readSession: (identity) => getAgentSession(sessionsRef.current, identity),
      ensureSession: (identity, createSession) => {
        const current = getAgentSession(sessionsRef.current, identity);
        return current ?? createSession();
      },
      updateSession: guardedUpdateSession,
      updateSessionTodos,
      sessionTurnState,
    },
    { batchWindowMs },
  );
  return {
    getTodos,
    consumer: {
      ...consumer,
      handle: (event: AgentSessionTranscriptEvent, provenance?: "baseline" | "live") => {
        const envelope: Extract<AgentSessionLiveEnvelope, { type: "transcript_event" }> = {
          type: "transcript_event",
          event,
        };
        if (provenance) envelope.provenance = provenance;
        sessionsRef.current = applyAgentSessionLiveDelta({
          current: sessionsRef.current,
          envelope,
        });
        consumer.handle(event, provenance);
      },
    },
    sessionsRef,
    sessionTurnState,
  };
};

describe("agent session transcript event consumer", () => {
  test.each(["starting", "running", "idle", "stopped", "error"] as const)(
    "sets status to running from %s on session_started without adding a message",
    (status) => {
      const { consumer, sessionsRef } = createConsumerHarness(
        60_000,
        buildSession({
          runtimeKind: sessionRef.runtimeKind,
          status,
          runtimeStatusMessage: "Waiting for runtime",
          pendingUserMessageStartedAt: 123,
        }),
      );
      try {
        consumer.handle({
          type: "session_started",
          sessionRef,
          externalSessionId: sessionRef.externalSessionId,
          timestamp: "2026-07-10T10:00:01.000Z",
          message: "Session started",
        });
        const session = getSession(sessionsRef);
        expect(session.status).toBe("running");
        expect(session.runtimeStatusMessage).toBeNull();
        expect(session.pendingUserMessageStartedAt).toBeUndefined();
      } finally {
        consumer.close();
      }
      expect(getSessionMessages(sessionsRef)).toEqual([]);
    },
  );

  test("delivers the todo list to the session that sent it", () => {
    const { consumer, getTodos } = createConsumerHarness(60_000);
    const todo = {
      id: "todo-1",
      content: "Investigate live performance",
      status: "in_progress",
      priority: "high",
    } as const;
    try {
      consumer.handle({
        type: "session_todos_updated",
        sessionRef,
        externalSessionId: sessionRef.externalSessionId,
        timestamp: "2026-02-22T08:00:01.000Z",
        todos: [todo],
      });
    } finally {
      consumer.close();
    }
    expect(getTodos(sessionRef)).toEqual([todo]);
  });

  test.each([
    { text: "Before ", synthetic: false, expected: "Before after" },
    { text: "Corrected ", synthetic: false, expected: "Corrected after" },
    { text: "   ", synthetic: false, expected: "Before after" },
    { text: "Hidden ", synthetic: true, expected: "Before after" },
  ])(
    "appends queued text across a part with text '$text' and synthetic=$synthetic",
    ({ text, synthetic, expected }) => {
      const { consumer, sessionsRef } = createConsumerHarness(60_000);
      const base = {
        sessionRef,
        externalSessionId: sessionRef.externalSessionId,
        timestamp: "2026-02-22T08:00:01.000Z",
      };
      const messageId = "assistant-1";
      const append = (delta: string) =>
        consumer.handle({
          ...base,
          type: "assistant_delta",
          channel: "text",
          messageId,
          delta,
        });
      try {
        append("Before ");
        consumer.handle({
          ...base,
          type: "assistant_part",
          part: {
            kind: "text",
            messageId,
            partId: "assistant-1-text",
            text,
            synthetic,
            completed: false,
          },
        });
        append("af");
        append("ter");
        consumer.flushSession(sessionRef);
        expect(getSessionMessages(sessionsRef)).toMatchObject([
          { id: messageId, role: "assistant", content: expected },
        ]);
      } finally {
        consumer.close();
      }
    },
  );

  test("replaces a replayed reasoning part when an earlier section changes", () => {
    const { consumer, sessionsRef } = createConsumerHarness(60_000);
    try {
      for (const text of ["Summary\nDetail", "Summary updated\nDetail"]) {
        consumer.handle({
          type: "assistant_part",
          sessionRef,
          externalSessionId: sessionRef.externalSessionId,
          timestamp: "2026-02-22T08:00:01.000Z",
          part: {
            kind: "reasoning",
            messageId: "reply",
            partId: "thought",
            text,
            completed: false,
          },
        });
        consumer.flushSession(sessionRef);
      }
      expect(getSessionMessages(sessionsRef)).toMatchObject([
        { role: "thinking", content: "Summary updated\nDetail" },
      ]);
    } finally {
      consumer.close();
    }
  });

  test("combines queued assistant text before the next user message", () => {
    const { consumer, sessionsRef } = createConsumerHarness(60_000);
    try {
      for (const delta of ["Hello", " world"]) {
        consumer.handle({
          type: "assistant_delta",
          sessionRef,
          externalSessionId: sessionRef.externalSessionId,
          timestamp: "2026-02-22T08:00:01.000Z",
          messageId: "assistant-1",
          channel: "text",
          delta,
        });
      }
      expect(getSessionMessages(sessionsRef)).toEqual([]);

      consumer.handle({
        type: "user_message",
        sessionRef,
        externalSessionId: sessionRef.externalSessionId,
        timestamp: "2026-02-22T08:00:02.000Z",
        messageId: "user-1",
        message: "Continue",
        parts: [{ kind: "text", text: "Continue" }],
        state: "read",
        origin: { kind: "automation", name: "Nightly check" },
      });
      expect(getSessionMessages(sessionsRef)).toEqual([
        expect.objectContaining({ role: "assistant", content: "Hello world" }),
        expect.objectContaining({
          role: "user",
          content: "Continue",
          meta: expect.objectContaining({ origin: { kind: "automation", name: "Nightly check" } }),
        }),
      ]);
    } finally {
      consumer.close();
    }
  });

  test.each([
    ["baseline", "read", "active-submission"],
    ["live", "queued", "active-submission"],
    ["live", "read", "other-submission"],
  ] as const)(
    "keeps a pending submission for a %s %s message from %s",
    (provenance, state, submissionId) => {
      const session = buildSession({
        runtimeKind: "claude",
        status: "running",
        foregroundTurnActive: false,
        pendingSubmissionId: "active-submission",
      });
      const { consumer, sessionsRef } = createConsumerHarness(0, session);
      try {
        consumer.handle(
          {
            type: "user_message",
            sessionRef: { ...sessionRef, runtimeKind: "claude" },
            externalSessionId: sessionRef.externalSessionId,
            timestamp: "2026-10-23T18:10:00.000Z",
            messageId: "prompt",
            submissionId,
            state,
            message: "Continue the review",
            parts: [{ kind: "text", text: "Continue the review" }],
          },
          provenance,
        );
        expect(getSession(sessionsRef).pendingSubmissionId).toBe("active-submission");
      } finally {
        consumer.close();
      }
    },
  );

  test("settles only the matching Claude response while background work and input remain", () => {
    const liveRef = { ...sessionRef, runtimeKind: "claude" as const };
    const session = buildSession({
      runtimeKind: "claude",
      status: "running",
      foregroundTurnActive: false,
      statusUnavailableReason: "Status confirmation lost",
      pendingQuestions: [{ requestId: "background-question", questions: [] }],
    });
    const { consumer, sessionsRef, sessionTurnState } = createConsumerHarness(0, session);
    const sessionKey = agentSessionIdentityKey(session);
    const userTimestamp = "2026-10-23T18:10:00.000Z";
    const finish = (completionId: string, messageIds: string[]) =>
      consumer.handle({
        type: "session_turn_finished",
        sessionRef: liveRef,
        externalSessionId: liveRef.externalSessionId,
        timestamp: "2026-10-23T18:10:02.000Z",
        completionId,
        messageIds,
        turnOutcome: "completed",
      });
    try {
      consumer.handle({
        type: "user_message",
        sessionRef: liveRef,
        externalSessionId: liveRef.externalSessionId,
        timestamp: userTimestamp,
        messageId: "active-prompt",
        state: "read",
        message: "Continue the review",
        parts: [{ kind: "text", text: "Continue the review" }],
      });
      consumer.handle({
        type: "assistant_message",
        sessionRef: liveRef,
        externalSessionId: liveRef.externalSessionId,
        timestamp: "2026-10-23T18:10:01.000Z",
        messageId: "automatic-reply",
        message: "The background check is complete.",
      });
      finish("automatic-result", []);
      finish("previous-result", ["previous-prompt"]);
      expect(sessionTurnState.timing.readTurnUserMessageStartedAtMs(sessionKey)).toBe(
        Date.parse(userTimestamp),
      );
      finish("current-result", ["active-prompt"]);
      expect(sessionTurnState.timing.readTurnUserMessageStartedAtMs(sessionKey)).toBeUndefined();
      expect(getSession(sessionsRef)).toMatchObject({
        status: "running",
        foregroundTurnActive: false,
        statusUnavailableReason: "Status confirmation lost",
        pendingQuestions: [{ requestId: "background-question", questions: [] }],
      });
    } finally {
      consumer.close();
    }
  });

  test("shows a turn warning after the final reply and offers no Resume", () => {
    const liveRef = { ...sessionRef, runtimeKind: "claude" as const };
    const { consumer, sessionsRef } = createConsumerHarness(
      0,
      buildSession({ runtimeKind: "claude", status: "running" }),
    );
    const warning = {
      title: "Some actions did not run",
      message:
        "Auto mode could not check some actions Claude tried, so they did not run: mcp__semble__search. To run them, try again or use another permission mode. [auto_mode_unchecked]",
    };
    try {
      consumer.handle({
        type: "user_message",
        sessionRef: liveRef,
        externalSessionId: liveRef.externalSessionId,
        timestamp: "2026-12-19T23:30:00.000Z",
        messageId: "prompt",
        state: "read",
        message: "Test the skill",
        parts: [{ kind: "text", text: "Test the skill" }],
      });
      consumer.handle({
        type: "assistant_message",
        sessionRef: liveRef,
        externalSessionId: liveRef.externalSessionId,
        timestamp: "2026-12-19T23:41:35.000Z",
        messageId: "reply",
        message: "The skill passes every test.",
      });
      consumer.handle({
        type: "session_turn_finished",
        sessionRef: liveRef,
        externalSessionId: liveRef.externalSessionId,
        timestamp: "2026-12-19T23:41:35.100Z",
        completionId: "result-1",
        messageIds: ["prompt"],
        turnOutcome: "completed",
        warning,
      });
      const messages = getSessionMessages(sessionsRef);
      expect(messages.at(-1)).toMatchObject({
        id: "turn-warning:result-1",
        role: "system",
        content: warning.message,
        meta: {
          kind: "session_notice",
          tone: "warning",
          reason: "turn_warning",
          title: warning.title,
        },
      });
      expect(hasUnfinishedLatestTurn(messages)).toBe(false);
    } finally {
      consumer.close();
    }
  });

  test("restores a past interruption without clearing a current stop request", () => {
    const liveRef = { ...sessionRef, runtimeKind: "opencode" as const };
    const stopRequestedAt = "2026-10-10T08:00:10.000Z";
    const { consumer, sessionsRef } = createConsumerHarness(
      0,
      buildSession({
        runtimeKind: "opencode",
        status: "running",
        stopRequestedAt,
        pendingQuestions: [{ requestId: "current-question", questions: [] }],
      }),
    );
    try {
      consumer.handle(
        {
          type: "session_idle",
          sessionRef: liveRef,
          externalSessionId: liveRef.externalSessionId,
          timestamp: "2026-10-10T07:00:10.000Z",
          interruption: { messageId: "previous-stop", message: "Turn interrupted." },
        },
        "baseline",
      );
      expect(getSession(sessionsRef)).toMatchObject({
        status: "running",
        stopRequestedAt,
        pendingQuestions: [{ requestId: "current-question", questions: [] }],
      });
      expect(getSessionMessages(sessionsRef)).toContainEqual({
        id: "previous-stop",
        role: "system",
        timestamp: "2026-10-10T07:00:10.000Z",
        content: "Turn interrupted.",
        meta: {
          kind: "session_notice",
          tone: "cancelled",
          reason: "session_interrupted",
          title: "Interrupted",
        },
      });
    } finally {
      consumer.close();
    }
  });

  test("orders a consumed OpenCode inbox message after native profile reminders", () => {
    const liveRef = { ...sessionRef, runtimeKind: "opencode" as const };
    const { consumer, sessionsRef } = createConsumerHarness(
      60_000,
      buildSession({ runtimeKind: "opencode" }),
    );
    const queued: Extract<AgentSessionTranscriptEvent, { type: "user_message" }> = {
      type: "user_message",
      externalSessionId: liveRef.externalSessionId,
      sessionRef: liveRef,
      messageId: "user-queued",
      timestamp: "2026-10-09T06:04:17.225Z",
      message: "Read-only verification",
      parts: [{ kind: "text", text: "Read-only verification" }],
      state: "queued",
    };
    try {
      consumer.handle(queued);
      for (const reminder of [
        {
          messageId: "plan-enter",
          timestamp: "2026-10-09T06:04:17.241Z",
          message: "Enter Plan mode.",
        },
        {
          messageId: "plan-leave",
          timestamp: "2026-10-09T06:04:17.243Z",
          message: "Leave Plan mode.",
        },
      ]) {
        consumer.handle({
          type: "session_policy_notice",
          externalSessionId: liveRef.externalSessionId,
          sessionRef: liveRef,
          ...reminder,
        });
      }
      consumer.handle({ ...queued, state: "read", timestamp: "2026-10-09T06:04:17.244Z" });
      expect(getSessionMessages(sessionsRef).map((message) => message.id)).toEqual([
        "plan-enter",
        "plan-leave",
        "user-queued",
      ]);
      expect(getSessionMessages(sessionsRef).at(-1)).toMatchObject({
        timestamp: "2026-10-09T06:04:17.244Z",
        meta: { kind: "user", state: "read" },
      });
    } finally {
      consumer.close();
    }
  });

  test("keeps OpenCode agent selection notices as ordinary system messages", () => {
    const liveRef = { ...sessionRef, runtimeKind: "opencode" as const };
    const { consumer, sessionsRef } = createConsumerHarness(
      60_000,
      buildSession({ runtimeKind: "opencode" }),
    );
    const before = getSession(sessionsRef).status;
    try {
      consumer.handle({
        type: "session_policy_notice",
        externalSessionId: liveRef.externalSessionId,
        sessionRef: liveRef,
        timestamp: "2026-10-08T10:00:00Z",
        messageId: "agent-selected",
        message: "Agent selected: build",
      });
      const notice = getSessionMessages(sessionsRef).find(
        (message) => message.id === "agent-selected",
      );
      expect(notice).toMatchObject({ role: "system", content: "Agent selected: build" });
      expect(notice?.meta).toBeUndefined();
      expect(getSession(sessionsRef).status).toBe(before);
    } finally {
      consumer.close();
    }
  });

  test("folds a titled OpenCode notice under its title", () => {
    const liveRef = { ...sessionRef, runtimeKind: "opencode" as const };
    const { consumer, sessionsRef } = createConsumerHarness(
      60_000,
      buildSession({ runtimeKind: "opencode" }),
    );
    try {
      consumer.handle({
        type: "session_policy_notice",
        externalSessionId: liveRef.externalSessionId,
        sessionRef: liveRef,
        timestamp: "2026-10-08T10:00:00Z",
        messageId: "notice-titled",
        message: "The plugin reloaded its tools.",
        title: "Plugin reloaded",
      });
      expect(
        getSessionMessages(sessionsRef).find((message) => message.id === "notice-titled"),
      ).toMatchObject({
        role: "system",
        content: "The plugin reloaded its tools.",
        meta: { kind: "system", title: "Plugin reloaded" },
      });
    } finally {
      consumer.close();
    }
  });

  test("updates Claude permission mismatch warnings in place without changing session activity", () => {
    const liveRef = { ...sessionRef, runtimeKind: "claude" as const };
    const { consumer, sessionsRef } = createConsumerHarness(
      60_000,
      buildSession({ runtimeKind: "claude" }),
    );
    const before = getSession(sessionsRef).status;
    try {
      for (const message of [
        "Claude permission mode 'auto' was requested, but Claude reports 'default'. Check your Claude permission settings.",
        "Claude permission mode 'auto' was requested, but Claude reports 'acceptEdits'. Check your Claude permission settings.",
      ])
        consumer.handle({
          type: "session_policy_notice",
          externalSessionId: liveRef.externalSessionId,
          sessionRef: liveRef,
          timestamp: "2026-10-03T10:00:00Z",
          messageId: "policy",
          message,
        });
      expect(getSessionMessages(sessionsRef).filter((message) => message.id === "policy")).toEqual([
        expect.objectContaining({
          role: "system",
          content:
            "Claude permission mode 'auto' was requested, but Claude reports 'acceptEdits'. Check your Claude permission settings.",
          meta: {
            kind: "session_notice",
            tone: "warning",
            reason: "runtime_policy",
            title: "Claude permission mode mismatch",
          },
        }),
      ]);
      expect(getSession(sessionsRef).status).toBe(before);
    } finally {
      consumer.close();
    }
  });

  test.each(["msg-a", "msg-b"])(
    "keeps an unlinked shell result from %s separate from another running call",
    (messageId) => {
      const liveRef = { ...sessionRef, runtimeKind: "opencode" as const };
      const { consumer, sessionsRef } = createConsumerHarness(
        0,
        buildSession({ runtimeKind: "opencode" }),
      );
      const running = {
        type: "assistant_part",
        externalSessionId: liveRef.externalSessionId,
        sessionRef: liveRef,
        timestamp: "2026-10-25T08:00:01.000Z",
        part: {
          kind: "tool",
          messageId: "msg-a",
          partId: "call-a",
          callId: "call-a",
          tool: "shell",
          toolType: "bash",
          status: "running",
          input: { command: "sleep 100", background: true },
          output: "Command moved to the background",
        },
      } satisfies AgentSessionTranscriptEvent;
      const result = {
        ...running,
        timestamp: "2026-10-25T08:00:02.000Z",
        part: {
          kind: "tool",
          messageId,
          partId: "msg-b:shell",
          callId: "msg-b",
          tool: "shell",
          toolType: "bash",
          status: "completed",
          input: { command: "echo B" },
          output: "B output",
        },
      } satisfies AgentSessionTranscriptEvent;
      const completed = {
        ...running,
        timestamp: "2026-10-25T08:00:03.000Z",
        part: { ...running.part, status: "completed", output: "A output" },
      } satisfies AgentSessionTranscriptEvent;
      try {
        consumer.handle(running);
        consumer.handle(result);
        expect(getSessionMessages(sessionsRef)).toMatchObject([
          {
            id: "tool:msg-a:call-a",
            meta: {
              callId: "call-a",
              status: "running",
              input: { command: "sleep 100", background: true },
              output: "Command moved to the background",
            },
          },
          {
            id: `tool:${messageId}:msg-b`,
            meta: {
              callId: "msg-b",
              status: "completed",
              input: { command: "echo B" },
              output: "B output",
            },
          },
        ]);

        consumer.handle(completed);
        expect(getSessionMessages(sessionsRef)).toMatchObject([
          {
            id: "tool:msg-a:call-a",
            meta: { callId: "call-a", status: "completed", output: "A output" },
          },
          {
            id: `tool:${messageId}:msg-b`,
            meta: { callId: "msg-b", status: "completed", output: "B output" },
          },
        ]);
        const history = historyToChatMessages(
          [
            {
              messageId: "msg-a",
              role: "assistant",
              timestamp: running.timestamp,
              text: "",
              parts: [completed.part],
            },
            {
              messageId,
              role: "assistant",
              timestamp: result.timestamp,
              text: "",
              parts: [result.part],
            },
          ],
          { role: "spec" },
        );
        expect(getSessionMessages(sessionsRef)).toMatchObject(history);
      } finally {
        consumer.close();
      }
    },
  );

  for (const runtimeKind of ["opencode", "codex", "claude"] as const) {
    for (const batchWindowMs of [0, 60_000]) {
      test(`keeps concurrent ${runtimeKind} reads in call order with a ${batchWindowMs} ms batch`, async () => {
        const liveRef = { ...sessionRef, runtimeKind };
        const { consumer, sessionsRef } = createConsumerHarness(
          batchWindowMs,
          buildSession({ runtimeKind, historyLoadState: "loaded" }),
        );
        const tools = ["first", "second", "third"].map((name, index) => ({
          kind: "tool" as const,
          messageId: "assistant-reads",
          partId: `read-${name}`,
          callId: `call-${name}`,
          tool: "read",
          toolType: "read" as const,
          status: "running" as const,
          input: { filePath: `/${name}.ts` },
          startedAtMs: Date.parse(`2026-10-02T11:57:55.00${index}Z`),
        }));
        try {
          for (const part of tools) {
            consumer.handle({
              type: "assistant_part",
              externalSessionId: liveRef.externalSessionId,
              sessionRef: liveRef,
              timestamp: new Date(part.startedAtMs).toISOString(),
              part,
            });
          }
          for (const [index, part] of [...tools].reverse().entries()) {
            consumer.handle({
              type: "assistant_part",
              externalSessionId: liveRef.externalSessionId,
              sessionRef: liveRef,
              timestamp: `2026-10-02T11:57:55.01${index}Z`,
              part: { ...part, status: "completed", output: part.input.filePath },
            });
          }
          consumer.handle({
            type: "session_idle",
            externalSessionId: liveRef.externalSessionId,
            sessionRef: liveRef,
            timestamp: "2026-10-02T11:57:55.020Z",
          });
          const callOrder = tools.map((part) => `tool:${part.messageId}:${part.callId}`);
          const liveMessages = getSessionMessages(sessionsRef);
          expect(liveMessages.map((message) => message.id)).toEqual(callOrder);
          expect(liveMessages.map((message) => message.timestamp)).toEqual(
            tools.map((part) => new Date(part.startedAtMs).toISOString()),
          );
          expect(
            liveMessages.map(
              (message) => message.meta?.kind === "tool" && message.meta.observedEndedAtMs,
            ),
          ).toEqual([
            Date.parse("2026-10-02T11:57:55.012Z"),
            Date.parse("2026-10-02T11:57:55.011Z"),
            Date.parse("2026-10-02T11:57:55.010Z"),
          ]);

          createSessionUpdater(sessionsRef)(liveRef, (current) => ({
            ...current,
            historyLoadState: "stale",
          }));
          await loadSessionHistoryIntoStore({
            workspaceId: liveRef.workspaceId,
            identity: liveRef,
            loadSettingsSnapshot: async () => createSettingsSnapshotFixture(),
            loadWorkflowRole: async (_taskId, roleId) =>
              specPlanBuildWorkflow.roles.find(({ id }) => id === roleId)!,
            adapter: {
              loadSessionHistoryPage: async () => {
                throw new Error("Unexpected history page read");
              },
              loadSessionHistory: async () => [
                {
                  messageId: "assistant-reads",
                  role: "assistant",
                  timestamp: "2026-10-02T11:57:55.000Z",
                  text: "",
                  parts: tools.map((part, index) => ({
                    ...part,
                    status: "completed",
                    output: part.input.filePath,
                    endedAtMs: Date.parse(`2026-10-02T11:57:55.01${2 - index}Z`),
                  })),
                },
              ],
            },
            readSessionSnapshot: (identity) => getAgentSession(sessionsRef.current, identity),
            updateSession: createSessionUpdater(sessionsRef),
            isStaleRepoOperation: () => false,
            historyReadGeneration: createSessionHistoryReadGeneration(),
          });
          const loadedMessages = getSessionMessages(sessionsRef);
          expect(getSession(sessionsRef).historyLoadState).toBe("loaded");
          expect(loadedMessages.map((message) => message.id)).toEqual(callOrder);
          expect(
            loadedMessages.map(
              (message) => message.meta?.kind === "tool" && message.meta.endedAtMs,
            ),
          ).toEqual(
            liveMessages.map(
              (message) => message.meta?.kind === "tool" && message.meta.observedEndedAtMs,
            ),
          );
        } finally {
          consumer.close();
        }
      });
    }
  }

  test("keeps a completed read before a pending read with the same first timestamp", () => {
    const { consumer, sessionsRef } = createConsumerHarness(60_000);
    const parts = ["first", "second"].map((name) => ({
      kind: "tool" as const,
      messageId: "assistant-reads",
      partId: `read-${name}`,
      callId: `call-${name}`,
      tool: "read",
      toolType: "read" as const,
      status: "pending" as const,
    }));
    try {
      for (const part of parts) {
        consumer.handle({
          type: "assistant_part",
          externalSessionId: sessionRef.externalSessionId,
          sessionRef,
          timestamp: "2026-10-02T11:57:55.000Z",
          part,
        });
      }
      consumer.handle({
        type: "assistant_part",
        externalSessionId: sessionRef.externalSessionId,
        sessionRef,
        timestamp: "2026-10-02T11:57:55.010Z",
        part: { ...parts[0]!, status: "completed", output: "First file" },
      });
      consumer.flushSession(sessionRef);
      expect(getSessionMessages(sessionsRef)).toMatchObject([
        { id: "tool:assistant-reads:call-first", meta: { status: "completed" } },
        { id: "tool:assistant-reads:call-second", meta: { status: "pending" } },
      ]);
    } finally {
      consumer.close();
    }
  });

  test("keeps text before its tool when text completion shares the event batch", () => {
    const liveRef = { ...sessionRef, runtimeKind: "opencode" as const };
    const { consumer, sessionsRef } = createConsumerHarness(
      60_000,
      buildSession({ runtimeKind: "opencode" }),
    );
    try {
      const textPart = {
        kind: "text",
        messageId: "assistant-1",
        partId: "text-1",
        text: "Before the tool",
        completed: false,
      } as const;
      consumer.handle({
        type: "assistant_part",
        externalSessionId: liveRef.externalSessionId,
        sessionRef: liveRef,
        timestamp: "2026-10-02T11:57:55.603Z",
        part: { ...textPart, text: "" },
      });
      consumer.handle({
        type: "assistant_part",
        externalSessionId: liveRef.externalSessionId,
        sessionRef: liveRef,
        timestamp: "2026-10-02T11:57:55.603Z",
        part: textPart,
      });
      consumer.handle({
        type: "assistant_part",
        externalSessionId: liveRef.externalSessionId,
        sessionRef: liveRef,
        timestamp: "2026-10-02T11:57:55.714Z",
        part: {
          kind: "tool",
          messageId: "assistant-1",
          partId: "tool-1",
          callId: "call-1",
          tool: "bash",
          toolType: "bash",
          status: "running",
          input: { command: "sleep 6" },
        },
      });
      consumer.handle({
        type: "assistant_part",
        externalSessionId: liveRef.externalSessionId,
        sessionRef: liveRef,
        timestamp: "2026-10-02T11:57:55.914Z",
        part: { ...textPart, completed: true },
      });

      expect(getSessionMessages(sessionsRef).map((message) => message.id)).toEqual([
        "text:assistant-1:text-1",
        "tool:assistant-1:call-1",
      ]);
    } finally {
      consumer.close();
    }
  });

  test("a buffered transcript part cannot overwrite a later terminal episode", () => {
    const { consumer, sessionsRef } = createConsumerHarness(60_000);
    consumer.handle({
      type: "assistant_delta",
      channel: "text",
      messageId: "late-message",
      delta: "Buffered output",
      externalSessionId: "session-1",
      timestamp: "2026-09-12T12:00:00Z",
      sessionRef,
    });
    sessionsRef.current = applyAgentSessionLiveDelta({
      current: sessionsRef.current,
      envelope: {
        type: "transcript_event",
        event: {
          type: "session_error",
          externalSessionId: "session-1",
          message: "New episode failed",
          timestamp: "2026-09-12T12:00:01Z",
          sessionRef,
        },
      },
    });
    consumer.close();
    expect(getSession(sessionsRef).status).toBe("error");
  });
  test("keeps child messages in the shared projection independently of modal lifetime", () => {
    const child = buildSession({
      externalSessionId: "child-thread",
      sessionAssociation: { kind: "unbound" },
      runtimeKind: "codex",
    });
    const { consumer, sessionsRef } = createConsumerHarness(0, child);

    consumer.handle({
      type: "assistant_message",
      externalSessionId: "child-thread",
      messageId: "assistant-child-1",
      message: "Visible after reopening",
      timestamp: "2026-07-17T08:00:00.000Z",
      sessionRef: { ...sessionRef, externalSessionId: "child-thread" },
    });

    expect(getSessionMessages(sessionsRef, "child-thread")).toEqual([
      expect.objectContaining({ content: "Visible after reopening" }),
    ]);
    consumer.close();
  });

  test("a late baseline rate updates the older reply without changing the live turn's context", () => {
    const liveRef = { ...sessionRef, runtimeKind: "opencode" } as const;
    const liveModel = { providerId: "provider", modelId: "current-model" };
    const contextUsage = { totalTokens: 900, ...liveModel };
    const { consumer, sessionsRef, sessionTurnState } = createConsumerHarness(
      0,
      buildSession({ runtimeKind: liveRef.runtimeKind, status: "running", contextUsage }),
    );
    sessionTurnState.metadata.recordModel(agentSessionIdentityKey(liveRef), liveModel);
    const reply = {
      type: "assistant_message",
      externalSessionId: sessionRef.externalSessionId,
      sessionRef: liveRef,
      messageId: "earlier-reply",
      message: "Earlier reply",
      timestamp: "2026-07-17T08:00:00.000Z",
    } as const;
    try {
      consumer.handle({ ...reply, totalTokens: 100, generationTokensPerSecond: 42 }, "baseline");
      expect(getSession(sessionsRef).contextUsage).toEqual(contextUsage);
      expect(getSessionMessages(sessionsRef)[0]?.meta).toMatchObject({
        generationTokensPerSecond: 42,
      });

      consumer.handle({ ...reply, messageId: "live-reply", timestamp: "2026-07-17T08:00:01.000Z" });
      expect(getSessionMessages(sessionsRef).at(-1)?.meta).toMatchObject(liveModel);
    } finally {
      consumer.close();
    }
  });

  test("applies lifecycle status and error details from the production live stream", () => {
    const { consumer, sessionsRef } = createConsumerHarness();

    consumer.handle({
      type: "session_status",
      externalSessionId: "session-1",
      timestamp: "2026-07-17T08:00:00.000Z",
      status: {
        type: "retry",
        attempt: 2,
        message: "Runtime overloaded",
        nextEpochMs: 123,
      },
      sessionRef,
    } satisfies AgentSessionTranscriptEvent);
    expect(getSessionMessages(sessionsRef).map((message) => message.content)).toEqual([
      "Retry 2: Runtime overloaded",
    ]);

    consumer.handle({
      type: "session_error",
      externalSessionId: "session-1",
      timestamp: "2026-07-17T08:00:01.000Z",
      message: "Child runtime failed",
      sessionRef,
    } satisfies AgentSessionTranscriptEvent);

    expect(getSession(sessionsRef).status).toBe("error");
    expect(getSessionMessages(sessionsRef).at(-1)?.content).toContain("Child runtime failed");
    consumer.close();
  });

  test("does not persist child session errors as workflow sessions", () => {
    const child = buildSession({
      externalSessionId: "child-thread",
      sessionAssociation: { kind: "unbound" },
      runtimeKind: "claude",
    });
    const { consumer, sessionsRef } = createConsumerHarness(0, child);

    expect(() =>
      consumer.handle({
        type: "session_error",
        externalSessionId: "child-thread",
        timestamp: "2026-07-17T08:00:01.000Z",
        message: "Child runtime failed",
        sessionRef: { ...sessionRef, runtimeKind: "claude", externalSessionId: "child-thread" },
      }),
    ).not.toThrow();
    expect(getSession(sessionsRef, "child-thread").status).toBe("error");
    consumer.close();
  });

  for (const runtimeKind of ["codex", "opencode"] as const) {
    test(`flushes the final ${runtimeKind} child message before the terminal event`, () => {
      const childRef = { ...sessionRef, runtimeKind, externalSessionId: "child-thread" };
      const child = buildSession({
        externalSessionId: "child-thread",
        sessionAssociation: { kind: "unbound" },
        runtimeKind,
      });
      const { consumer, sessionsRef } = createConsumerHarness(60_000, child);

      consumer.handle({
        type: "assistant_message",
        externalSessionId: "child-thread",
        messageId: "assistant-child-2",
        message: "New output while the transcript stays open",
        timestamp: "2026-07-17T08:00:00.000Z",
        sessionRef: childRef,
      });
      consumer.handle({
        type: "session_idle",
        externalSessionId: "child-thread",
        timestamp: "2026-07-17T08:00:01.000Z",
        sessionRef: childRef,
      } satisfies AgentSessionTranscriptEvent);

      expect(getSessionMessages(sessionsRef, "child-thread")).toEqual([
        expect.objectContaining({ content: "New output while the transcript stays open" }),
      ]);
      consumer.close();
    });
  }

  test("keeps the final Claude child output and tool timing when live removal wins the race", () => {
    const childRef = {
      ...sessionRef,
      runtimeKind: "claude" as const,
      externalSessionId: "child-thread",
    };
    const child = buildSession({
      externalSessionId: "child-thread",
      sessionAssociation: { kind: "unbound" },
      runtimeKind: "claude",
      status: "running",
    });
    const { consumer, sessionsRef } = createConsumerHarness(60_000, child);

    consumer.handle({
      type: "assistant_part",
      externalSessionId: "child-thread",
      timestamp: "2026-07-17T08:00:01.000Z",
      sessionRef: childRef,
      part: {
        kind: "tool",
        messageId: "assistant-child-1",
        partId: "read-1",
        callId: "read-1",
        tool: "Read",
        toolType: "read",
        status: "completed",
        startedAtMs: 100,
        endedAtMs: 160,
      },
    });
    consumer.handle({
      type: "assistant_message",
      externalSessionId: "child-thread",
      messageId: "assistant-child-final",
      message: "Child result",
      timestamp: "2026-07-17T08:00:02.000Z",
      sessionRef: childRef,
    });
    sessionsRef.current = applyAgentSessionLiveDelta({
      current: sessionsRef.current,
      envelope: { type: "session_removed", ref: childRef },
    });
    consumer.handle({
      type: "session_finished",
      externalSessionId: "child-thread",
      message: "Session finished",
      timestamp: "2026-07-17T08:00:03.000Z",
      sessionRef: childRef,
    });

    expect(getSessionMessages(sessionsRef, "child-thread")).toEqual([
      expect.objectContaining({
        role: "tool",
        meta: expect.objectContaining({ startedAtMs: 100, endedAtMs: 160 }),
      }),
      expect.objectContaining({ role: "assistant", content: "Child result" }),
    ]);
    consumer.close();
  });
});
