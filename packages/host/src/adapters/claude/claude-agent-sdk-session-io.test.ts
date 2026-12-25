import { describe, expect, mock, test } from "bun:test";
import type { AgentEvent } from "@openducktor/core";
import { createClaudeAgentSdkSessionStore } from "./claude-agent-sdk-session-store";
import { consumeClaudeSession } from "./claude-agent-sdk-session-io";
import {
  claudeQueryWithMessages,
  createClaudeContextUsageResponse,
  createClaudeSession,
  ignoreClaudeBackgroundFailure,
  openClaudeQueryWithMessages,
  waitForTimers,
} from "./claude-agent-sdk-session-io.test-support";
import { claudeSdkMessageFixture } from "./claude-agent-sdk-test-messages";

describe("consumeClaudeSession continuation", () => {
  test("times a resumed turn from the start of the continuation", async () => {
    const events: AgentEvent[] = [];
    const session = createClaudeSession({
      query: claudeQueryWithMessages([
        claudeSdkMessageFixture({
          type: "system",
          subtype: "session_state_changed",
          state: "running",
          timestamp: "2026-11-17T22:10:22.500Z",
        }),
        claudeSdkMessageFixture({
          type: "assistant",
          uuid: "4f0b6f3e-6c1d-4c2e-8a51-1f2e3d4c5b6a",
          timestamp: "2026-11-17T22:10:23.833Z",
          message: {
            id: "resumed-final",
            role: "assistant",
            model: "claude-haiku-5-5",
            stop_reason: "end_turn",
            content: [{ type: "text", text: "manual" }],
          },
        }),
      ]),
    });
    const sessionStore = createClaudeAgentSdkSessionStore();
    sessionStore.set(session);
    await consumeClaudeSession({
      emitLive: () => {},
      session,
      now: () => "2026-11-17T22:11:00.000Z",
      emit: (_session, event) => events.push(event),
      onBackgroundFailure: ignoreClaudeBackgroundFailure,
      onContinuationAdmission: () => {},
      sessionStore,
    });

    expect(events).toContainEqual(
      expect.objectContaining({
        type: "assistant_message",
        messageId: "resumed-final",
        durationMs: 1_333,
      }),
    );
  });
});

describe("consumeClaudeSession prompt suggestions", () => {
  test("publishes the prompt suggestion of the root session as a live event, not a transcript event", async () => {
    const events: AgentEvent[] = [];
    const live: unknown[] = [];
    const session = createClaudeSession({
      query: claudeQueryWithMessages([
        {
          type: "prompt_suggestion",
          suggestion: "Run the tests",
          uuid: "5a0b6f3e-6c1d-4c2e-8a51-1f2e3d4c5b6a",
          session_id: "session-1",
        },
      ]),
    });
    const sessionStore = createClaudeAgentSdkSessionStore();
    sessionStore.set(session);
    await consumeClaudeSession({
      emitLive: (_session, event) => live.push(event),
      session,
      now: () => "2026-12-20T10:00:00.000Z",
      emit: (_session, event) => events.push(event),
      onBackgroundFailure: ignoreClaudeBackgroundFailure,
      sessionStore,
    });

    expect(live).toContainEqual({
      type: "session_prompt_suggestion",
      externalSessionId: session.externalSessionId,
      timestamp: "2026-12-20T10:00:00.000Z",
      suggestion: "Run the tests",
    });
    expect(events.filter((event) => event.type !== "session_finished")).toEqual([]);
  });
});

describe("sendClaudeUserMessage", () => {
  test("keeps the native human prompt start through tools, steering, and later fork receipts", async () => {
    const humanId = "3b087ade-60ba-4824-a8ab-c8d012129136";
    const steerId = "a9eebbad-b78f-4411-8208-c535d80fba32";
    const events: AgentEvent[] = [];
    const session = createClaudeSession({
      foregroundTurnActive: true,
      activeSdkUserTurnCount: 1,
      pendingUserTurnCount: 1,
      sdkState: "running",
      acceptedUserMessages: [
        { messageId: humanId, text: "Review", parts: [], timestamp: "2026-10-24T15:40:22.590Z" },
      ],
      unreadSteeredUserMessages: new Map([
        [
          steerId,
          {
            messageId: steerId,
            text: "Keep checking",
            parts: [],
            timestamp: "2026-10-24T15:40:26.100Z",
          },
        ],
      ]),
      query: claudeQueryWithMessages([
        claudeSdkMessageFixture({
          type: "user",
          uuid: humanId,
          isReplay: true,
          timestamp: "2026-10-24T15:40:22.630Z",
          message: { role: "user", content: "Review" },
        }),
        claudeSdkMessageFixture({
          type: "assistant",
          timestamp: "2026-10-24T15:40:24.897Z",
          message: {
            id: "agent-call",
            role: "assistant",
            model: "claude-haiku-5-5",
            stop_reason: null,
            content: [
              {
                type: "tool_use",
                id: "agent",
                name: "Agent",
                input: {
                  description: "Review",
                  subagent_type: "general-purpose",
                  prompt: "Inspect",
                },
              },
            ],
          },
        }),
        claudeSdkMessageFixture({
          type: "user",
          timestamp: "2026-10-24T15:40:26.050Z",
          message: {
            role: "user",
            content: [{ type: "tool_result", tool_use_id: "agent", content: "Ready" }],
          },
        }),
        claudeSdkMessageFixture({
          type: "user",
          uuid: steerId,
          isReplay: true,
          origin: { kind: "human" },
          timestamp: "2026-10-24T15:40:26.100Z",
          message: { role: "user", content: "Keep checking" },
        }),
        claudeSdkMessageFixture({
          type: "user",
          isReplay: true,
          isSynthetic: true,
          origin: { kind: "peer", from: "child" },
          timestamp: "2026-10-24T15:40:26.200Z",
          message: { role: "user", content: "A review update" },
        }),
        claudeSdkMessageFixture({
          type: "assistant",
          uuid: "cd97ee29-60d6-4ccf-b253-33538a953f21",
          timestamp: "2026-10-24T15:40:27.977Z",
          message: {
            id: "human-final",
            role: "assistant",
            model: "claude-haiku-5-5",
            stop_reason: null,
            content: [{ type: "text", text: "The review is complete." }],
          },
        }),
        claudeSdkMessageFixture({
          type: "result",
          uuid: "d5206c31-87e3-4502-992d-445fb408b22c",
          user_message_uuid: humanId,
          subtype: "success",
          result: "The review is complete.",
          stop_reason: "end_turn",
          terminal_reason: "tool_deferred",
        }),
        claudeSdkMessageFixture({
          type: "system",
          subtype: "session_state_changed",
          state: "idle",
        }),
      ]),
    });
    const sessionStore = createClaudeAgentSdkSessionStore();
    sessionStore.set(session);
    await consumeClaudeSession({
      emitLive: () => {},
      session,
      now: () => "2026-10-24T15:40:30.000Z",
      emit: (_session, event) => events.push(event),
      onBackgroundFailure: ignoreClaudeBackgroundFailure,
      sessionStore,
    });
    const replies = events.filter((event) => event.type === "assistant_message");
    expect(replies).toHaveLength(2);
    expect(replies.map((reply) => reply.durationMs)).toEqual([5_347, 5_347]);
    expect(replies[0]).not.toHaveProperty("forkPoint");
    expect(replies[1]).toHaveProperty("forkPoint", { messageId: "human-final" });
  });

  test.each([false, true])(
    "times a synthetic peer replay without replacing an active human turn, foreground %s",
    async (foregroundTurnActive) => {
      const events: AgentEvent[] = [];
      const session = createClaudeSession({
        foregroundTurnActive,
        activeSdkUserTurnCount: foregroundTurnActive ? 1 : 0,
        pendingUserTurnCount: foregroundTurnActive ? 1 : 0,
        acceptedUserMessages: [
          {
            messageId: "3b087ade-60ba-4824-a8ab-c8d012129136",
            text: "Review the files.",
            parts: [],
            timestamp: "2026-10-24T15:17:41.837Z",
          },
        ],
        query: claudeQueryWithMessages([
          claudeSdkMessageFixture({
            type: "user",
            uuid: "0a1ab7f4-898c-43fc-87dd-a52cfca2e1d4",
            isReplay: true,
            isSynthetic: true,
            timestamp: "2026-10-24T15:18:11.126Z",
            origin: { kind: "peer", from: "child", senderTaskId: "child" },
            message: { role: "user", content: "The child review is complete." },
          }),
          claudeSdkMessageFixture({
            type: "assistant",
            uuid: "cd97ee29-60d6-4ccf-b253-33538a953f21",
            timestamp: "2026-10-24T15:18:12.935Z",
            message: {
              id: "final-peer-response",
              role: "assistant",
              model: "claude-haiku-5-5",
              stop_reason: null,
              content: [{ type: "text", text: "The review found no issues." }],
            },
          }),
          claudeSdkMessageFixture({
            type: "result",
            uuid: "d5206c31-87e3-4502-992d-445fb408b22c",
            subtype: "success",
            result: "The review found no issues.",
            stop_reason: "end_turn",
            terminal_reason: "completed",
            origin: { kind: "peer", from: "child", senderTaskId: "child" },
          }),
        ]),
      });
      const sessionStore = createClaudeAgentSdkSessionStore();
      sessionStore.set(session);
      await consumeClaudeSession({
        emitLive: () => {},
        session,
        now: () => "2026-10-24T15:18:12.943Z",
        emit: (_session, event) => events.push(event),
        onBackgroundFailure: ignoreClaudeBackgroundFailure,
        sessionStore,
      });
      const replies = events.filter((event) => event.type === "assistant_message");
      expect(replies).toHaveLength(1);
      for (const reply of replies) {
        expect(reply).toMatchObject({
          messageId: "final-peer-response",
        });
        if (foregroundTurnActive) expect(reply).not.toHaveProperty("durationMs");
        else expect(reply.durationMs).toBe(1_809);
      }
      expect(replies.at(-1)).toHaveProperty("forkPoint", { messageId: "final-peer-response" });
      expect(events.filter((event) => event.type === "user_message")).toEqual([]);
      if (!foregroundTurnActive) {
        expect(events.find((event) => event.type === "session_status")).toHaveProperty(
          "timestamp",
          "2026-10-24T15:18:12.935Z",
        );
      }
    },
  );

  test("uses Claude SDK message timestamps for live transcript events", async () => {
    const events: AgentEvent[] = [];
    const session = createClaudeSession({
      query: claudeQueryWithMessages([
        claudeSdkMessageFixture({
          type: "assistant",
          uuid: "06f148f0-bd09-403a-8120-1b89a5737347",
          session_id: "session-1",
          timestamp: "2026-06-25T20:00:10.000Z",
          message: {
            role: "assistant",
            model: "claude-sonnet-4-6",
            stop_reason: "end_turn",
            content: [{ type: "text", text: "Done." }],
          },
        }),
      ]),
    });

    const sessionStore = createClaudeAgentSdkSessionStore();
    sessionStore.set(session);
    await consumeClaudeSession({
      emitLive: () => {},
      session,
      now: () => "2026-06-25T20:01:00.000Z",
      emit: (_session, event) => events.push(event),
      onBackgroundFailure: ignoreClaudeBackgroundFailure,
      sessionStore,
    });

    expect(events).toContainEqual(
      expect.objectContaining({
        type: "assistant_message",
        messageId: "06f148f0-bd09-403a-8120-1b89a5737347",
        timestamp: "2026-06-25T20:00:10.000Z",
      }),
    );
  });

  test("emits current context usage from the Claude SDK control API after result messages", async () => {
    const events: AgentEvent[] = [];

    const getContextUsage = mock(async () => {
      await Promise.resolve();
      if (session.abortController.signal.aborted) {
        throw new Error("Query was closed before context usage was read.");
      }
      return createClaudeContextUsageResponse(42_000, 1_000_000);
    });
    const session = createClaudeSession({
      query: Object.assign(
        claudeQueryWithMessages([
          claudeSdkMessageFixture({
            type: "result",
            subtype: "success",
            uuid: "89c62bd4-3b2a-476e-8df9-1559ad2a22a1",
            session_id: "session-1",
            timestamp: "2026-06-25T20:00:10.000Z",
            is_error: false,
            result: "Done.",
            stop_reason: "end_turn",
            terminal_reason: "completed",
            usage: {
              input_tokens: 1_600_000,
              output_tokens: 74_127,
            },
          }),
        ]),
        { getContextUsage },
      ),
    });

    const sessionStore = createClaudeAgentSdkSessionStore();
    sessionStore.set(session);
    await consumeClaudeSession({
      emitLive: () => {},
      session,
      now: () => "2026-06-25T20:01:00.000Z",
      emit: (_session, event) => events.push(event),
      onBackgroundFailure: ignoreClaudeBackgroundFailure,
      sessionStore,
    });
    await waitForTimers();

    expect(getContextUsage).toHaveBeenCalledTimes(1);
    expect(events).toContainEqual({
      type: "session_context_updated",
      externalSessionId: "session-1",
      timestamp: "2026-06-25T20:00:10.000Z",
      totalTokens: 42_000,
      contextWindow: 1_000_000,
    });
    const assistantMessage = events.find((event) => event.type === "assistant_message");
    expect(assistantMessage).toEqual(
      expect.not.objectContaining({
        totalTokens: 1_674_127,
      }),
    );
  });

  test("does not emit a terminal session error when live context usage refresh fails", async () => {
    const events: AgentEvent[] = [];
    const warn = console.warn;
    const warnMock = mock(() => {});
    console.warn = warnMock;
    const getContextUsage = mock(async () => {
      throw new Error("context unavailable");
    });
    const session = createClaudeSession({
      query: Object.assign(
        claudeQueryWithMessages([
          claudeSdkMessageFixture({
            type: "result",
            subtype: "success",
            uuid: "89c62bd4-3b2a-476e-8df9-1559ad2a22a1",
            session_id: "session-1",
            timestamp: "2026-06-25T20:00:10.000Z",
            is_error: false,
            result: "Done.",
            stop_reason: "end_turn",
            terminal_reason: "completed",
          }),
        ]),
        { getContextUsage },
      ),
    });

    try {
      const sessionStore = createClaudeAgentSdkSessionStore();
      sessionStore.set(session);
      await consumeClaudeSession({
        emitLive: () => {},
        session,
        now: () => "2026-06-25T20:01:00.000Z",
        emit: (_session, event) => events.push(event),
        onBackgroundFailure: ignoreClaudeBackgroundFailure,
        sessionStore,
      });
      await waitForTimers();
    } finally {
      console.warn = warn;
    }

    expect(getContextUsage).toHaveBeenCalledTimes(1);
    expect(warnMock).toHaveBeenCalledWith(
      "Failed to refresh Claude context usage for session 'session-1': context unavailable",
    );
    expect(events).toContainEqual({
      type: "session_context_error",
      externalSessionId: "session-1",
      timestamp: "2026-06-25T20:00:10.000Z",
      message: "context unavailable",
    });
    expect(events.some((event) => event.type === "session_error")).toBe(false);
    expect(events.some((event) => event.type === "session_finished")).toBe(true);
  });

  test("refreshes current context usage while a live assistant message is still streaming", async () => {
    const events: AgentEvent[] = [];
    const getContextUsage = mock(async () => createClaudeContextUsageResponse(95_000, 200_000));
    const { query, release } = openClaudeQueryWithMessages([
      claudeSdkMessageFixture({
        type: "assistant",
        uuid: "06f148f0-bd09-403a-8120-1b89a5737347",
        session_id: "session-1",
        timestamp: "2026-06-25T20:00:10.000Z",
        message: {
          role: "assistant",
          model: "claude-sonnet-4-6",
          stop_reason: null,
          content: [{ type: "text", text: "Working..." }],
        },
      }),
    ]);
    const session = createClaudeSession({
      query: Object.assign(query, { getContextUsage }),
    });

    const sessionStore = createClaudeAgentSdkSessionStore();
    sessionStore.set(session);
    const consumePromise = consumeClaudeSession({
      emitLive: () => {},
      session,
      now: () => "2026-06-25T20:01:00.000Z",
      emit: (_session, event) => events.push(event),
      onBackgroundFailure: ignoreClaudeBackgroundFailure,
      sessionStore,
    });

    await waitForTimers();

    expect(getContextUsage).toHaveBeenCalledTimes(1);
    expect(events).toContainEqual({
      type: "session_context_updated",
      externalSessionId: "session-1",
      timestamp: "2026-06-25T20:00:10.000Z",
      totalTokens: 95_000,
      contextWindow: 200_000,
    });
    expect(events.some((event) => event.type === "session_finished")).toBe(false);

    release();
    await consumePromise;
  });

  test("does not refresh context usage for tool-use continuation results", async () => {
    const events: AgentEvent[] = [];
    const getContextUsage = mock(async () => ({
      totalTokens: 42_000,
      maxTokens: 1_000_000,
    }));
    const session = createClaudeSession({
      query: Object.assign(
        claudeQueryWithMessages([
          claudeSdkMessageFixture({
            type: "result",
            subtype: "success",
            uuid: "89c62bd4-3b2a-476e-8df9-1559ad2a22a1",
            session_id: "session-1",
            timestamp: "2026-06-25T20:00:10.000Z",
            is_error: false,
            stop_reason: "tool_use",
            usage: {
              input_tokens: 20_000,
              output_tokens: 1_000,
            },
          }),
        ]),
        { getContextUsage },
      ),
    });

    const sessionStore = createClaudeAgentSdkSessionStore();
    sessionStore.set(session);
    await consumeClaudeSession({
      emitLive: () => {},
      session,
      now: () => "2026-06-25T20:01:00.000Z",
      emit: (_session, event) => events.push(event),
      onBackgroundFailure: ignoreClaudeBackgroundFailure,
      sessionStore,
    });

    expect(getContextUsage).not.toHaveBeenCalled();
    expect(events.some((event) => event.type === "session_context_updated")).toBe(false);
  });
});
