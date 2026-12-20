import { describe, expect, test } from "bun:test";
import type { AgentEvent } from "@openducktor/core";
import type { ClaudeEventSession } from "./claude-agent-sdk-event-session";
import { handleClaudeSdkMessage } from "./claude-agent-sdk-events";
import { createEventTestSession as createSession } from "./claude-agent-sdk-events.test-support";
import { claudeSdkMessageFixture } from "./claude-agent-sdk-test-messages";

describe("handleClaudeSdkMessage denied tool events", () => {
  test("keeps the original tool identity and detailed reason across denial messages", () => {
    const events: AgentEvent[] = [];
    const session = createSession();
    session.disabledTools = new Set(["Agent"]);
    const modelSelection = (model: string) => ({
      providerId: "claude",
      modelId: model,
      runtimeKind: "claude" as const,
    });
    const emit = (event: AgentEvent) => events.push(event);
    const detailedReason =
      "Permission for this action was denied by the Claude Code auto mode classifier. Reason: [User Deny Rules] The delegated sub-agent is instructed to use Bash, which the user has explicitly denied.";

    handleClaudeSdkMessage({
      emit,
      modelSelection,
      session,
      timestamp: "2026-07-20T20:48:15.000Z",
      message: claudeSdkMessageFixture({
        type: "assistant",
        uuid: "157faa7e-ec81-4b09-8ca5-51cfb3d63955",
        session_id: "session-1",
        parent_tool_use_id: null,
        message: {
          role: "assistant",
          content: [
            {
              type: "tool_use",
              id: "agent-call",
              name: "Agent",
              input: {
                description: "Complete timed TODO sequence",
                prompt: "Use Bash sleep between TaskUpdate calls.",
                subagent_type: "general-purpose",
                run_in_background: false,
              },
            },
          ],
          stop_reason: "tool_use",
        },
      }),
    });
    handleClaudeSdkMessage({
      emit,
      modelSelection,
      session,
      timestamp: "2026-07-20T20:48:15.010Z",
      message: claudeSdkMessageFixture({
        type: "system",
        subtype: "permission_denied",
        uuid: "be536a91-a420-4f7d-8758-c66aae8a5d95",
        session_id: "session-1",
        tool_use_id: "agent-call",
        tool_name: "Task",
        message: detailedReason,
        decision_reason_type: "classifier",
        decision_reason: "[User Deny Rules] Bash is denied.",
      }),
    });
    handleClaudeSdkMessage({
      emit,
      modelSelection,
      session,
      timestamp: "2026-07-20T20:48:15.020Z",
      message: claudeSdkMessageFixture({
        type: "user",
        uuid: "052e4215-3d49-42b0-8022-aa8454eb34bf",
        session_id: "session-1",
        parent_tool_use_id: null,
        message: {
          role: "user",
          content: [
            {
              type: "tool_result",
              tool_use_id: "agent-call",
              is_error: true,
              content: detailedReason,
            },
          ],
        },
      }),
    });
    handleClaudeSdkMessage({
      emit,
      modelSelection,
      session,
      timestamp: "2026-07-20T20:48:15.029Z",
      message: claudeSdkMessageFixture({
        type: "result",
        subtype: "success",
        session_id: "session-1",
        duration_ms: 29,
        duration_api_ms: 20,
        is_error: false,
        num_turns: 1,
        permission_denials: [
          {
            tool_name: "Task",
            tool_use_id: "agent-call",
            tool_input: { description: "Complete timed TODO sequence" },
          },
        ],
      }),
    });

    const toolParts = events.flatMap((event) =>
      event.type === "assistant_part" &&
      event.part.kind === "tool" &&
      event.part.callId === "agent-call"
        ? [event.part]
        : [],
    );
    expect(toolParts.at(-1)).toEqual(
      expect.objectContaining({
        callId: "agent-call",
        error: `Tool Agent is disabled by this session's tool settings.\n${detailedReason}`,
        tool: "Agent",
      }),
    );
    expect(session.toolNamesByCallId.get("agent-call")).toBe("Agent");
  });

  test("emits permission_denied events as errored tool parts with input and duration", () => {
    const events: AgentEvent[] = [];
    const session = createSession();
    session.disabledTools = new Set(["Bash"]);
    session.toolInputsByCallId.set("tool-1", { command: "rm -rf dist" });
    session.toolStartedAtMsByCallId.set("tool-1", Date.parse("2026-06-25T20:00:00.000Z"));

    handleClaudeSdkMessage({
      session,
      timestamp: "2026-06-25T20:00:03.000Z",
      modelSelection: (model) => ({
        providerId: "claude",
        modelId: model,
        runtimeKind: "claude",
      }),
      emit: (event) => events.push(event),
      message: claudeSdkMessageFixture({
        type: "system",
        subtype: "permission_denied",
        uuid: "ed94e41d-b99d-4cf0-85de-a9b94b807576",
        session_id: "session-1",
        tool_use_id: "tool-1",
        tool_name: "Bash",
        message: "Denied by policy",
      }),
    });

    expect(events).toEqual([
      expect.objectContaining({
        type: "assistant_part",
        part: expect.objectContaining({
          callId: "tool-1",
          error: "Tool Bash is disabled by this session's tool settings.\nDenied by policy",
          input: { command: "rm -rf dist" },
          messageId: "permission-denied:tool-1",
          metadata: { source: "permission_denied" },
          preview: "rm -rf dist",
          status: "error",
          startedAtMs: Date.parse("2026-06-25T20:00:00.000Z"),
          endedAtMs: Date.parse("2026-06-25T20:00:03.000Z"),
          tool: "Bash",
          toolType: "bash",
        }),
      }),
    ]);
  });

  test.each(["task", "agent"] as const)(
    "routes subagent permission denials through the %s ID map",
    (idMap) => {
      const events: AgentEvent[] = [];
      const session: ClaudeEventSession = createSession();
      session.disabledTools = new Set(["Bash"]);
      if (idMap === "task") {
        session.subagentTaskIdsByToolUseId.set("agent-call", "agent-1");
      } else {
        session.subagentAgentIdsByToolUseId = new Map([["agent-call", "agent-1"]]);
      }
      const handleMessage = (
        message: Parameters<typeof handleClaudeSdkMessage>[0]["message"],
        timestamp: string,
      ) => {
        handleClaudeSdkMessage({
          session,
          timestamp,
          modelSelection: (model) => ({
            providerId: "claude",
            modelId: model,
            runtimeKind: "claude",
          }),
          emit: (event) => events.push(event),
          message,
        });
      };

      handleMessage(
        claudeSdkMessageFixture({
          type: "assistant",
          uuid: "6d20b6bd-01fa-491e-8ad1-57da1660d4e2",
          session_id: "session-1",
          parent_tool_use_id: "agent-call",
          message: {
            role: "assistant",
            content: [
              {
                type: "tool_use",
                id: "bash-call",
                name: "Bash",
                input: { command: "rm -rf dist" },
              },
            ],
            stop_reason: "tool_use",
          },
        }),
        "2026-06-25T20:00:00.000Z",
      );
      handleMessage(
        claudeSdkMessageFixture({
          type: "system",
          subtype: "permission_denied",
          uuid: "21b0a2cf-46e0-49d8-8121-77070d2718a5",
          session_id: "session-1",
          tool_use_id: "bash-call",
          tool_name: "Bash",
          message: "Denied by policy",
          agent_id: "agent-1",
        }),
        "2026-06-25T20:00:03.000Z",
      );

      const toolEvents = events.filter(
        (event) =>
          event.type === "assistant_part" &&
          event.part.kind === "tool" &&
          event.part.callId === "bash-call",
      );
      expect(toolEvents).toHaveLength(2);
      expect(toolEvents[0]?.externalSessionId).not.toBe("session-1");
      expect(toolEvents[1]).toEqual(
        expect.objectContaining({
          externalSessionId: toolEvents[0]?.externalSessionId,
          part: expect.objectContaining({
            callId: "bash-call",
            error: "Tool Bash is disabled by this session's tool settings.\nDenied by policy",
            input: { command: "rm -rf dist" },
            status: "error",
          }),
        }),
      );
    },
  );

  test("does not turn result permission summaries into duplicate tool parts", () => {
    const events: AgentEvent[] = [];
    const session = createSession();

    handleClaudeSdkMessage({
      session,
      timestamp: "2026-06-25T20:00:03.000Z",
      modelSelection: (model) => ({
        providerId: "claude",
        modelId: model,
        runtimeKind: "claude",
      }),
      emit: (event) => events.push(event),
      message: claudeSdkMessageFixture({
        type: "result",
        subtype: "success",
        session_id: "session-1",
        duration_ms: 3000,
        duration_api_ms: 2000,
        is_error: false,
        num_turns: 1,
        permission_denials: [
          {
            tool_name: "Bash",
            tool_use_id: "tool-1",
            tool_input: { command: "touch /tmp/outside" },
          },
        ],
      }),
    });

    expect(events.some((event) => event.type === "assistant_part")).toBe(false);
    expect(events).toEqual([
      expect.objectContaining({ type: "assistant_message", message: "" }),
      expect.objectContaining({ type: "session_turn_finished", turnOutcome: "completed" }),
      expect.objectContaining({ type: "session_idle" }),
    ]);
    expect(session.activity).toBe("idle");
  });

  const modelSelection = (model: string) => ({
    providerId: "claude",
    modelId: model,
    runtimeKind: "claude" as const,
  });

  const denyBash = (
    session: ClaudeEventSession,
    fields: {
      decision_reason_type?: string;
      decision_reason_code?: string;
      decision_reason?: string;
      agent_id?: string;
    },
  ): AgentEvent[] => {
    const events: AgentEvent[] = [];
    handleClaudeSdkMessage({
      session,
      timestamp: "2026-06-25T20:00:03.000Z",
      modelSelection,
      emit: (event) => events.push(event),
      message: claudeSdkMessageFixture({
        type: "system",
        subtype: "permission_denied",
        uuid: "0c7b3a55-24a3-4cbd-9a43-4c2b6d1c9d10",
        session_id: "session-1",
        tool_use_id: "tool-1",
        tool_name: "Bash",
        message: "Permission for this action was denied by the auto mode classifier.",
        ...fields,
      }),
    });
    return events;
  };

  test("marks a classifier denial as auto mode and offers Allow for the main session", () => {
    const session = createSession();
    session.toolDenialsByCallId = new Map();
    session.toolInputsByCallId.set("tool-1", { command: "git push --force" });

    const events = denyBash(session, {
      decision_reason_type: "classifier",
      decision_reason: "[Force Push] The push rewrites shared history.",
    });

    const denial = {
      source: "auto_mode" as const,
      reason: "[Force Push] The push rewrites shared history.",
    };
    // The live session state adds the recorded denial to each emission of the call.
    expect(events).toEqual([
      expect.objectContaining({
        part: expect.objectContaining({ callId: "tool-1", status: "error" }),
      }),
    ]);
    expect(session.toolDenialsByCallId.get("tool-1")).toEqual({
      denial,
      allow: { consent: expect.stringContaining('as one whole string: "git push --force".') },
    });
  });

  test("offers no Allow when auto mode could not review a changed call input", () => {
    const session = createSession();
    session.toolDenialsByCallId = new Map();
    session.toolInputsByCallId.set("tool-1", { command: "ls" });

    denyBash(session, {
      decision_reason_type: "classifier",
      decision_reason_code: "auto_mode_reissue_asked",
      decision_reason: "Classifier unavailable",
    });

    expect(session.toolDenialsByCallId.get("tool-1")).toEqual({
      denial: { source: "auto_mode", reason: "Classifier unavailable" },
    });
  });

  test("uses the denial message when the classifier gives no reason", () => {
    const session = createSession();
    session.toolDenialsByCallId = new Map();

    denyBash(session, { decision_reason_type: "classifier" });

    expect(session.toolDenialsByCallId.get("tool-1")?.denial).toEqual({
      source: "auto_mode",
      reason: "Permission for this action was denied by the auto mode classifier.",
    });
  });

  test.each(["rule", "mode", "asyncAgent"])(
    "marks a %s denial as permission settings without Allow",
    (decisionReasonType) => {
      const session = createSession();
      session.toolDenialsByCallId = new Map();

      const events = denyBash(session, {
        decision_reason_type: decisionReasonType,
        decision_reason: "Bash(git push:*) is denied.",
      });

      const denial = {
        source: "permission_settings" as const,
        reason: "Bash(git push:*) is denied.",
      };
      expect(events).toEqual([
        expect.objectContaining({ part: expect.objectContaining({ status: "error" }) }),
      ]);
      expect(session.toolDenialsByCallId.get("tool-1")).toEqual({ denial });
    },
  );

  test("keeps a denial of another kind as a plain failed tool", () => {
    const session = createSession();
    session.toolDenialsByCallId = new Map();

    const events = denyBash(session, { decision_reason_type: "hook" });

    expect(events).toEqual([
      expect.objectContaining({ part: expect.not.objectContaining({ denial: expect.anything() }) }),
    ]);
    expect(session.toolDenialsByCallId.size).toBe(0);
  });

  test("offers no Allow for a subagent classifier denial", () => {
    const session = createSession();
    session.toolDenialsByCallId = new Map();
    session.subagentTaskIdsByToolUseId.set("agent-call", "agent-1");
    handleClaudeSdkMessage({
      session,
      timestamp: "2026-06-25T20:00:00.000Z",
      modelSelection,
      emit: () => {},
      message: claudeSdkMessageFixture({
        type: "assistant",
        uuid: "6d20b6bd-01fa-491e-8ad1-57da1660d4e3",
        session_id: "session-1",
        parent_tool_use_id: "agent-call",
        message: {
          role: "assistant",
          content: [{ type: "tool_use", id: "tool-1", name: "Bash", input: { command: "ls" } }],
          stop_reason: "tool_use",
        },
      }),
    });

    denyBash(session, { decision_reason_type: "classifier", agent_id: "agent-1" });

    expect(session.toolDenialsByCallId.get("tool-1")).toEqual({
      denial: {
        source: "auto_mode",
        reason: "Permission for this action was denied by the auto mode classifier.",
      },
    });
  });
});
