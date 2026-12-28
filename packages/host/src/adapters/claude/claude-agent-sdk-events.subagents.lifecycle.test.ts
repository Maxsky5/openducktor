import { describe, expect, test } from "bun:test";
import type { ClaudeEventSession } from "./claude-agent-sdk-event-session";
import {
  createEventTestHarness,
  createEventTestSession as createSession,
} from "./claude-agent-sdk-events.test-support";
import {
  claudeSdkMessageFixture,
  claudeSdkMessageUuidFixture,
} from "./claude-agent-sdk-test-messages";

describe("handleClaudeSdkMessage subagent task lifecycle", () => {
  test.each([
    ["Agent", undefined],
    ["SendMessage", "local_agent"],
    ["SendMessage", "remote_agent"],
  ] as const)("maps Claude agent task starts from %s with task type %s", (toolName, taskType) => {
    const { events, send, session } = createEventTestHarness(createSession());
    session.toolNamesByCallId.set("toolu_agent_1", toolName);
    session.toolMessageIdsByCallId.set("toolu_agent_1", "assistant-1");
    const startMessage: Parameters<typeof claudeSdkMessageFixture>[0] = {
      type: "system",
      subtype: "task_started",
      task_id: "agent-task-1",
      tool_use_id: "toolu_agent_1",
      description: "Locate package.json",
      prompt: "Find the root package.json",
      uuid: "8c6e09b4-c141-40b5-8cc2-56a175dee427",
      session_id: "session-1",
    };
    if (taskType) startMessage.task_type = taskType;

    send("2026-06-25T20:00:00.000Z", startMessage);
    send("2026-06-25T20:00:01.000Z", {
      type: "system",
      subtype: "task_notification",
      task_id: "agent-task-1",
      status: "completed",
      summary: "Located package.json",
      uuid: "8c6e09b4-c141-40b5-8cc2-56a175dee428",
      session_id: "session-1",
    });

    expect(events).toEqual([
      expect.objectContaining({
        type: "assistant_part",
        part: expect.objectContaining({
          kind: "subagent",
          messageId: "assistant-1",
          correlationKey: "toolu_agent_1",
          status: "running",
          externalSessionId: "session-1::claude-subagent::agent-task-1",
          description: "Locate package.json",
          prompt: "Find the root package.json",
        }),
      }),
      expect.objectContaining({
        type: "assistant_part",
        part: expect.objectContaining({
          kind: "subagent",
          correlationKey: "toolu_agent_1",
          status: "completed",
          externalSessionId: "session-1::claude-subagent::agent-task-1",
        }),
      }),
    ]);
  });

  test("maps Claude subagent task metadata across start, progress, and notification events", () => {
    const { events, send, session } = createEventTestHarness({
      ...createSession(),
      subagentEventSessionsByToolUseId: new Map<string, ClaudeEventSession>(),
    });
    session.toolMessageIdsByCallId.set("task-tool-1", "assistant-1");

    send("2026-06-25T20:00:00.000Z", {
      type: "system",
      subtype: "task_started",
      task_id: "task-1",
      tool_use_id: "task-tool-1",
      description: "Inspect auth",
      prompt: "Check the login flow",
      subagent_type: "builder",
      uuid: "19c28805-2f44-4a39-8182-f112b04129db",
      session_id: "session-1",
    });
    expect(session.activeBackgroundSubagentTaskIds).toEqual(new Set(["task-1"]));
    session.subagentEventSessionsByToolUseId.set("task-tool-1", createSession());

    send("2026-06-25T20:00:01.000Z", {
      type: "system",
      subtype: "task_progress",
      task_id: "task-1",
      description: "Still inspecting",
      summary: "Found auth config",
      subagent_type: "builder",
      uuid: "928e57f6-4775-465a-8dac-09a08c543669",
      session_id: "session-1",
    });

    send("2026-06-25T20:00:02.000Z", {
      type: "system",
      subtype: "task_notification",
      task_id: "task-1",
      status: "completed",
      summary: "Auth inspected",
      output_file: "/tmp/auth-report.md",
      uuid: "7024bacb-5fae-4e48-8d57-2ffbf3ba28ef",
      session_id: "session-1",
    });

    expect(events).toEqual([
      expect.objectContaining({
        type: "assistant_part",
        part: expect.objectContaining({
          kind: "subagent",
          messageId: "assistant-1",
          correlationKey: "task-tool-1",
          status: "running",
          agent: "builder",
          externalSessionId: "session-1::claude-subagent::task-1",
          description: "Inspect auth",
          prompt: "Check the login flow",
          executionMode: "background",
          startedAtMs: Date.parse("2026-06-25T20:00:00.000Z"),
        }),
      }),
      expect.objectContaining({
        type: "assistant_part",
        part: expect.objectContaining({
          kind: "subagent",
          correlationKey: "task-tool-1",
          status: "running",
          agent: "builder",
          externalSessionId: "session-1::claude-subagent::task-1",
        }),
      }),
      expect.objectContaining({
        type: "assistant_part",
        part: expect.objectContaining({
          kind: "subagent",
          correlationKey: "task-tool-1",
          status: "completed",
          externalSessionId: "session-1::claude-subagent::task-1",
          endedAtMs: Date.parse("2026-06-25T20:00:02.000Z"),
          metadata: {
            outputFile: "/tmp/auth-report.md",
          },
        }),
      }),
    ]);
    expect(session.subagentEventSessionsByToolUseId.has("task-tool-1")).toBe(false);
    expect(session.activeBackgroundSubagentTaskIds).toEqual(new Set());
  });

  test("maps Claude task status updates explicitly", () => {
    const { events, send } = createEventTestHarness(createSession());

    for (const [task_id, status] of [
      ["done-task", "completed"],
      ["failed-task", "failed"],
      ["killed-task", "killed"],
      ["paused-task", "paused"],
    ] as const) {
      send("2026-06-25T20:00:00.000Z", {
        type: "system",
        subtype: "task_updated",
        task_id,
        patch: { status },
        uuid: claudeSdkMessageUuidFixture(`${task_id}-event`),
        session_id: "session-1",
      });
    }

    expect(
      events.map((event) =>
        event.type === "assistant_part" && event.part.kind === "subagent"
          ? [event.part.correlationKey, event.part.status]
          : null,
      ),
    ).toEqual([
      ["done-task", "completed"],
      ["failed-task", "error"],
      ["killed-task", "cancelled"],
      ["paused-task", "running"],
    ]);
  });

  test.each([
    {
      failure: "an update with a patch error",
      message: {
        subtype: "task_updated" as const,
        description: "Locate callback.mjs absolute path",
        patch: {
          status: "failed" as const,
          error: "callback.mjs was not found under the Claude config directory",
        },
      },
      error: "callback.mjs was not found under the Claude config directory",
    },
    {
      failure: "an update without an error, with no invented details",
      message: {
        subtype: "task_updated" as const,
        description: "Locate callback.mjs absolute path",
        patch: { status: "failed" as const },
      },
      error: undefined,
    },
    {
      failure: "a notification with a summary",
      message: {
        subtype: "task_notification" as const,
        status: "failed" as const,
        summary: "Locate callback.mjs absolute path failed",
      },
      error: "Locate callback.mjs absolute path failed",
      endedAtMs: Date.parse("2026-06-25T20:00:03.000Z"),
    },
    {
      failure: "a notification without a summary",
      message: {
        subtype: "task_notification" as const,
        status: "failed" as const,
        message: "Subagent process exited before producing a transcript",
      },
      error: "Subagent process exited before producing a transcript",
      endedAtMs: Date.parse("2026-06-25T20:00:03.000Z"),
    },
  ])("maps a failed Claude task from $failure", ({ message, error, endedAtMs }) => {
    const { events, send, session } = createEventTestHarness(createSession());
    session.subagentMessageIdsByTaskId.set("task-1", "assistant-1");

    send("2026-06-25T20:00:03.000Z", {
      type: "system",
      task_id: "task-1",
      uuid: "a13ecc94-dd28-4b88-8b49-69f0ca6516c4",
      session_id: "session-1",
      ...message,
    });

    expect(events).toEqual([
      expect.objectContaining({
        type: "assistant_part",
        part: expect.objectContaining({
          kind: "subagent",
          messageId: "assistant-1",
          correlationKey: "task-1",
          status: "error",
          externalSessionId: "session-1::claude-subagent::task-1",
          ...(endedAtMs !== undefined && { endedAtMs }),
        }),
      }),
    ]);
    if (error) expect(events[0]).toHaveProperty("part.error", error);
    else expect(events[0]).not.toHaveProperty("part.error");
  });
});
