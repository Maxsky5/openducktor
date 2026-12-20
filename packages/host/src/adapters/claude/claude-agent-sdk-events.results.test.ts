import { describe, expect, test } from "bun:test";
import type { AgentEvent } from "@openducktor/core";
import { handleClaudeSdkMessage } from "./claude-agent-sdk-events";
import {
  claudeAcceptedUserMessageFixture,
  createEventTestSession as createSession,
} from "./claude-agent-sdk-events.test-support";
import { claudeSdkMessageFixture } from "./claude-agent-sdk-test-messages";

describe("handleClaudeSdkMessage result events", () => {
  test("closes the active SDK user turn when the result ends with tool use", () => {
    const events: AgentEvent[] = [];
    const session = createSession("running");
    session.activeSdkUserTurnCount = 1;
    session.pendingUserTurnCount = 1;
    session.acceptedUserMessages.push(
      claudeAcceptedUserMessageFixture({ messageId: "user-message-1" }),
    );

    handleClaudeSdkMessage({
      session,
      timestamp: "2026-06-25T20:00:00.000Z",
      modelSelection: (model) => ({
        providerId: "claude",
        modelId: model,
        runtimeKind: "claude",
      }),
      emit: (event) => events.push(event),
      message: claudeSdkMessageFixture({
        type: "result",
        user_message_uuid: "user-message-1",
        subtype: "success",
        is_error: false,
        stop_reason: "tool_use",
        usage: { input_tokens: 1, output_tokens: 1 },
      }),
    });

    expect(session.activeSdkUserTurnCount).toBe(0);
    expect(session.pendingUserTurnCount).toBe(0);
    expect(session.activity).toBe("idle");
    expect(events).toContainEqual(
      expect.objectContaining({
        type: "session_idle",
      }),
    );
  });

  test("records the completed turn for a successful result without assistant text", () => {
    const events: AgentEvent[] = [];
    const session = createSession("running");
    session.acceptedUserMessages.push(claudeAcceptedUserMessageFixture());
    session.activeSdkUserTurnCount = 1;
    session.pendingUserTurnCount = 1;

    handleClaudeSdkMessage({
      session,
      timestamp: "2026-06-25T20:00:00.000Z",
      modelSelection: (model) => ({
        providerId: "claude",
        modelId: model,
        runtimeKind: "claude",
      }),
      emit: (event) => events.push(event),
      message: claudeSdkMessageFixture({
        type: "result",
        subtype: "success",
        uuid: "dcc7f731-b816-43af-8384-3d398334d9c1",
        user_message_uuid: "user-message-1",
        is_error: false,
        stop_reason: "tool_use",
        usage: { input_tokens: 1, output_tokens: 1 },
      }),
    });

    expect(session.lastSuccessfulResultTurnIndex).toBe(1);
    expect(session.lastAssistantTextFinal).toBeUndefined();
    expect(events).toContainEqual(
      expect.objectContaining({
        type: "session_turn_finished",
        completionId: "dcc7f731-b816-43af-8384-3d398334d9c1",
        messageIds: ["user-message-1"],
        turnOutcome: "completed",
      }),
    );
    const idle = events.find((event) => event.type === "session_idle");
    expect(idle).toBeDefined();
    expect(idle).not.toHaveProperty("turnOutcome");
    expect(events).toContainEqual(
      expect.objectContaining({
        type: "assistant_message",
        message: "",
      }),
    );
  });

  test("leaves a deferred tool result without a final assistant marker", () => {
    const events: AgentEvent[] = [];
    const session = createSession("running");
    session.acceptedUserMessages.push(claudeAcceptedUserMessageFixture());
    session.activeSdkUserTurnCount = 1;
    session.pendingUserTurnCount = 1;

    handleClaudeSdkMessage({
      session,
      timestamp: "2026-06-25T20:00:00.000Z",
      modelSelection: (model) => ({
        providerId: "claude",
        modelId: model,
        runtimeKind: "claude",
      }),
      emit: (event) => events.push(event),
      message: claudeSdkMessageFixture({
        type: "result",
        user_message_uuid: "user-message-1",
        subtype: "success",
        is_error: false,
        result: "",
        terminal_reason: "tool_deferred",
        stop_reason: "tool_use",
        usage: { input_tokens: 1, output_tokens: 1 },
      }),
    });

    expect(session.lastSuccessfulResultTurnIndex).toBeUndefined();
    expect(events).not.toContainEqual(expect.objectContaining({ type: "assistant_message" }));
  });

  test("closes the active SDK user turn on terminal results while queued turns remain pending", () => {
    const events: AgentEvent[] = [];
    const session = createSession("running");
    session.activeSdkUserTurnCount = 1;
    session.pendingUserTurnCount = 2;
    session.acceptedUserMessages.push(
      claudeAcceptedUserMessageFixture({ messageId: "user-message-1" }),
      claudeAcceptedUserMessageFixture({ messageId: "user-message-2" }),
    );

    handleClaudeSdkMessage({
      session,
      timestamp: "2026-06-25T20:00:00.000Z",
      modelSelection: (model) => ({
        providerId: "claude",
        modelId: model,
        runtimeKind: "claude",
      }),
      emit: (event) => events.push(event),
      message: claudeSdkMessageFixture({
        type: "result",
        user_message_uuid: "user-message-1",
        subtype: "success",
        is_error: false,
        stop_reason: "end_turn",
        result: "done",
        usage: { input_tokens: 1, output_tokens: 1 },
      }),
    });

    expect(session.activeSdkUserTurnCount).toBe(0);
    expect(session.pendingUserTurnCount).toBe(1);
    expect(session.activity).toBe("running");
    expect(events).not.toContainEqual(
      expect.objectContaining({
        type: "session_idle",
      }),
    );
  });

  test("emits final assistant text carried only by a successful result", () => {
    const events: AgentEvent[] = [];
    const session = createSession();

    handleClaudeSdkMessage({
      session,
      timestamp: "2026-06-25T20:00:00.000Z",
      modelSelection: (model) => ({
        providerId: "claude",
        modelId: model,
        runtimeKind: "claude",
      }),
      emit: (event) => events.push(event),
      message: claudeSdkMessageFixture({
        type: "result",
        subtype: "success",
        uuid: "dcc7f731-b816-43af-8384-3d398334d9c1",
        session_id: "session-1",
        is_error: false,
        result: "FINALSMOKE_VISIBLE",
        stop_reason: "end_turn",
        terminal_reason: "completed",
        usage: { input_tokens: 0, output_tokens: 0 },
      }),
    });

    expect(session.activity).toBe("idle");
    expect(events).toEqual([
      {
        type: "assistant_message",
        externalSessionId: "session-1",
        timestamp: "2026-06-25T20:00:00.000Z",
        messageId: "dcc7f731-b816-43af-8384-3d398334d9c1",
        message: "FINALSMOKE_VISIBLE",
      },
      {
        type: "session_turn_finished",
        externalSessionId: "session-1",
        timestamp: "2026-06-25T20:00:00.000Z",
        completionId: "dcc7f731-b816-43af-8384-3d398334d9c1",
        messageIds: [],
        turnOutcome: "completed",
      },
      {
        type: "session_idle",
        externalSessionId: "session-1",
        timestamp: "2026-06-25T20:00:00.000Z",
      },
    ]);
  });

  test("keeps result metadata tied to the accepted turn when the next model is selected", () => {
    const events: AgentEvent[] = [];
    const acceptedTurnModel = {
      providerId: "claude",
      modelId: "configured-model",
      runtimeKind: "claude" as const,
      variant: "high",
      profileId: "profile-1",
    };
    const selectedNextModel = {
      providerId: "claude",
      modelId: "claude-opus-4-6",
      runtimeKind: "claude" as const,
      variant: "xhigh",
      profileId: "profile-1",
    };
    const session = {
      ...createSession(),
      model: selectedNextModel,
    };
    session.acceptedUserMessages.push(
      claudeAcceptedUserMessageFixture({ model: acceptedTurnModel }),
    );
    session.pendingUserTurnCount = 1;
    const input = {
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
      ...input,
      message: claudeSdkMessageFixture({
        type: "assistant",
        uuid: "befb9ace-857d-4900-8d40-a428dd99cc46",
        session_id: "session-1",
        parent_tool_use_id: null,
        message: {
          role: "assistant",
          model: "claude-sonnet-4-6",
          stop_reason: "end_turn",
          content: [{ type: "text", text: "Final answer" }],
        },
      }),
    });

    handleClaudeSdkMessage({
      ...input,
      timestamp: "2026-06-25T20:00:02.000Z",
      message: claudeSdkMessageFixture({
        type: "result",
        user_message_uuid: "user-message-1",
        subtype: "success",
        uuid: "dcc7f731-b816-43af-8384-3d398334d9c1",
        session_id: "session-1",
        is_error: false,
        duration_ms: 2_000,
        result: "Final answer",
        stop_reason: "end_turn",
        terminal_reason: "completed",
        usage: { input_tokens: 1, output_tokens: 2 },
      }),
    });

    expect(session.model).toEqual(selectedNextModel);
    expect(events).toContainEqual({
      type: "assistant_message",
      externalSessionId: "session-1",
      timestamp: "2026-06-25T20:00:02.000Z",
      messageId: "befb9ace-857d-4900-8d40-a428dd99cc46",
      message: "Final answer",
      forkPoint: { messageId: "befb9ace-857d-4900-8d40-a428dd99cc46" },
      model: {
        providerId: "claude",
        modelId: "claude-sonnet-4-6",
        runtimeKind: "claude",
        variant: "high",
        profileId: "profile-1",
      },
    });
  });

  test("does not use the persistent SDK query duration as the visible turn duration", () => {
    const events: AgentEvent[] = [];
    const session = createSession();
    session.acceptedUserMessages.push(claudeAcceptedUserMessageFixture());
    session.pendingUserTurnCount = 1;

    handleClaudeSdkMessage({
      session,
      timestamp: "2026-06-25T23:23:18.000Z",
      modelSelection: (model) => ({
        providerId: "claude",
        modelId: model,
        runtimeKind: "claude",
      }),
      emit: (event) => events.push(event),
      message: claudeSdkMessageFixture({
        type: "result",
        user_message_uuid: "user-message-1",
        subtype: "success",
        uuid: "90aa9a3a-d1f6-4dda-88fb-d56e8ac6711a",
        session_id: "session-1",
        is_error: false,
        duration_ms: 12_198_000,
        result: "Build complete.",
        stop_reason: "end_turn",
        terminal_reason: "completed",
        usage: { input_tokens: 1, output_tokens: 2 },
      }),
    });

    expect(events).toContainEqual({
      type: "assistant_message",
      externalSessionId: "session-1",
      timestamp: "2026-06-25T23:23:18.000Z",
      messageId: "90aa9a3a-d1f6-4dda-88fb-d56e8ac6711a",
      message: "Build complete.",
    });
  });

  test("finalizes streamed assistant text with the stream id when the result carries the final text", () => {
    const events: AgentEvent[] = [];
    const session = createSession();
    session.acceptedUserMessages.push(claudeAcceptedUserMessageFixture());
    session.pendingUserTurnCount = 1;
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
        type: "stream_event",
        uuid: "9def3c6e-18d1-4706-8032-9ab256a177f9",
        session_id: "session-1",
        parent_tool_use_id: null,
        event: {
          type: "content_block_delta",
          index: 0,
          delta: { type: "text_delta", text: "Final result" },
        },
      }),
    });

    handleClaudeSdkMessage({
      ...commonInput,
      message: claudeSdkMessageFixture({
        type: "result",
        user_message_uuid: "user-message-1",
        subtype: "success",
        uuid: "dcc7f731-b816-43af-8384-3d398334d9c1",
        session_id: "session-1",
        is_error: false,
        result: "Final result",
        stop_reason: "end_turn",
        terminal_reason: "completed",
        usage: { input_tokens: 0, output_tokens: 0 },
      }),
    });

    expect(events).toEqual([
      expect.objectContaining({
        type: "assistant_delta",
        messageId: "claude-stream:session-1:1:1:0",
      }),
      expect.objectContaining({
        type: "assistant_message",
        messageId: "claude-stream:session-1:1:1:0",
        message: "Final result",
      }),
      expect.objectContaining({
        type: "session_turn_finished",
        completionId: "dcc7f731-b816-43af-8384-3d398334d9c1",
        messageIds: ["user-message-1"],
        turnOutcome: "completed",
      }),
      expect.objectContaining({ type: "session_idle" }),
    ]);
  });

  test("finalizes multi-block streamed result text without keeping duplicate stream rows", () => {
    const events: AgentEvent[] = [];
    const session = createSession();
    session.acceptedUserMessages.push(claudeAcceptedUserMessageFixture());
    session.pendingUserTurnCount = 1;
    session.streamAssistantMessageIdsByBlockIndex.set(0, "claude-stream:session-1:1:1:0");
    session.streamAssistantMessageIdsByBlockIndex.set(1, "claude-stream:session-1:1:1:1");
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
        type: "result",
        user_message_uuid: "user-message-1",
        subtype: "success",
        uuid: "dcc7f731-b816-43af-8384-3d398334d9c1",
        session_id: "session-1",
        is_error: false,
        result: "First block\nSecond block",
        stop_reason: "end_turn",
        terminal_reason: "completed",
        usage: { input_tokens: 0, output_tokens: 0 },
      }),
    });

    expect(events).toEqual([
      expect.objectContaining({
        type: "transcript_retracted",
        messageIds: ["claude-stream:session-1:1:1:1"],
      }),
      expect.objectContaining({
        type: "assistant_message",
        messageId: "claude-stream:session-1:1:1:0",
        message: "First block\nSecond block",
      }),
      expect.objectContaining({
        type: "session_turn_finished",
        completionId: "dcc7f731-b816-43af-8384-3d398334d9c1",
        messageIds: ["user-message-1"],
        turnOutcome: "completed",
      }),
      expect.objectContaining({ type: "session_idle" }),
    ]);
  });

  test("preserves a native response id shared by multiple streamed text blocks", () => {
    const events: AgentEvent[] = [];
    const session = createSession();
    session.acceptedUserMessages.push(claudeAcceptedUserMessageFixture());
    session.pendingUserTurnCount = 1;
    session.streamAssistantMessageIdsByBlockIndex.set(0, "native-response-1");
    session.streamAssistantMessageIdsByBlockIndex.set(1, "native-response-1");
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
        type: "result",
        user_message_uuid: "user-message-1",
        subtype: "success",
        uuid: "dcc7f731-b816-43af-8384-3d398334d9c1",
        session_id: "session-1",
        is_error: false,
        result: "First block\nSecond block",
        stop_reason: "end_turn",
        terminal_reason: "completed",
        usage: { input_tokens: 0, output_tokens: 0 },
      }),
    });

    expect(events).toEqual([
      expect.objectContaining({
        type: "assistant_message",
        messageId: "native-response-1",
        message: "First block\nSecond block",
      }),
      expect.objectContaining({
        type: "session_turn_finished",
        completionId: "dcc7f731-b816-43af-8384-3d398334d9c1",
        messageIds: ["user-message-1"],
        turnOutcome: "completed",
      }),
      expect.objectContaining({ type: "session_idle" }),
    ]);
  });

  test("does not reuse stream ids after result-finalized text when Claude omits message_start", () => {
    const events: AgentEvent[] = [];
    const session = createSession();
    session.acceptedUserMessages.push(claudeAcceptedUserMessageFixture());
    session.pendingUserTurnCount = 1;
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
        type: "stream_event",
        uuid: "9def3c6e-18d1-4706-8032-9ab256a177f9",
        session_id: "session-1",
        parent_tool_use_id: null,
        event: {
          type: "content_block_delta",
          index: 0,
          delta: { type: "text_delta", text: "First result" },
        },
      }),
    });
    handleClaudeSdkMessage({
      ...commonInput,
      message: claudeSdkMessageFixture({
        type: "result",
        user_message_uuid: "user-message-1",
        subtype: "success",
        uuid: "dcc7f731-b816-43af-8384-3d398334d9c1",
        session_id: "session-1",
        is_error: false,
        result: "First result",
        stop_reason: "end_turn",
        terminal_reason: "completed",
        usage: { input_tokens: 0, output_tokens: 0 },
      }),
    });

    session.acceptedUserMessages.push(claudeAcceptedUserMessageFixture());
    session.pendingUserTurnCount = 1;
    handleClaudeSdkMessage({
      ...commonInput,
      message: claudeSdkMessageFixture({
        type: "stream_event",
        uuid: "2d04ba25-bf57-4aff-85c5-c75cb7698460",
        session_id: "session-1",
        parent_tool_use_id: null,
        event: {
          type: "content_block_delta",
          index: 0,
          delta: { type: "text_delta", text: "Second result" },
        },
      }),
    });

    expect(
      events
        .filter((event) => event.type === "assistant_delta" || event.type === "assistant_message")
        .map((event) => event.messageId),
    ).toEqual([
      "claude-stream:session-1:1:1:0",
      "claude-stream:session-1:1:1:0",
      "claude-stream:session-1:2:2:0",
    ]);
  });

  test("keeps streamed intermediate tool-use text separate from final result text", () => {
    const events: AgentEvent[] = [];
    const session = createSession();
    session.acceptedUserMessages.push(claudeAcceptedUserMessageFixture());
    session.pendingUserTurnCount = 1;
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
        type: "stream_event",
        uuid: "9def3c6e-18d1-4706-8032-9ab256a177f9",
        session_id: "session-1",
        parent_tool_use_id: null,
        event: {
          type: "content_block_delta",
          index: 0,
          delta: { type: "text_delta", text: "Now let me write and persist the spec." },
        },
      }),
    });

    handleClaudeSdkMessage({
      ...commonInput,
      message: claudeSdkMessageFixture({
        type: "assistant",
        uuid: "346c6a8a-f6a5-4e9c-8815-f4d2d457fa07",
        session_id: "session-1",
        parent_tool_use_id: null,
        message: {
          role: "assistant",
          model: "claude-sonnet-4-6",
          stop_reason: "tool_use",
          content: [
            { type: "text", text: "Now let me write and persist the spec." },
            {
              type: "tool_use",
              id: "tool-1",
              name: "mcp__openducktor__odt_set_spec",
              input: { taskId: "task-1", markdown: "# Spec" },
            },
          ],
        },
      }),
    });

    handleClaudeSdkMessage({
      ...commonInput,
      message: claudeSdkMessageFixture({
        type: "result",
        user_message_uuid: "user-message-1",
        subtype: "success",
        uuid: "dcc7f731-b816-43af-8384-3d398334d9c1",
        session_id: "session-1",
        is_error: false,
        result: "Spec persisted and task moved to spec_ready.",
        stop_reason: "end_turn",
        terminal_reason: "completed",
        usage: { input_tokens: 0, output_tokens: 0 },
      }),
    });

    expect(events).toEqual([
      expect.objectContaining({
        type: "assistant_delta",
        messageId: "claude-stream:session-1:1:1:0",
        delta: "Now let me write and persist the spec.",
      }),
      expect.objectContaining({
        type: "transcript_retracted",
        messageIds: ["claude-stream:session-1:1:1:0"],
      }),
      expect.objectContaining({
        type: "assistant_part",
        part: expect.objectContaining({
          kind: "text",
          messageId: "346c6a8a-f6a5-4e9c-8815-f4d2d457fa07",
          text: "Now let me write and persist the spec.",
          completed: true,
        }),
      }),
      expect.objectContaining({
        type: "assistant_part",
        part: expect.objectContaining({
          kind: "tool",
          callId: "tool-1",
          status: "running",
        }),
      }),
      expect.objectContaining({
        type: "assistant_message",
        messageId: "dcc7f731-b816-43af-8384-3d398334d9c1",
        message: "Spec persisted and task moved to spec_ready.",
      }),
      expect.objectContaining({
        type: "session_turn_finished",
        completionId: "dcc7f731-b816-43af-8384-3d398334d9c1",
        messageIds: ["user-message-1"],
        turnOutcome: "completed",
      }),
      expect.objectContaining({ type: "session_idle" }),
    ]);
  });

  test("does not treat result usage totals as current context usage", () => {
    const events: AgentEvent[] = [];
    const session = createSession();

    handleClaudeSdkMessage({
      session,
      timestamp: "2026-06-25T20:00:00.000Z",
      modelSelection: (model) => ({
        providerId: "claude",
        modelId: model,
        runtimeKind: "claude",
      }),
      emit: (event) => events.push(event),
      message: claudeSdkMessageFixture({
        type: "result",
        subtype: "success",
        uuid: "dcc7f731-b816-43af-8384-3d398334d9c1",
        session_id: "session-1",
        is_error: false,
        result: "FINAL_WITH_USAGE",
        stop_reason: "end_turn",
        terminal_reason: "completed",
        usage: { input_tokens: 3, output_tokens: 5 },
        modelUsage: {
          "claude-sonnet-4-6": {
            contextWindow: 200_000,
            maxOutputTokens: 64_000,
          },
        },
      }),
    });

    expect(events).toEqual([
      {
        type: "assistant_message",
        externalSessionId: "session-1",
        timestamp: "2026-06-25T20:00:00.000Z",
        messageId: "dcc7f731-b816-43af-8384-3d398334d9c1",
        message: "FINAL_WITH_USAGE",
      },
      {
        type: "session_turn_finished",
        externalSessionId: "session-1",
        timestamp: "2026-06-25T20:00:00.000Z",
        completionId: "dcc7f731-b816-43af-8384-3d398334d9c1",
        messageIds: [],
        turnOutcome: "completed",
      },
      {
        type: "session_idle",
        externalSessionId: "session-1",
        timestamp: "2026-06-25T20:00:00.000Z",
      },
    ]);
  });
  test("completes a deferred-tool turn once and emits no completion for a bare idle state", () => {
    const events: AgentEvent[] = [];
    const session = createSession("running");
    session.activeSdkUserTurnCount = 1;
    session.pendingUserTurnCount = 1;
    session.acceptedUserMessages.push(
      claudeAcceptedUserMessageFixture({ messageId: "user-message-1" }),
    );
    session.sdkState = "running";
    const handle = (message: Parameters<typeof claudeSdkMessageFixture>[0]) =>
      handleClaudeSdkMessage({
        session,
        timestamp: "2026-06-25T20:00:00.000Z",
        modelSelection: (model) => ({
          providerId: "claude",
          modelId: model,
          runtimeKind: "claude",
        }),
        emit: (event) => events.push(event),
        message: claudeSdkMessageFixture(message),
      });
    const idleState = {
      type: "system",
      subtype: "session_state_changed",
      state: "idle",
      session_id: session.externalSessionId,
    } as const;

    handle({
      type: "result",
      user_message_uuid: "user-message-1",
      subtype: "success",
      is_error: false,
      result: "",
      terminal_reason: "tool_deferred",
      stop_reason: "tool_use",
      usage: { input_tokens: 1, output_tokens: 1 },
    });
    expect(events.filter((event) => event.type === "session_idle")).toEqual([]);
    expect(events.filter((event) => event.type === "session_turn_finished")).toEqual([
      expect.objectContaining({ messageIds: ["user-message-1"], turnOutcome: "completed" }),
    ]);
    handle(idleState);
    const idle = events.find((event) => event.type === "session_idle");
    expect(idle).toBeDefined();
    expect(idle).not.toHaveProperty("turnOutcome");
    expect(events.filter((event) => event.type === "session_turn_finished")).toHaveLength(1);

    events.length = 0;
    session.activity = "running";
    handle(idleState);
    const [bareIdle] = events.filter((event) => event.type === "session_idle");
    expect(bareIdle).toBeDefined();
    expect(bareIdle).not.toHaveProperty("turnOutcome");
    expect(events.filter((event) => event.type === "session_turn_finished")).toEqual([]);
  });

  describe("auto mode unchecked calls", () => {
    const AUTO_MODE_UNCHECKED_ERROR =
      "Auto mode could not check some actions Claude tried, so they did not run: mcp__semble__search. To run them, try again or use another permission mode. [auto_mode_unchecked]";
    // The result shape of Claude Code 2.1.352 after auto mode gave no verdict for a call.
    const finishTurn = (errors: string[]): AgentEvent[] => {
      const events: AgentEvent[] = [];
      const session = createSession("running");
      session.pendingUserTurnCount = 1;
      session.acceptedUserMessages.push(
        claudeAcceptedUserMessageFixture({ messageId: "user-message-1" }),
      );
      handleClaudeSdkMessage({
        session,
        timestamp: "2026-06-25T20:00:00.000Z",
        modelSelection: (model) => ({
          providerId: "claude",
          modelId: model,
          runtimeKind: "claude",
        }),
        emit: (event) => events.push(event),
        message: claudeSdkMessageFixture({
          type: "result",
          user_message_uuid: "user-message-1",
          subtype: "success",
          uuid: "4720151b-7b89-48a8-be28-3ca60f84959a",
          session_id: "session-1",
          is_error: errors.length > 0,
          result: "DONE",
          stop_reason: "end_turn",
          terminal_reason: "completed",
          permission_denials:
            errors.length > 0
              ? [
                  {
                    tool_name: "mcp__semble__search",
                    tool_use_id: "toolu-1",
                    tool_input: { query: "autopilot" },
                    auto_mode_unchecked: "no_verdict",
                  },
                ]
              : [],
          errors,
          usage: { input_tokens: 6, output_tokens: 532 },
        }),
      });
      return events;
    };

    test("completes the turn as a clean result does, with a warning", () => {
      const warned = finishTurn([AUTO_MODE_UNCHECKED_ERROR]);
      const clean = finishTurn([]);

      expect(warned).toEqual(
        clean.map((event) =>
          event.type === "session_turn_finished"
            ? {
                ...event,
                warning: {
                  messageId: "claude-result-warning:4720151b-7b89-48a8-be28-3ca60f84959a",
                  title: "Some actions did not run",
                  message: AUTO_MODE_UNCHECKED_ERROR,
                },
              }
            : event,
        ),
      );
      expect(clean).toContainEqual(
        expect.objectContaining({ type: "session_turn_finished", turnOutcome: "completed" }),
      );
    });

    test("fails the turn when another error comes with it", () => {
      const events = finishTurn([AUTO_MODE_UNCHECKED_ERROR, "API Error: overloaded"]);

      expect(events).toContainEqual(expect.objectContaining({ type: "turn_error" }));
      const finished = events.find((event) => event.type === "session_turn_finished");
      expect(finished).toEqual(expect.objectContaining({ turnOutcome: "failed" }));
      expect(finished).not.toHaveProperty("warning");
    });
  });
});
