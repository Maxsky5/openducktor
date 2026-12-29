import { describe, expect, test } from "bun:test";
import {
  buildSession,
  createSessionsRef,
  findSession,
  getSession,
  getSessionMessages,
  sessionMessageAt,
  observeSession,
} from "./session-events-test-harness";

describe("agent-orchestrator session context usage and idle settlement", () => {
  test("does not derive context usage from step or final transcript messages", async () => {
    const contextUsage = { totalTokens: 900, contextWindow: 100_000 };
    const sessionsRef = createSessionsRef([
      buildSession({
        contextUsage,
        selectedModel: {
          runtimeKind: "opencode",
          providerId: "openai",
          modelId: "gpt-5",
          variant: "high",
          profileId: "Hephaestus",
        },
      }),
    ]);

    const { handleEvent } = await observeSession(sessionsRef);

    handleEvent({
      type: "assistant_part",
      externalSessionId: "session-1",
      timestamp: "2026-02-22T08:00:01.000Z",
      part: {
        kind: "text",
        messageId: "assistant-live-1",
        partId: "text-1",
        text: "Final answer",
        completed: true,
      },
    });

    handleEvent({
      type: "assistant_part",
      externalSessionId: "session-1",
      timestamp: "2026-02-22T08:00:02.000Z",
      part: {
        kind: "step",
        messageId: "assistant-live-1",
        partId: "step-finish-1",
        phase: "finish",
        reason: "tool-calls",
        totalTokens: 35_022,
        contextWindow: 200_000,
      },
    });

    handleEvent({
      type: "assistant_message",
      externalSessionId: "session-1",
      messageId: "assistant-live-1",
      timestamp: "2026-02-22T08:00:03.000Z",
      message: "Final answer",
    });

    expect(findSession(sessionsRef, "session-1")?.contextUsage).toEqual(contextUsage);
    expect(sessionMessageAt(getSession(sessionsRef), 0)?.meta).toMatchObject({
      kind: "assistant",
      isFinal: true,
    });
    expect(sessionMessageAt(getSession(sessionsRef), 0)?.meta).not.toMatchObject({
      totalTokens: 35_022,
      contextWindow: 200_000,
    });
  });

  test("keeps reasoning-only deltas out of assistant transcript messages", async () => {
    const sessionsRef = createSessionsRef([
      buildSession({
        status: "idle",
      }),
    ]);

    const { handleEvent } = await observeSession(sessionsRef);

    handleEvent({
      type: "assistant_delta",
      externalSessionId: "session-1",
      channel: "reasoning",
      messageId: "assistant-message-reasoning",
      delta: "Reason silently",
      timestamp: "2026-02-22T08:00:02.000Z",
    });

    expect(
      getSessionMessages(sessionsRef).some((message) =>
        message.content.includes("Reason silently"),
      ),
    ).toBe(false);

    handleEvent({
      type: "session_idle",
      externalSessionId: "session-1",
      timestamp: "2026-02-22T08:00:03.000Z",
    });

    expect(
      getSessionMessages(sessionsRef).some(
        (message) => message.role === "assistant" && message.content.includes("Reason silently"),
      ),
    ).toBe(false);
  });

  test("keeps starting sessions active when an early idle event arrives before kickoff send", async () => {
    const sessionsRef = createSessionsRef([
      buildSession({
        status: "starting",
      }),
    ]);

    const { handleEvent } = await observeSession(sessionsRef);

    handleEvent({
      type: "session_idle",
      externalSessionId: "session-1",
      timestamp: "2026-02-22T08:00:03.000Z",
    });

    expect(findSession(sessionsRef, "session-1")?.status).toBe("starting");
  });

  test("ignores idle until runtime activity begins, then trusts the runtime idle state", async () => {
    const sessionsRef = createSessionsRef([
      buildSession({
        status: "running",
        pendingUserMessageStartedAt: 123,
      }),
    ]);

    const { handleEvent } = await observeSession(sessionsRef);

    handleEvent({
      type: "session_idle",
      externalSessionId: "session-1",
      timestamp: "2026-02-22T08:00:03.000Z",
    });

    expect(findSession(sessionsRef, "session-1")?.status).toBe("running");
    expect(findSession(sessionsRef, "session-1")?.pendingUserMessageStartedAt).toBe(123);

    handleEvent({
      type: "assistant_part",
      externalSessionId: "session-1",
      timestamp: "2026-02-22T08:00:04.000Z",
      part: {
        kind: "subagent",
        messageId: "assistant-1",
        partId: "subagent-1",
        correlationKey: "subagent-1",
        status: "running",
        agent: "Explore",
        description: "Explore architecture quickly",
        executionMode: "background",
      },
    });
    handleEvent({
      type: "session_idle",
      externalSessionId: "session-1",
      timestamp: "2026-02-22T08:00:05.000Z",
    });

    expect(findSession(sessionsRef, "session-1")?.status).toBe("idle");
    expect(findSession(sessionsRef, "session-1")?.pendingUserMessageStartedAt).toBeUndefined();

    handleEvent({
      type: "assistant_part",
      externalSessionId: "session-1",
      timestamp: "2026-02-22T08:00:06.000Z",
      part: {
        kind: "subagent",
        messageId: "assistant-1",
        partId: "subagent-1",
        correlationKey: "subagent-1",
        status: "running",
        agent: "Explore",
        description: "Explore architecture quickly",
        executionMode: "background",
      },
    });

    expect(findSession(sessionsRef, "session-1")?.status).toBe("idle");

    handleEvent({
      type: "assistant_part",
      externalSessionId: "session-1",
      timestamp: "2026-02-22T08:00:07.000Z",
      part: {
        kind: "subagent",
        messageId: "assistant-1",
        partId: "subagent-1",
        correlationKey: "subagent-1",
        status: "completed",
        agent: "Explore",
        description: "Explore architecture quickly",
        executionMode: "background",
      },
    });

    expect(findSession(sessionsRef, "session-1")?.status).toBe("idle");
  });

  test("keeps streamed text messages through terminal idle settlement", async () => {
    const sessionsRef = createSessionsRef([
      buildSession({
        status: "idle",
      }),
    ]);

    const { handleEvent } = await observeSession(sessionsRef, {
      resolveTurnDurationMs: () => 120,
    });

    handleEvent({
      type: "assistant_delta",
      externalSessionId: "session-1",
      channel: "text",
      messageId: "assistant-buffered-1",
      delta: "Buffered answer",
      timestamp: "2026-02-22T08:00:02.000Z",
    });

    handleEvent({
      type: "session_idle",
      externalSessionId: "session-1",
      timestamp: "2026-02-22T08:00:03.000Z",
    });

    expect(
      getSessionMessages(sessionsRef).some(
        (message) => message.id === "assistant-buffered-1" && message.content === "Buffered answer",
      ),
    ).toBe(true);
    const streamedAssistant = getSessionMessages(sessionsRef).find(
      (message) => message.id === "assistant-buffered-1",
    );
    expect(streamedAssistant?.meta).toMatchObject({ kind: "assistant", isFinal: false });
  });
});
