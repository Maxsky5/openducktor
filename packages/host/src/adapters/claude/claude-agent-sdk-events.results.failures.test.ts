import { describe, expect, test } from "bun:test";
import type { AgentEvent } from "@openducktor/core";
import { handleClaudeSdkMessage } from "./claude-agent-sdk-events";
import { toClaudeHistoryMessages } from "./claude-agent-sdk-history";
import type { ClaudeHistoryMessage } from "./claude-agent-sdk-history-messages";
import {
  claudeAcceptedUserMessageFixture,
  createEventTestSession as createSession,
} from "./claude-agent-sdk-events.test-support";
import { claudeSdkMessageFixture } from "./claude-agent-sdk-test-messages";

describe("handleClaudeSdkMessage failed results", () => {
  const steerStopResults = [
    {
      stopped: "the streamed reply",
      result: (queuedTurnCount: number) =>
        claudeSdkMessageFixture({
          type: "result",
          user_message_uuid: "user-message-1",
          subtype: "error_during_execution",
          uuid: "679c1167-1413-4191-8740-cc3a6abce872",
          session_id: "session-1",
          is_error: true,
          errors: ["[ede_diagnostic] result_type=user"],
          terminal_reason: "aborted_streaming",
          queued_turn_count: queuedTurnCount,
          usage: { input_tokens: 0, output_tokens: 0 },
        }),
    },
    {
      stopped: "a running tool",
      result: (queuedTurnCount: number) =>
        claudeSdkMessageFixture({
          type: "result",
          user_message_uuid: "user-message-1",
          subtype: "success",
          uuid: "076fc683-46fc-453e-8c05-aa8934d30eaf",
          session_id: "session-1",
          is_error: false,
          result: "",
          stop_reason: "tool_use",
          terminal_reason: "aborted_tools",
          queued_turn_count: queuedTurnCount,
          usage: { input_tokens: 0, output_tokens: 0 },
        }),
    },
  ];

  test.each(steerStopResults)(
    "keeps the turn running when a steered message stops $stopped",
    ({ result }) => {
      const events: AgentEvent[] = [];
      const session = createSession("running");
      session.pendingUserTurnCount = 1;
      session.acceptedUserMessages.push(
        claudeAcceptedUserMessageFixture({ messageId: "user-message-1" }),
      );
      session.unreadSteeredUserMessages.set(
        "steered-1",
        claudeAcceptedUserMessageFixture({ messageId: "steered-1" }),
      );
      const handle = (message: ReturnType<typeof result>) =>
        handleClaudeSdkMessage({
          session,
          timestamp: "2026-06-25T20:00:00.000Z",
          modelSelection: (model) => ({
            providerId: "claude",
            modelId: model,
            runtimeKind: "claude",
          }),
          emit: (event) => events.push(event),
          message,
        });

      handle(result(1));

      expect(events).toEqual([]);
      expect(session.activity).toBe("running");
      expect(session.pendingUserTurnCount).toBe(1);

      handle(result(0));

      expect(events.map((event) => event.type)).toEqual([
        "turn_error",
        "session_turn_finished",
        "session_idle",
      ]);
    },
  );

  test("names the terminal reason of a failed result without errors or text", () => {
    const events: AgentEvent[] = [];
    const session = createSession("running");
    session.pendingUserTurnCount = 1;
    session.acceptedUserMessages.push(
      claudeAcceptedUserMessageFixture({ messageId: "user-message-1" }),
    );

    handleClaudeSdkMessage({
      session,
      timestamp: "2026-06-25T20:00:00.000Z",
      modelSelection: (model) => ({ providerId: "claude", modelId: model, runtimeKind: "claude" }),
      emit: (event) => events.push(event),
      message: claudeSdkMessageFixture({
        type: "result",
        user_message_uuid: "user-message-1",
        subtype: "success",
        uuid: "076fc683-46fc-453e-8c05-aa8934d30eaf",
        session_id: "session-1",
        is_error: false,
        result: "",
        stop_reason: "tool_use",
        terminal_reason: "aborted_tools",
        usage: { input_tokens: 0, output_tokens: 0 },
      }),
    });

    expect(events).toContainEqual(
      expect.objectContaining({
        type: "turn_error",
        message: "Claude Agent SDK result failed: aborted_tools",
      }),
    );
  });

  test("ends a turn that the user stopped with a reject as interrupted, without an error", () => {
    const events: AgentEvent[] = [];
    const session = createSession("running");
    session.pendingUserTurnCount = 1;
    session.acceptedUserMessages.push(
      claudeAcceptedUserMessageFixture({ messageId: "user-message-1" }),
    );
    session.userRejectStopsTurn = true;

    handleClaudeSdkMessage({
      session,
      timestamp: "2026-06-25T20:00:00.000Z",
      modelSelection: (model) => ({ providerId: "claude", modelId: model, runtimeKind: "claude" }),
      emit: (event) => events.push(event),
      message: claudeSdkMessageFixture({
        type: "result",
        user_message_uuid: "user-message-1",
        subtype: "error_during_execution",
        uuid: "d3f2a4c1-55b6-4c1e-9a6e-7c1d2b3a4e5f",
        session_id: "session-1",
        is_error: true,
        errors: ["[ede_diagnostic] result_type=user last_content_type=n/a stop_reason=tool_use"],
        terminal_reason: "aborted_tools",
        usage: { input_tokens: 0, output_tokens: 0 },
      }),
    });

    expect(events.map((event) => event.type)).not.toContain("turn_error");
    expect(events).toContainEqual(
      expect.objectContaining({ type: "session_turn_finished", turnOutcome: "interrupted" }),
    );
    expect(session.userRejectStopsTurn).toBeUndefined();
  });

  test("reports failed Claude results and settles the session idle", () => {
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
        subtype: "error_during_execution",
        uuid: "679c1167-1413-4191-8740-cc3a6abce872",
        session_id: "session-1",
        is_error: true,
        errors: ["API Error: an image in the conversation could not be processed."],
        usage: { input_tokens: 5, output_tokens: 0 },
      }),
    });

    expect(session.activity).toBe("idle");
    expect(events).toEqual([
      expect.objectContaining({
        type: "turn_error",
        messageId: "679c1167-1413-4191-8740-cc3a6abce872",
        message: "API Error: an image in the conversation could not be processed.",
      }),
      expect.objectContaining({
        type: "session_turn_finished",
        completionId: "679c1167-1413-4191-8740-cc3a6abce872",
        messageIds: ["user-message-1"],
        turnOutcome: "failed",
      }),
      expect.objectContaining({
        type: "session_idle",
        externalSessionId: "session-1",
      }),
    ]);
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

  test("reports terminal Claude image errors and settles the session idle", () => {
    const events: AgentEvent[] = [];
    const session = createSession("running");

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
        is_error: false,
        stop_reason: "end_turn",
        terminal_reason: "image_error",
        result: "API Error: an image in the conversation could not be processed and was removed.",
        usage: { input_tokens: 5, output_tokens: 1 },
      }),
    });

    expect(session.activity).toBe("idle");
    expect(events).toEqual([
      expect.objectContaining({
        type: "turn_error",
        message: "API Error: an image in the conversation could not be processed and was removed.",
      }),
      expect.objectContaining({
        type: "session_turn_finished",
        messageIds: [],
        turnOutcome: "failed",
      }),
      expect.objectContaining({
        type: "session_idle",
        externalSessionId: "session-1",
      }),
    ]);
  });

  test("keeps a tool-use result idle when the later SDK idle event arrives", () => {
    const events: AgentEvent[] = [];
    const session = createSession("running");
    session.pendingUserTurnCount = 1;
    session.acceptedUserMessages.push(
      claudeAcceptedUserMessageFixture({ messageId: "user-message-1" }),
    );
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
        is_error: false,
        stop_reason: "tool_use",
        usage: { input_tokens: 5, output_tokens: 7 },
      }),
    });

    expect(session.activity).toBe("idle");
    expect(session.pendingUserTurnCount).toBe(0);
    expect(events.map((event) => event.type)).toEqual([
      "assistant_message",
      "session_turn_finished",
      "session_idle",
    ]);

    handleClaudeSdkMessage({
      ...commonInput,
      timestamp: "2026-06-25T20:00:01.000Z",
      message: claudeSdkMessageFixture({
        type: "system",
        subtype: "session_state_changed",
        state: "idle",
        uuid: "6bc3d005-6962-4a3b-83db-e94f21cb371d",
        session_id: "session-1",
      }),
    });

    expect(session.activity).toBe("idle");
    expect(session.pendingUserTurnCount).toBe(0);
    expect(events.map((event) => event.type)).toEqual([
      "assistant_message",
      "session_turn_finished",
      "session_idle",
    ]);
  });

  test("redacts profile secrets from failed Claude results and assistant errors", () => {
    const events: AgentEvent[] = [];
    const secret = "sk-ant-work-secret-token-999";
    const session = createSession("running");
    session.redact = (text) => text.replaceAll(secret, "[REDACTED]");
    session.pendingUserTurnCount = 1;
    session.acceptedUserMessages.push(
      claudeAcceptedUserMessageFixture({ messageId: "user-message-1" }),
    );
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
        uuid: "e41f8f0c-4db8-4b7f-a8c7-81e3f5b1a201",
        session_id: "session-1",
        parent_tool_use_id: null,
        error: "authentication_failed",
        message: {
          id: "msg-auth-1",
          role: "assistant",
          model: "claude-sonnet-4-6",
          content: [{ type: "text", text: `Invalid bearer token ${secret}` }],
        },
      }),
    });

    handleClaudeSdkMessage({
      ...commonInput,
      message: claudeSdkMessageFixture({
        type: "result",
        user_message_uuid: "user-message-1",
        subtype: "error_during_execution",
        uuid: "e41f8f0c-4db8-4b7f-a8c7-81e3f5b1a202",
        session_id: "session-1",
        is_error: true,
        errors: [`Upstream router rejected key ${secret}`],
        usage: { input_tokens: 0, output_tokens: 0 },
      }),
    });

    const turnErrors = events.filter((event) => event.type === "turn_error");
    expect(turnErrors).toHaveLength(2);
    for (const errorEvent of turnErrors) {
      expect(errorEvent.message).not.toContain(secret);
      expect(errorEvent.message).toContain("[REDACTED]");
    }
    expect(session.lastError?.message).not.toContain(secret);
  });

  test("preserves the formatted Claude profile sign-in instruction across the trailing error result", () => {
    const events: AgentEvent[] = [];
    const session = createSession("running");
    session.profileLabel = "Claude (Work)";
    session.loginFolder = "/tmp/claude-work";
    session.pendingUserTurnCount = 1;
    session.acceptedUserMessages.push(
      claudeAcceptedUserMessageFixture({ messageId: "user-message-1" }),
    );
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
        uuid: "e41f8f0c-4db8-4b7f-a8c7-81e3f5b1a211",
        session_id: "session-1",
        parent_tool_use_id: null,
        error: "authentication_failed",
        message: {
          id: "msg-auth-2",
          role: "assistant",
          model: "claude-sonnet-4-6",
          content: [{ type: "text", text: "Not logged in · Please run /login" }],
        },
      }),
    });

    handleClaudeSdkMessage({
      ...commonInput,
      message: claudeSdkMessageFixture({
        type: "result",
        user_message_uuid: "user-message-1",
        subtype: "success",
        uuid: "e41f8f0c-4db8-4b7f-a8c7-81e3f5b1a212",
        session_id: "session-1",
        is_error: true,
        result: "Not logged in · Please run /login",
        usage: { input_tokens: 0, output_tokens: 0 },
      }),
    });

    const turnErrors = events.filter((event) => event.type === "turn_error");
    expect(turnErrors).toHaveLength(2);
    expect(turnErrors[1]?.messageId).toBe("msg-auth-2");
    expect(turnErrors[1]?.message).toContain(
      'CLAUDE_CONFIG_DIR="/tmp/claude-work" claude auth login',
    );
  });

  test("redacts profile secrets from Claude history session_error notices while keeping normal assistant text", () => {
    const secret = "sk-ant-history-secret-777";
    const redact = (text: string) => text.replaceAll(secret, "[REDACTED]");
    const assistantNormal: ClaudeHistoryMessage = {
      type: "assistant",
      uuid: "assistant-normal-1",
      session_id: "session-1",
      parent_tool_use_id: null,
      parent_agent_id: null,
      message: {
        id: "msg-normal-1",
        role: "assistant",
        model: "claude-sonnet-4-6",
        content: [{ type: "text", text: `Normal reply mentioning ${secret}` }],
      },
    };
    const assistantError: ClaudeHistoryMessage & { error: string } = {
      type: "assistant",
      uuid: "assistant-error-1",
      session_id: "session-1",
      parent_tool_use_id: null,
      parent_agent_id: null,
      error: "authentication_failed",
      message: {
        id: "msg-error-1",
        role: "assistant",
        model: "claude-sonnet-4-6",
        content: [{ type: "text", text: `Invalid token ${secret}` }],
      },
    };
    const resultError: ClaudeHistoryMessage = {
      type: "result",
      uuid: "result-error-1",
      session_id: "session-1",
      subtype: "error_during_execution",
      is_error: true,
      errors: [`Upstream error with ${secret}`],
    };
    const history = toClaudeHistoryMessages(
      [assistantNormal, assistantError, resultError],
      () => "2026-06-25T20:00:00.000Z",
      [],
      { redact },
    );

    const normalReply = history.find((entry) => entry.role === "assistant");
    expect(normalReply?.text).toContain(secret);
    const errorNotices = history.filter(
      (entry) => entry.role === "system" && entry.notice?.reason === "session_error",
    );
    expect(errorNotices).toHaveLength(1);
    expect(errorNotices[0]?.text).not.toContain(secret);
    expect(errorNotices[0]?.text).toContain("[REDACTED]");
  });
});
