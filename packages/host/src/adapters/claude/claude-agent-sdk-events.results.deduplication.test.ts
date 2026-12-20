import { describe, expect, test } from "bun:test";
import type { AgentEvent } from "@openducktor/core";
import { handleClaudeSdkMessage } from "./claude-agent-sdk-events";
import {
  claudeAcceptedUserMessageFixture,
  createEventTestSession as createSession,
} from "./claude-agent-sdk-events.test-support";
import { claudeSdkMessageFixture } from "./claude-agent-sdk-test-messages";

describe("handleClaudeSdkMessage result deduplication", () => {
  test("adds the fork point to the same reply only after the completed result", () => {
    const events: AgentEvent[] = [];
    const session = createSession();
    const commonInput = {
      session,
      timestamp: "2026-06-25T20:00:00.000Z",
      modelSelection: (model: string) => ({
        providerId: "claude",
        modelId: model,
        runtimeKind: "claude" as const,
      }),
      emit: (event: AgentEvent) => events.push(event),
    };

    handleClaudeSdkMessage({
      ...commonInput,
      message: claudeSdkMessageFixture({
        type: "assistant",
        uuid: "c7448f99-fd5e-4080-8ee9-a0821866c71f",
        session_id: "session-1",
        parent_tool_use_id: null,
        message: {
          id: "native-response-first",
          role: "assistant",
          model: "claude-sonnet-4-6",
          stop_reason: "end_turn",
          content: [{ type: "text", text: "Spec persisted." }],
        },
      }),
    });

    expect(events.at(-1)).not.toHaveProperty("forkPoint");

    handleClaudeSdkMessage({
      ...commonInput,
      message: claudeSdkMessageFixture({
        type: "result",
        subtype: "success",
        uuid: "0e3962b1-c5c6-42b9-840e-47fbc2f792c0",
        session_id: "session-1",
        is_error: false,
        result: "Spec persisted.",
        stop_reason: "end_turn",
        terminal_reason: "completed",
        usage: { input_tokens: 0, output_tokens: 0 },
      }),
    });

    const replies = events.filter((event) => event.type === "assistant_message");
    expect(new Set(replies.map((event) => event.messageId)).size).toBe(1);
    expect(replies.at(-1)).toMatchObject({
      forkPoint: { messageId: "native-response-first" },
    });
    expect(session.completedReplyChainIds?.get("native-response-first")).toBe(
      "c7448f99-fd5e-4080-8ee9-a0821866c71f",
    );
    expect(session.activity).toBe("idle");
    expect(events.map((event) => event.type)).toEqual([
      "assistant_message",
      "assistant_message",
      "session_turn_finished",
      "session_idle",
    ]);
  });

  test("finalizes successful result text already emitted as an intermediate assistant part", () => {
    const events: AgentEvent[] = [];
    const session = createSession();
    const commonInput = {
      session,
      timestamp: "2026-06-25T20:00:00.000Z",
      modelSelection: (model: string) => ({
        providerId: "claude",
        modelId: model,
        runtimeKind: "claude" as const,
      }),
      emit: (event: AgentEvent) => events.push(event),
    };

    handleClaudeSdkMessage({
      ...commonInput,
      message: claudeSdkMessageFixture({
        type: "assistant",
        uuid: "c7448f99-fd5e-4080-8ee9-a0821866c71f",
        session_id: "session-1",
        parent_tool_use_id: null,
        message: {
          role: "assistant",
          model: "claude-sonnet-4-6",
          stop_reason: "max_tokens",
          content: [{ type: "text", text: "Partial answer" }],
        },
      }),
    });

    handleClaudeSdkMessage({
      ...commonInput,
      message: claudeSdkMessageFixture({
        type: "result",
        subtype: "success",
        uuid: "0e3962b1-c5c6-42b9-840e-47fbc2f792c0",
        session_id: "session-1",
        is_error: false,
        result: "Partial answer",
        stop_reason: "end_turn",
        terminal_reason: "completed",
        usage: { input_tokens: 0, output_tokens: 0 },
      }),
    });

    const finalMessages = events.filter((event) => event.type === "assistant_message");
    expect(finalMessages).toHaveLength(1);
    expect(finalMessages[0]).toEqual(
      expect.objectContaining({
        messageId: "c7448f99-fd5e-4080-8ee9-a0821866c71f",
        message: "Partial answer",
        reportedModelId: "claude-sonnet-4-6",
      }),
    );
    expect(events[0]).toMatchObject({ reportedModelId: "claude-sonnet-4-6" });
    expect(events.map((event) => event.type)).toEqual([
      "assistant_part",
      "assistant_message",
      "session_turn_finished",
      "session_idle",
    ]);
    expect(session.activity).toBe("idle");
  });

  test("finalizes intermediate text while earlier queued turns are completing", () => {
    const events: AgentEvent[] = [];
    const session = createSession("running");
    session.acceptedUserMessages.push(
      claudeAcceptedUserMessageFixture({
        messageId: "user-1",
        text: "First",
        timestamp: "2026-06-25T19:59:00.000Z",
      }),
      claudeAcceptedUserMessageFixture({
        messageId: "user-2",
        text: "Second",
        timestamp: "2026-06-25T19:59:30.000Z",
      }),
    );
    session.pendingUserTurnCount = 2;
    const commonInput = {
      session,
      timestamp: "2026-06-25T20:00:00.000Z",
      modelSelection: (model: string) => ({
        providerId: "claude",
        modelId: model,
        runtimeKind: "claude" as const,
      }),
      emit: (event: AgentEvent) => events.push(event),
    };

    handleClaudeSdkMessage({
      ...commonInput,
      message: claudeSdkMessageFixture({
        type: "assistant",
        uuid: "c7448f99-fd5e-4080-8ee9-a0821866c71f",
        session_id: "session-1",
        parent_tool_use_id: null,
        message: {
          role: "assistant",
          model: "claude-sonnet-4-6",
          stop_reason: "max_tokens",
          content: [{ type: "text", text: "First queued result" }],
        },
      }),
    });

    handleClaudeSdkMessage({
      ...commonInput,
      message: claudeSdkMessageFixture({
        type: "result",
        user_message_uuid: "user-1",
        subtype: "success",
        uuid: "0e3962b1-c5c6-42b9-840e-47fbc2f792c0",
        session_id: "session-1",
        is_error: false,
        result: "First queued result",
        stop_reason: "end_turn",
        terminal_reason: "completed",
        usage: { input_tokens: 0, output_tokens: 0 },
      }),
    });

    const finalMessages = events.filter((event) => event.type === "assistant_message");
    expect(finalMessages).toHaveLength(1);
    expect(finalMessages[0]).toEqual(
      expect.objectContaining({
        messageId: "c7448f99-fd5e-4080-8ee9-a0821866c71f",
        message: "First queued result",
      }),
    );
    expect(events.map((event) => event.type)).toEqual([
      "assistant_part",
      "assistant_message",
      "session_turn_finished",
      "session_status",
    ]);
    expect(session.pendingUserTurnCount).toBe(1);
    expect(session.activity).toBe("running");
  });
});
