import { describe, expect, test } from "bun:test";
import { agentSessionIdentityKey } from "../../../lib/agent-session-identity";
import { createSessionTurnTiming } from "../support/session-turn-timing";
import {
  buildSession,
  createSessionsRef,
  getSession,
  getSessionMessages,
  observeSession,
} from "./session-events-test-harness";

describe("agent-orchestrator session transcript events", () => {
  test("keeps streamed reasoning visible before completion under its hydrated identity", async () => {
    const { handleEvent, sessionsRef, unsubscribe } = await observeSession();
    try {
      for (const completed of [false, true]) {
        handleEvent!({
          type: "assistant_part",
          externalSessionId: "session-1",
          timestamp: "2026-02-22T08:00:01.000Z",
          part: {
            kind: "reasoning",
            messageId: "msg-native",
            partId: "msg-native:reasoning:0",
            text: completed ? "Checking the source and plan." : "Checking the source",
            completed,
          },
        });
        const reasoning = getSessionMessages(sessionsRef).filter(
          (message) => message.meta?.kind === "reasoning",
        );
        expect(reasoning).toHaveLength(1);
        expect(reasoning[0]).toMatchObject({
          role: "thinking",
          content: completed ? "Checking the source and plan." : "Checking the source",
          meta: { partId: "msg-native:reasoning:0", completed },
        });
      }
    } finally {
      unsubscribe();
    }
  });

  test("prefers final assistant message over earlier streamed text in the same batch", async () => {
    const sessionsRef = createSessionsRef([
      buildSession({
        status: "running",
      }),
    ]);

    const { handleEvent } = await observeSession(sessionsRef, {
      eventBatchWindowMs: 25,
    });

    handleEvent({
      type: "assistant_delta",
      externalSessionId: "session-1",
      channel: "text",
      messageId: "assistant-1",
      delta: "Draft",
      timestamp: "2026-02-22T08:00:01.000Z",
    });
    handleEvent({
      type: "assistant_part",
      externalSessionId: "session-1",
      timestamp: "2026-02-22T08:00:02.000Z",
      part: {
        kind: "text",
        messageId: "assistant-1",
        partId: "text-1",
        text: "Draft refined",
        completed: false,
      },
    });
    handleEvent({
      type: "assistant_message",
      externalSessionId: "session-1",
      messageId: "assistant-1",
      timestamp: "2026-02-22T08:00:03.000Z",
      message: "Final answer",
      totalTokens: 321,
      model: {
        providerId: "openai",
        modelId: "gpt-5",
      },
    });
    handleEvent({
      type: "user_message",
      externalSessionId: "session-1",
      messageId: "user-1",
      timestamp: "2026-02-22T08:00:04.000Z",
      message: "Continue",
      parts: [{ kind: "text", text: "Continue" }],
      state: "read",
      model: {
        providerId: "openai",
        modelId: "gpt-5",
      },
    });

    const assistantMessage = getSessionMessages(sessionsRef).find(
      (message) => message.id === "text:assistant-1:text-1",
    );
    expect(assistantMessage?.content).toBe("Final answer");
  });

  test("keeps one Claude final response row from streaming through completion", async () => {
    const sessionsRef = createSessionsRef([
      buildSession({
        runtimeKind: "claude",
        status: "running",
        selectedModel: {
          providerId: "claude",
          modelId: "sonnet",
          runtimeKind: "claude",
        },
      }),
    ]);

    const { handleEvent } = await observeSession(sessionsRef, {
      eventBatchWindowMs: 25,
    });

    handleEvent({
      type: "assistant_part",
      externalSessionId: "session-1",
      timestamp: "2026-02-22T08:00:00.000Z",
      part: {
        kind: "reasoning",
        messageId: "response-final",
        partId: "response-final:thinking:0",
        text: "Checking",
        completed: true,
      },
    });
    handleEvent({
      type: "assistant_delta",
      externalSessionId: "session-1",
      channel: "text",
      messageId: "response-final",
      delta: "Final answer",
      timestamp: "2026-02-22T08:00:01.000Z",
    });
    handleEvent({
      type: "assistant_part",
      externalSessionId: "session-1",
      timestamp: "2026-02-22T08:00:01.500Z",
      part: {
        kind: "reasoning",
        messageId: "response-final",
        partId: "response-final:thinking:0",
        text: "Checking",
        completed: true,
      },
    });
    handleEvent({
      type: "assistant_message",
      externalSessionId: "session-1",
      messageId: "response-final",
      message: "Final answer",
      timestamp: "2026-02-22T08:00:02.000Z",
      model: {
        providerId: "claude",
        modelId: "sonnet",
        runtimeKind: "claude",
      },
    });
    handleEvent({
      type: "session_idle",
      externalSessionId: "session-1",
      timestamp: "2026-02-22T08:00:02.000Z",
    });

    expect(
      getSessionMessages(sessionsRef)
        .filter((message) => message.role === "assistant")
        .map((message) => ({ id: message.id, content: message.content })),
    ).toEqual([{ id: "response-final", content: "Final answer" }]);
    expect(
      getSessionMessages(sessionsRef)
        .filter((message) => message.role === "thinking")
        .map((message) => message.content),
    ).toEqual(["Checking"]);
  });

  test("preserves Claude streamed tool-use draft text before final result text", async () => {
    const sessionsRef = createSessionsRef([
      buildSession({
        runtimeKind: "claude",
        status: "running",
        selectedModel: {
          providerId: "claude",
          modelId: "sonnet",
          runtimeKind: "claude",
        },
      }),
    ]);
    const session = getSession(sessionsRef);
    const sessionKey = agentSessionIdentityKey(session);
    const turnTiming = createSessionTurnTiming();
    turnTiming.recordTurnUserMessageTimestamp(sessionKey, "2026-02-22T08:00:00.000Z");

    const { handleEvent } = await observeSession(sessionsRef, {
      eventBatchWindowMs: 25,
      resolveTurnDurationMs: turnTiming.resolveTurnDurationMs,
      clearTurnDuration: turnTiming.clearTurnDuration,
    });

    handleEvent({
      type: "assistant_delta",
      externalSessionId: "session-1",
      channel: "text",
      messageId: "claude-stream:session-1:1:1:0",
      delta: "Now let me write and persist the spec.",
      timestamp: "2026-02-22T08:00:01.000Z",
    });
    handleEvent({
      type: "assistant_part",
      externalSessionId: "session-1",
      timestamp: "2026-02-22T08:00:02.000Z",
      part: {
        kind: "text",
        messageId: "claude-stream:session-1:1:1:0",
        partId: "claude-stream:session-1:1:1:0:text:0",
        text: "Now let me write and persist the spec.",
        completed: true,
      },
    });
    handleEvent({
      type: "assistant_part",
      externalSessionId: "session-1",
      timestamp: "2026-02-22T08:00:02.100Z",
      part: {
        kind: "tool",
        messageId: "assistant-tool-use",
        partId: "tool-1",
        callId: "tool-1",
        tool: "mcp__openducktor__odt_set_spec",
        toolType: "workflow",
        status: "running",
        input: { taskId: "task-1", markdown: "# Spec" },
        preview: '{"taskId":"task-1","markdown":"# Spec"}',
        startedAtMs: Date.parse("2026-02-22T08:00:02.100Z"),
      },
    });
    handleEvent({
      type: "assistant_message",
      externalSessionId: "session-1",
      messageId: "result-1",
      timestamp: "2026-02-22T08:00:03.000Z",
      message: "Spec persisted and task moved to spec_ready.",
      durationMs: 2_500,
      model: {
        providerId: "claude",
        modelId: "sonnet",
        runtimeKind: "claude",
      },
    });
    handleEvent({
      type: "user_message",
      externalSessionId: "session-1",
      messageId: "user-1",
      timestamp: "2026-02-22T08:00:04.000Z",
      message: "Continue",
      parts: [{ kind: "text", text: "Continue" }],
      state: "read",
      model: {
        providerId: "claude",
        modelId: "sonnet",
        runtimeKind: "claude",
      },
    });

    const messages = getSessionMessages(sessionsRef);
    const draftIndex = messages.findIndex(
      (message) =>
        message.id === "text:claude-stream:session-1:1:1:0:claude-stream:session-1:1:1:0:text:0",
    );
    const toolIndex = messages.findIndex(
      (message) => message.id === "tool:assistant-tool-use:tool-1",
    );
    const finalIndex = messages.findIndex((message) => message.id === "result-1");

    expect(messages[draftIndex]?.content).toBe("Now let me write and persist the spec.");
    expect(messages[draftIndex]?.meta).toMatchObject({ kind: "assistant", isFinal: false });
    expect(messages[finalIndex]?.content).toBe("Spec persisted and task moved to spec_ready.");
    expect(messages[finalIndex]?.meta).toMatchObject({
      kind: "assistant",
      isFinal: true,
      providerId: "claude",
      modelId: "sonnet",
    });
    const finalMeta = messages[finalIndex]?.meta;
    expect(finalMeta?.kind === "assistant" ? finalMeta.durationMs : undefined).toBe(2_500);
    expect(draftIndex).toBeGreaterThanOrEqual(0);
    expect(toolIndex).toBeGreaterThan(draftIndex);
    expect(finalIndex).toBeGreaterThan(toolIndex);
  });
});
