import { describe, expect, test } from "bun:test";
import {
  agentRuntimeEventSchema,
  agentSessionTranscriptEventSchema,
  isAgentSessionTranscriptEventType,
} from "./agent-session-event-schemas";
import { acceptedAgentInputSchema } from "./agent-session-control-schemas";
import type { AgentSessionLiveRef } from "./agent-session-schemas";

const RUNNER_ID = "00000000-0000-4000-8000-000000000001";

const ref = {
  runnerId: RUNNER_ID,
  workspaceId: "repo",
  runtimeKind: "codex",
  workingDirectory: "/repo/worktree",
  externalSessionId: "thread-1",
} as const satisfies AgentSessionLiveRef;

describe("agent session transcript event contract", () => {
  const timestamp = "2026-07-16T10:00:00.000Z";
  const base = { externalSessionId: ref.externalSessionId, timestamp, sessionRef: ref };

  test("transports foreground completion while aggregate activity remains busy", () => {
    const completion = {
      ...base,
      type: "session_turn_finished",
      completionId: "result-1",
      messageIds: ["accepted-message-1"],
      turnOutcome: "completed",
    } as const;
    expect(agentSessionTranscriptEventSchema.parse(completion)).toEqual(completion);
    expect(
      agentRuntimeEventSchema.parse({
        ...base,
        type: "session_status",
        status: { type: "busy", message: null },
        foregroundTurnActive: false,
      }),
    ).toMatchObject({ foregroundTurnActive: false, status: { type: "busy" } });
    expect(agentRuntimeEventSchema.safeParse({ ...completion, completionId: "" }).success).toBe(
      false,
    );
  });

  test("keeps a pending user message out of submissions and accepted receipts", () => {
    const pending = {
      ...base,
      type: "user_message",
      messageId: "m1",
      message: "hello",
      parts: [{ kind: "text", text: "hello" }],
      state: "pending",
    } as const;

    expect(agentSessionTranscriptEventSchema.parse(pending)).toEqual(pending);
    expect(
      agentSessionTranscriptEventSchema.safeParse({ ...pending, submissionId: "s1" }).success,
    ).toBe(false);
    expect(acceptedAgentInputSchema.safeParse(pending).success).toBe(false);
    expect(acceptedAgentInputSchema.safeParse({ ...pending, state: "read" }).success).toBe(true);
  });

  test("validates every existing normalized event variant", () => {
    const events = [
      { ...base, type: "session_started", message: "Started" },
      { ...base, type: "image_generation_turn_started", turnId: "turn" },
      { ...base, type: "image_generation_settled", turnId: "turn", reason: "interrupted" },
      { ...base, type: "image_generation_settled", reason: "runtime_failure" },
      { ...base, type: "assistant_delta", channel: "text", delta: "hello" },
      { ...base, type: "assistant_message", messageId: "m1", message: "hello" },
      { ...base, type: "session_context_updated", totalTokens: 12 },
      {
        ...base,
        type: "user_message",
        messageId: "m2",
        message: "hello",
        parts: [{ kind: "text", text: "hello" }],
        state: "read",
        resolvedQuestionRequestIds: [],
      },
      {
        ...base,
        type: "assistant_part",
        part: {
          kind: "text",
          messageId: "m1",
          partId: "p1",
          text: "hello",
          completed: true,
        },
      },
      {
        ...base,
        type: "session_todos_updated",
        todos: [{ id: "todo-1", content: "Test", status: "pending", priority: "high" }],
      },
      { ...base, type: "session_compaction_started", message: "Compacting" },
      {
        ...base,
        type: "session_compacted",
        message: "Compacted",
        summary: "## Summary",
      },
      {
        ...base,
        type: "approval_required",
        requestId: "native-1",
        requestInstanceId: "legacy-instance-1",
        requestType: "command_execution",
        title: "Run command",
      },
      { ...base, type: "approval_resolved", requestId: "native-1" },
      {
        ...base,
        type: "question_required",
        requestId: "native-2",
        questions: [{ header: "Choice", question: "Pick", options: [] }],
      },
      { ...base, type: "question_resolved", requestId: "native-2" },
      { ...base, type: "session_status", status: { type: "busy", message: null } },
      {
        ...base,
        type: "mcp_reconnect_started",
        serverName: "openducktor",
        workingDirectory: "/repo/worktree",
        status: "connecting",
      },
      { ...base, type: "turn_error", messageId: "result-1", message: "Turn failed" },
      { ...base, type: "session_error", message: "Failed" },
      { ...base, type: "session_idle" },
      { ...base, type: "session_finished", message: "Finished" },
    ] as const;

    for (const event of events) {
      expect(agentRuntimeEventSchema.parse(event)).toEqual(event);
    }
  });

  test("accepts computer use tool parts with a normalized action", () => {
    const event = {
      ...base,
      type: "assistant_part",
      part: {
        kind: "tool",
        messageId: "m1",
        partId: "p1",
        callId: "c1",
        tool: "cua_repl.js",
        toolType: "computer_use",
        status: "completed",
        input: { code: "await tab.click()", title: "Click" },
        computerUse: {
          action: "Click the button",
          code: "await tab.click()",
          images: [{ mimeType: "image/png", dataBase64: "AAAA" }],
        },
      },
    } as const;

    expect(agentRuntimeEventSchema.parse(event)).toEqual(event);
    expect(
      agentRuntimeEventSchema.safeParse({
        ...event,
        part: {
          ...event.part,
          computerUse: {
            ...event.part.computerUse,
            images: [{ mimeType: "", dataBase64: "AAAA" }],
          },
        },
      }).success,
    ).toBe(false);
    expect(
      agentRuntimeEventSchema.safeParse({
        ...event,
        part: { ...event.part, computerUse: { code: "1 + 1" } },
      }).success,
    ).toBe(false);
    expect(
      agentRuntimeEventSchema.safeParse({
        ...event,
        part: { ...event.part, computerUse: { ...event.part.computerUse, action: "   " } },
      }).success,
    ).toBe(false);
    expect(
      agentRuntimeEventSchema.safeParse({
        ...event,
        part: { ...event.part, computerUse: { ...event.part.computerUse, staleField: 1 } },
      }).success,
    ).toBe(false);
    expect(
      agentRuntimeEventSchema.safeParse({
        ...event,
        part: {
          ...event.part,
          computerUse: {
            ...event.part.computerUse,
            images: [{ mimeType: "image/png", dataBase64: "AAAA", staleField: 1 }],
          },
        },
      }).success,
    ).toBe(false);
  });

  test("rejects empty question request ids", () => {
    expect(
      agentRuntimeEventSchema.safeParse({
        ...base,
        type: "question_required",
        requestId: "   ",
        questions: [{ header: "Choice", question: "Pick", options: [] }],
      }).success,
    ).toBe(false);
    expect(
      agentRuntimeEventSchema.safeParse({
        ...base,
        type: "assistant_message",
        messageId: "message-1",
        message: "Pick",
        questionRequest: {
          requestId: "",
          questions: [{ header: "Choice", question: "Pick", options: [] }],
        },
      }).success,
    ).toBe(false);
  });

  test("keeps retained projection state changes out of transcript envelopes", () => {
    const liveProjectionEvents = [
      { ...base, type: "session_context_updated", totalTokens: 12 },
      {
        ...base,
        type: "approval_required",
        requestId: "native-1",
        requestType: "command_execution",
        title: "Run command",
      },
      { ...base, type: "approval_resolved", requestId: "native-1" },
      {
        ...base,
        type: "question_required",
        requestId: "native-2",
        questions: [{ header: "Choice", question: "Pick", options: [] }],
      },
      { ...base, type: "question_resolved", requestId: "native-2" },
    ] as const;

    for (const event of liveProjectionEvents) {
      expect(agentRuntimeEventSchema.safeParse(event).success).toBe(true);
      expect(agentSessionTranscriptEventSchema.safeParse(event).success).toBe(false);
    }
  });

  test("classifies ordered transcript event types from the contract-owned list", () => {
    expect(isAgentSessionTranscriptEventType("assistant_message")).toBe(true);
    expect(isAgentSessionTranscriptEventType("session_finished")).toBe(true);
    expect(isAgentSessionTranscriptEventType("approval_required")).toBe(false);
    expect(isAgentSessionTranscriptEventType("session_context_updated")).toBe(false);
  });

  test("keeps lifecycle details on the ordered session stream", () => {
    const lifecycleEvents = [
      { ...base, type: "session_started", message: "Started" },
      { ...base, type: "image_generation_turn_started", turnId: "turn" },
      { ...base, type: "image_generation_settled", turnId: "turn", reason: "interrupted" },
      { ...base, type: "image_generation_settled", reason: "runtime_failure" },
      {
        ...base,
        type: "session_status",
        status: { type: "retry", attempt: 2, message: "Busy", nextEpochMs: 123 },
      },
      { ...base, type: "turn_error", messageId: "result-1", message: "Turn failed" },
      {
        ...base,
        type: "turn_error",
        messageId: "limit-1",
        message: "Usage limit",
        usageLimit: { resetsAtEpochMs: 1791430800000 },
      },
      { ...base, type: "turn_error", messageId: "limit-2", message: "Usage limit", usageLimit: {} },
      { ...base, type: "session_error", message: "Failed" },
      { ...base, type: "session_idle" },
      { ...base, type: "session_finished", message: "Finished" },
    ] as const;

    for (const event of lifecycleEvents) {
      expect(agentSessionTranscriptEventSchema.parse(event)).toEqual(event);
    }
  });

  test("rejects invalid usage-limit reset times", () => {
    for (const resetsAtEpochMs of [-1, Number.POSITIVE_INFINITY, Number.NaN, "1791430800000"]) {
      expect(
        agentSessionTranscriptEventSchema.safeParse({
          ...base,
          type: "turn_error",
          message: "Usage limit",
          usageLimit: { resetsAtEpochMs },
        }).success,
      ).toBe(false);
    }
  });

  test("rejects unnormalized transcript events and unknown native payload fields", () => {
    expect(
      agentSessionTranscriptEventSchema.safeParse({
        type: "assistant_delta",
        externalSessionId: ref.externalSessionId,
        timestamp: base.timestamp,
        channel: "text",
        delta: "missing ref",
      }).success,
    ).toBe(false);
    expect(
      agentSessionTranscriptEventSchema.safeParse({
        ...base,
        type: "thread/tokenUsage/updated",
        params: { threadId: "thread-1" },
      }).success,
    ).toBe(false);
    expect(
      agentSessionTranscriptEventSchema.safeParse({
        ...base,
        type: "session_idle",
        runtimeId: "runtime-private",
      }).success,
    ).toBe(false);
  });
});
