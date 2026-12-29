import { describe, expect, test } from "bun:test";
import {
  createEventTestHarness,
  createEventTestSession as createSession,
} from "./claude-agent-sdk-events.test-support";

describe("handleClaudeSdkMessage subagent visibility", () => {
  test("hides Claude subagent tasks flagged with skip_transcript", () => {
    const { events, send } = createEventTestHarness(createSession());

    send("2026-06-25T20:00:00.000Z", {
      type: "system",
      subtype: "task_started",
      task_id: "hidden-task",
      description: "Housekeeping",
      skip_transcript: true,
      uuid: "18fac20d-8611-4244-899e-ca5ab57ff530",
      session_id: "session-1",
    });
    send("2026-06-25T20:00:01.000Z", {
      type: "system",
      subtype: "task_updated",
      task_id: "hidden-task",
      patch: { status: "completed" },
      uuid: "6a75fb59-5b56-4ed2-8a8a-29f63a2c15f0",
      session_id: "session-1",
    });

    expect(events).toEqual([]);
  });

  test("projects non-Agent task events onto the ordinary tool part", () => {
    const { events, send, session } = createEventTestHarness(createSession());
    session.toolNamesByCallId.set("toolu_bash_1", "Bash");
    session.toolMessageIdsByCallId.set("toolu_bash_1", "assistant-1");

    send("2026-06-25T20:00:00.000Z", {
      type: "system",
      subtype: "task_started",
      task_id: "shell-task-1",
      tool_use_id: "toolu_bash_1",
      description: "Harmless live lifecycle verification command",
      task_type: "shell",
      uuid: "0dc37ebc-f8ea-4608-8a38-60f1f3d9b48f",
      session_id: "session-1",
    });

    send("2026-06-25T20:00:01.000Z", {
      type: "system",
      subtype: "task_updated",
      task_id: "shell-task-1",
      patch: { status: "completed" },
      uuid: "0fa19d98-fa08-499b-86d9-0c3be6065600",
      session_id: "session-1",
    });

    send("2026-06-25T20:00:02.000Z", {
      type: "system",
      subtype: "task_notification",
      task_id: "shell-task-1",
      status: "completed",
      summary: "Harmless live lifecycle verification command",
      uuid: "06e48b8b-6168-4dda-8f17-97878b179c6f",
      session_id: "session-1",
    });

    expect(events.filter((event) => event.type === "assistant_part")).toEqual([
      expect.objectContaining({
        part: expect.objectContaining({
          kind: "tool",
          callId: "toolu_bash_1",
          partId: "toolu_bash_1",
          status: "running",
        }),
      }),
      expect.objectContaining({
        part: expect.objectContaining({ kind: "tool", status: "completed" }),
      }),
      expect.objectContaining({
        part: expect.objectContaining({ kind: "tool", status: "completed" }),
      }),
    ]);
    expect(
      events.some((event) => event.type === "assistant_part" && event.part.kind === "subagent"),
    ).toBe(false);
  });
});
