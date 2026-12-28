import { describe, expect, mock, test } from "bun:test";
import { agentSessionIdentityKey } from "../../../lib/agent-session-identity";
import {
  buildSession,
  createSessionsRef,
  createSessionUpdater,
  findSession,
  getSession,
  getSessionMessages,
  observeSession,
} from "./session-events-test-harness";

describe("agent-orchestrator session assistant and subagent updates", () => {
  test("keeps streamed assistant text through status transitions", async () => {
    const recordedActivityTimestamps: Array<string | number> = [];
    let clearTurnDurationCalls = 0;
    const sessionsRef = createSessionsRef([buildSession()]);

    const { handleEvent } = await observeSession(sessionsRef, {
      recordTurnActivityTimestamp: (_externalSessionId, timestamp) => {
        recordedActivityTimestamps.push(timestamp);
      },
      resolveTurnDurationMs: () => 250,
      clearTurnDuration: () => {
        clearTurnDurationCalls += 1;
      },
    });
    handleEvent({
      type: "session_status",
      externalSessionId: "session-1",
      status: { type: "busy", message: null },
      timestamp: "2026-02-22T08:00:01.000Z",
    });
    handleEvent({
      type: "assistant_delta",
      externalSessionId: "session-1",
      channel: "text",
      messageId: "assistant-message-1",
      delta: "Partial answer",
      timestamp: "2026-02-22T08:00:02.000Z",
    });
    handleEvent({
      type: "session_status",
      externalSessionId: "session-1",
      status: {
        type: "retry",
        attempt: 1,
        message: '{"message":"Retrying"}',
        nextEpochMs: 1_771_747_203_000,
      },
      timestamp: "2026-02-22T08:00:03.000Z",
    });
    handleEvent({
      type: "session_status",
      externalSessionId: "session-1",
      status: { type: "idle" },
      timestamp: "2026-02-22T08:00:04.000Z",
    });

    expect(findSession(sessionsRef, "session-1")?.status).toBe("idle");
    expect(
      getSessionMessages(sessionsRef).some(
        (message) => message.role === "assistant" && message.content.includes("Partial answer"),
      ),
    ).toBe(true);
    expect(
      getSessionMessages(sessionsRef).some(
        (message) => message.role === "system" && message.content.includes("Retrying"),
      ),
    ).toBe(true);
    expect(recordedActivityTimestamps).toEqual([
      "2026-02-22T08:00:01.000Z",
      "2026-02-22T08:00:02.000Z",
    ]);
    expect(clearTurnDurationCalls).toBe(1);
  });

  test.each(["idle", "stopped", "error"] as const)(
    "keeps an inactive parent session %s when a background subagent completes late",
    async (inactiveStatus) => {
      const sessionsRef = createSessionsRef([
        buildSession({
          status: "running",
        }),
      ]);
      const recordedActivityTimestamps: Array<string | number> = [];

      const { handleEvent } = await observeSession(sessionsRef, {
        recordTurnActivityTimestamp: (_externalSessionId, timestamp) => {
          recordedActivityTimestamps.push(timestamp);
        },
        resolveTurnDurationMs: () => 300,
      });
      handleEvent({
        type: "assistant_part",
        externalSessionId: "session-1",
        timestamp: "2026-02-22T08:00:02.000Z",
        part: {
          kind: "subagent",
          messageId: "assistant-background-task",
          partId: "subtask-background",
          correlationKey: "part:assistant-background-task:subtask-background",
          status: "running",
          agent: "fixer",
          prompt: "Run build",
          description: "Run build",
          externalSessionId: "child-background-session",
          executionMode: "background",
          startedAtMs: Date.parse("2026-02-22T08:00:02.000Z"),
        },
      });

      expect(findSession(sessionsRef, "session-1")?.status).toBe("running");
      expect(recordedActivityTimestamps).toEqual([Date.parse("2026-02-22T08:00:02.000Z")]);

      if (inactiveStatus === "idle") {
        handleEvent({
          type: "session_status",
          externalSessionId: "session-1",
          status: { type: "idle" },
          timestamp: "2026-02-22T08:00:05.000Z",
        });
      } else {
        createSessionUpdater(sessionsRef)(getSession(sessionsRef), (current) => ({
          ...current,
          status: inactiveStatus,
        }));
      }

      expect(findSession(sessionsRef, "session-1")?.status).toBe(inactiveStatus);

      handleEvent({
        type: "assistant_part",
        externalSessionId: "session-1",
        timestamp: "2026-02-22T08:00:35.000Z",
        part: {
          kind: "subagent",
          messageId: "assistant-background-task",
          partId: "tool-background-task-running",
          correlationKey: "part:assistant-background-task:subtask-background",
          status: "running",
          description: "Background task still running",
          externalSessionId: "child-background-session",
          startedAtMs: Date.parse("2026-02-22T08:00:02.000Z"),
        },
      });

      expect(findSession(sessionsRef, "session-1")?.status).toBe(inactiveStatus);
      const runningSubagentMessage = getSessionMessages(sessionsRef).find(
        (message) => message.role === "system" && message.meta?.kind === "subagent",
      );
      if (runningSubagentMessage?.meta?.kind !== "subagent") {
        throw new Error("Expected running subagent message with subagent meta");
      }
      expect(runningSubagentMessage.meta.executionMode).toBe("background");
      expect(recordedActivityTimestamps).toEqual([Date.parse("2026-02-22T08:00:02.000Z")]);

      handleEvent({
        type: "assistant_part",
        externalSessionId: "session-1",
        timestamp: "2026-02-22T08:00:45.000Z",
        part: {
          kind: "subagent",
          messageId: "user-background-task-completed",
          partId: "text-background-task-completed",
          correlationKey: "part:assistant-background-task:subtask-background",
          status: "completed",
          description: "Background task completed: Run build",
          responsePreview: "The build succeeded.",
          externalSessionId: "child-background-session",
          executionMode: "background",
          endedAtMs: Date.parse("2026-02-22T08:00:45.000Z"),
        },
      });

      expect(findSession(sessionsRef, "session-1")?.status).toBe(inactiveStatus);
      const subagentMessage = getSessionMessages(sessionsRef).find(
        (message) => message.role === "system" && message.meta?.kind === "subagent",
      );
      if (subagentMessage?.meta?.kind !== "subagent") {
        throw new Error("Expected subagent message with subagent meta");
      }
      expect(subagentMessage.meta.status).toBe("completed");
      expect(subagentMessage.meta.responsePreview).toBe("The build succeeded.");
      expect(subagentMessage.meta.externalSessionId).toBe("child-background-session");
      expect(subagentMessage.meta.endedAtMs).toBe(Date.parse("2026-02-22T08:00:45.000Z"));
      expect(recordedActivityTimestamps).toEqual([Date.parse("2026-02-22T08:00:02.000Z")]);
    },
  );

  test("handles session start and assistant parts matrix", async () => {
    let clearCalls = 0;

    const sessionsRef = createSessionsRef([
      buildSession({
        status: "idle",
      }),
    ]);

    const { handleEvent } = await observeSession(sessionsRef, {
      resolveTurnDurationMs: () => 300,
      clearTurnDuration: () => {
        clearCalls += 1;
      },
    });
    handleEvent({
      type: "session_started",
      externalSessionId: "session-1",
      message: "Started",
      timestamp: "2026-02-22T08:00:01.000Z",
    });

    expect(findSession(sessionsRef, "session-1")?.status).toBe("running");
    expect(getSessionMessages(sessionsRef)).toEqual([]);

    handleEvent({
      type: "assistant_part",
      externalSessionId: "session-1",
      timestamp: "2026-02-22T08:00:02.000Z",
      part: {
        kind: "text",
        messageId: "m1",
        partId: "p-text",
        text: "Draft from part",
        completed: false,
      },
    });

    handleEvent({
      type: "assistant_part",
      externalSessionId: "session-1",
      timestamp: "2026-02-22T08:00:02.100Z",
      part: {
        kind: "reasoning",
        messageId: "m1",
        partId: "p-thinking",
        text: "Reasoning...",
        completed: true,
      },
    });

    handleEvent({
      type: "assistant_part",
      externalSessionId: "session-1",
      timestamp: "2026-02-22T08:00:02.200Z",
      part: {
        kind: "tool",
        messageId: "m1",
        partId: "p-tool",
        callId: "call-1",
        tool: "odt_apply_workflow_event",
        toolType: "generic" as const,
        status: "completed",
        output: "done",
      },
    });

    handleEvent({
      type: "assistant_part",
      externalSessionId: "session-1",
      timestamp: "2026-02-22T08:00:02.250Z",
      part: {
        kind: "tool",
        messageId: "m1",
        partId: "p-tool-fail",
        callId: "call-fail",
        tool: "odt_set_plan",
        toolType: "generic" as const,
        status: "error",
        error: "Input validation error",
      },
    });

    handleEvent({
      type: "assistant_part",
      externalSessionId: "session-1",
      timestamp: "2026-02-22T08:00:02.275Z",
      part: {
        kind: "tool",
        messageId: "m1",
        partId: "p-tool-guard",
        callId: "call-guard",
        tool: "odt_set_spec",
        toolType: "generic" as const,
        status: "error",
        error:
          "set_spec is only allowed from open/spec_ready/ready_for_dev/in_progress/blocked/ai_review/human_review (current: closed)",
      },
    });

    handleEvent({
      type: "assistant_part",
      externalSessionId: "session-1",
      timestamp: "2026-02-22T08:00:02.300Z",
      part: {
        kind: "subagent",
        messageId: "m1",
        partId: "p-subtask-spawn",
        correlationKey: "spawn:m1:build:Do work",
        status: "running",
        agent: "build",
        prompt: "Do work",
        description: "Starting subagent",
        startedAtMs: 100,
      },
    });

    handleEvent({
      type: "assistant_part",
      externalSessionId: "session-1",
      timestamp: "2026-02-22T08:00:02.350Z",
      part: {
        kind: "subagent",
        messageId: "m1",
        partId: "p-subtask-complete",
        correlationKey: "spawn:m1:build:Do work",
        status: "completed",
        agent: "build",
        prompt: "Do work",
        description: "Done subtask",
        externalSessionId: "session-child-1",
        startedAtMs: 100,
        endedAtMs: 300,
      },
    });

    handleEvent({
      type: "assistant_message",
      externalSessionId: "session-1",
      messageId: "m1",
      timestamp: "2026-02-22T08:00:03.000Z",
      message: "Final assistant output",
      totalTokens: 42,
      model: {
        providerId: "anthropic",
        modelId: "claude-3-7-sonnet",
        profileId: "Hephaestus",
        variant: "max",
      },
    });

    handleEvent({
      type: "assistant_delta",
      externalSessionId: "session-1",
      channel: "text",
      messageId: "m2",
      timestamp: "2026-02-22T08:00:03.500Z",
      delta: "Idle follow-up",
    });

    handleEvent({
      type: "session_idle",
      externalSessionId: "session-1",
      timestamp: "2026-02-22T08:00:04.000Z",
    });

    expect(clearCalls).toBeGreaterThan(0);
    expect(findSession(sessionsRef, "session-1")?.status).toBe("idle");
    expect(
      getSessionMessages(sessionsRef).some(
        (message) => message.role === "thinking" && message.content.includes("Reasoning"),
      ),
    ).toBe(true);
    expect(
      getSessionMessages(sessionsRef).some(
        (message) =>
          message.role === "tool" &&
          message.meta?.kind === "tool" &&
          message.meta.tool === "odt_set_plan" &&
          message.meta.status === "error",
      ),
    ).toBe(true);
    expect(
      getSessionMessages(sessionsRef).some(
        (message) =>
          message.role === "tool" &&
          message.meta?.kind === "tool" &&
          message.meta.tool === "odt_set_spec" &&
          message.meta.status === "error",
      ),
    ).toBe(true);
    expect(
      getSessionMessages(sessionsRef).some(
        (message) =>
          message.role === "system" &&
          message.content.includes("Subagent (build): Starting subagent"),
      ),
    ).toBe(true);
    expect(
      getSessionMessages(sessionsRef).filter(
        (message) => message.role === "system" && message.meta?.kind === "subagent",
      ),
    ).toHaveLength(1);
    const subagentMessage = getSessionMessages(sessionsRef).find(
      (message) => message.role === "system" && message.meta?.kind === "subagent",
    );
    if (subagentMessage?.meta?.kind !== "subagent") {
      throw new Error("Expected subagent message with subagent meta");
    }
    expect(subagentMessage.meta.status).toBe("completed");
    expect(subagentMessage.meta.externalSessionId).toBe("session-child-1");
    expect(subagentMessage.meta.correlationKey).toBe("spawn:m1:build:Do work");
    expect(subagentMessage.meta.startedAtMs).toBe(100);
    expect(subagentMessage.meta.endedAtMs).toBe(300);
    const finalAssistantMessage = getSessionMessages(sessionsRef).find(
      (message) =>
        message.role === "assistant" && message.content.includes("Final assistant output"),
    );
    if (finalAssistantMessage?.meta?.kind !== "assistant") {
      throw new Error("Expected final assistant message with assistant meta");
    }
    expect(finalAssistantMessage.meta.profileId).toBe("Hephaestus");
    expect(finalAssistantMessage.meta.modelId).toBe("claude-3-7-sonnet");
    expect(
      getSessionMessages(sessionsRef).some(
        (message) => message.role === "assistant" && message.content.includes("Idle follow-up"),
      ),
    ).toBe(true);
  });

  test("preserves interleaved Claude text parts in live order", async () => {
    const sessionsRef = createSessionsRef([
      buildSession({
        runtimeKind: "claude",
      }),
    ]);

    const { handleEvent } = await observeSession(sessionsRef);

    handleEvent({
      type: "assistant_delta",
      externalSessionId: "session-1",
      channel: "text",
      messageId: "assistant-live-claude",
      timestamp: "2026-02-22T08:00:01.000Z",
      delta: "I will inspect",
    });
    handleEvent({
      type: "assistant_part",
      externalSessionId: "session-1",
      timestamp: "2026-02-22T08:00:02.000Z",
      part: {
        kind: "text",
        messageId: "assistant-live-claude",
        partId: "assistant-live-claude:text:0",
        text: "I will inspect the task.",
        completed: true,
      },
    });
    handleEvent({
      type: "assistant_part",
      externalSessionId: "session-1",
      timestamp: "2026-02-22T08:00:02.100Z",
      part: {
        kind: "tool",
        messageId: "assistant-live-claude",
        partId: "assistant-live-claude:tool:1",
        callId: "call-1",
        tool: "read",
        toolType: "read",
        status: "completed",
      },
    });
    handleEvent({
      type: "assistant_part",
      externalSessionId: "session-1",
      timestamp: "2026-02-22T08:00:02.200Z",
      part: {
        kind: "text",
        messageId: "assistant-live-claude",
        partId: "assistant-live-claude:text:2",
        text: "The task is ready.",
        completed: true,
      },
    });

    expect(
      getSessionMessages(sessionsRef).map(({ content, id, role }) => ({
        content,
        id,
        role,
      })),
    ).toEqual([
      {
        id: "text:assistant-live-claude:assistant-live-claude:text:0",
        role: "assistant",
        content: "I will inspect the task.",
      },
      {
        id: "tool:assistant-live-claude:call-1",
        role: "tool",
        content: "Tool read completed",
      },
      {
        id: "text:assistant-live-claude:assistant-live-claude:text:2",
        role: "assistant",
        content: "The task is ready.",
      },
    ]);
  });

  test("records explicit tool start timing for live assistant turns", async () => {
    const recordTurnActivityTimestamp = mock(() => {});
    const { handleEvent, sessionsRef } = await observeSession(undefined, {
      recordTurnActivityTimestamp,
    });

    handleEvent({
      type: "assistant_part",
      externalSessionId: "session-1",
      timestamp: "2026-02-22T08:00:02.000Z",
      part: {
        kind: "tool",
        messageId: "assistant-live-1",
        partId: "tool-part-1",
        callId: "call-1",
        tool: "bash",
        toolType: "generic" as const,
        status: "completed",
        startedAtMs: 100,
        endedAtMs: 300,
      },
    });

    expect(recordTurnActivityTimestamp).toHaveBeenCalledWith(
      agentSessionIdentityKey(getSession(sessionsRef)),
      100,
    );
  });

  test("preserves live subagent runtime error details", async () => {
    const { handleEvent, sessionsRef } = await observeSession();

    handleEvent({
      type: "assistant_part",
      externalSessionId: "session-1",
      timestamp: "2026-02-22T08:05:02.300Z",
      part: {
        kind: "subagent",
        messageId: "m1",
        partId: "p-subtask-error",
        correlationKey: "spawn:m1:explorer:Read the file at ~/maxsky5.omp.json",
        status: "error",
        agent: "explorer",
        prompt: "Read the file at ~/maxsky5.omp.json",
        description: "Read the file at ~/maxsky5.omp.json",
        error: "Timed out after 5m while waiting for permission.",
        startedAtMs: 100,
        endedAtMs: 300_100,
      },
    });

    const subagentMessages = getSessionMessages(sessionsRef).filter(
      (message) => message.role === "system" && message.meta?.kind === "subagent",
    );
    expect(subagentMessages).toHaveLength(1);

    const subagent = subagentMessages[0];
    if (subagent?.meta?.kind !== "subagent") {
      throw new Error("Expected subagent message with subagent meta");
    }
    expect(subagent.meta.status).toBe("error");
    expect(subagent.meta.error).toBe("Timed out after 5m while waiting for permission.");
    expect(subagent.content).toContain("Read the file at ~/maxsky5.omp.json");
  });

  test("keeps same-prompt subagents separate until an exact identity match arrives", async () => {
    const { handleEvent, sessionsRef } = await observeSession();

    handleEvent({
      type: "assistant_part",
      externalSessionId: "session-1",
      timestamp: "2026-02-22T08:00:02.300Z",
      part: {
        kind: "subagent",
        messageId: "m1",
        partId: "p-subtask-spawn-1",
        correlationKey: "spawn:m1:build:Do work",
        status: "running",
        agent: "build",
        prompt: "Do work",
        description: "Starting first subagent",
        startedAtMs: 100,
      },
    });

    handleEvent({
      type: "assistant_part",
      externalSessionId: "session-1",
      timestamp: "2026-02-22T08:00:02.325Z",
      part: {
        kind: "subagent",
        messageId: "m2",
        partId: "p-subtask-spawn-2",
        correlationKey: "spawn:m2:build:Do work",
        status: "running",
        agent: "build",
        prompt: "Do work",
        description: "Starting second subagent",
        startedAtMs: 125,
      },
    });

    handleEvent({
      type: "assistant_part",
      externalSessionId: "session-1",
      timestamp: "2026-02-22T08:00:02.350Z",
      part: {
        kind: "subagent",
        messageId: "m1",
        partId: "p-subtask-complete-1",
        correlationKey: "spawn:m1:build:Do work",
        status: "completed",
        agent: "build",
        prompt: "Do work",
        description: "First subagent done",
        externalSessionId: "session-child-1",
        startedAtMs: 100,
        endedAtMs: 300,
      },
    });

    const subagentMessages = getSessionMessages(sessionsRef).filter(
      (message) => message.role === "system" && message.meta?.kind === "subagent",
    );
    expect(subagentMessages).toHaveLength(2);

    const firstSubagent = subagentMessages.find(
      (message) => message.id === "subagent:spawn:m1:build:Do work",
    );
    const secondSubagent = subagentMessages.find(
      (message) => message.id === "subagent:spawn:m2:build:Do work",
    );
    if (firstSubagent?.meta?.kind !== "subagent" || secondSubagent?.meta?.kind !== "subagent") {
      throw new Error("Expected subagent meta");
    }

    expect(firstSubagent.meta.externalSessionId).toBe("session-child-1");
    expect(firstSubagent.meta.status).toBe("completed");
    expect(secondSubagent.meta.externalSessionId).toBeUndefined();
    expect(secondSubagent.meta.status).toBe("running");
  });

  test("preserves cancelled subagent updates on the existing live row", async () => {
    const { handleEvent, sessionsRef } = await observeSession();

    handleEvent({
      type: "assistant_part",
      externalSessionId: "session-1",
      timestamp: "2026-02-22T08:00:02.300Z",
      part: {
        kind: "subagent",
        messageId: "m1",
        partId: "p-subtask-spawn",
        correlationKey: "spawn:m1:build:Do work",
        status: "running",
        agent: "build",
        prompt: "Do work",
        description: "Starting subagent",
        startedAtMs: 100,
      },
    });

    handleEvent({
      type: "assistant_part",
      externalSessionId: "session-1",
      timestamp: "2026-02-22T08:00:02.350Z",
      part: {
        kind: "subagent",
        messageId: "m1",
        partId: "p-subtask-cancelled",
        correlationKey: "spawn:m1:build:Do work",
        status: "cancelled",
        agent: "build",
        prompt: "Do work",
        description: "Cancelled by user",
        externalSessionId: "session-child-1",
        startedAtMs: 100,
        endedAtMs: 250,
      },
    });

    const subagentMessages = getSessionMessages(sessionsRef).filter(
      (message) => message.role === "system" && message.meta?.kind === "subagent",
    );
    expect(subagentMessages).toHaveLength(1);
    expect(subagentMessages[0]?.id).toBe("subagent:spawn:m1:build:Do work");
    if (subagentMessages[0]?.meta?.kind !== "subagent") {
      throw new Error("Expected subagent meta");
    }
    expect(subagentMessages[0].meta.status).toBe("cancelled");
    expect(subagentMessages[0].meta.externalSessionId).toBe("session-child-1");
    expect(subagentMessages[0].meta.startedAtMs).toBe(100);
    expect(subagentMessages[0].meta.endedAtMs).toBe(250);
  });

  test("bridges a unique session-scoped subagent update into the existing part-scoped live row", async () => {
    const { handleEvent, sessionsRef } = await observeSession();

    handleEvent({
      type: "assistant_part",
      externalSessionId: "session-1",
      timestamp: "2026-02-22T08:00:02.300Z",
      part: {
        kind: "subagent",
        messageId: "m1",
        partId: "p-subtask-spawn",
        correlationKey: "part:m1:p-subtask-spawn",
        status: "running",
        agent: "build",
        prompt: "Do work",
        description: "Starting subagent",
        startedAtMs: 100,
      },
    });

    handleEvent({
      type: "assistant_part",
      externalSessionId: "session-1",
      timestamp: "2026-02-22T08:00:02.350Z",
      part: {
        kind: "subagent",
        messageId: "m2",
        partId: "p-subtask-complete",
        correlationKey: "session:m2:session-child-1",
        status: "completed",
        agent: "build",
        prompt: "Do work",
        description: "Done subtask",
        externalSessionId: "session-child-1",
        startedAtMs: 100,
        endedAtMs: 300,
      },
    });

    const subagentMessages = getSessionMessages(sessionsRef).filter(
      (message) => message.role === "system" && message.meta?.kind === "subagent",
    );
    expect(subagentMessages).toHaveLength(1);
    const subagent = subagentMessages[0];
    if (subagent?.meta?.kind !== "subagent") {
      throw new Error("Expected subagent meta");
    }
    expect(subagent.id).toBe("subagent:part:m1:p-subtask-spawn");
    expect(subagent.meta.correlationKey).toBe("session:m2:session-child-1");
    expect(subagent.meta.externalSessionId).toBe("session-child-1");
    expect(subagent.meta.status).toBe("completed");
    expect(subagent.meta.startedAtMs).toBe(100);
    expect(subagent.meta.endedAtMs).toBe(300);
  });

  test("keeps session-scoped subagent updates separate when multiple same-prompt live rows exist", async () => {
    const { handleEvent, sessionsRef } = await observeSession();

    handleEvent({
      type: "assistant_part",
      externalSessionId: "session-1",
      timestamp: "2026-02-22T08:00:02.300Z",
      part: {
        kind: "subagent",
        messageId: "m1",
        partId: "p-subtask-spawn-1",
        correlationKey: "part:m1:p-subtask-spawn-1",
        status: "running",
        agent: "build",
        prompt: "Do work",
        description: "Starting subagent 1",
        startedAtMs: 100,
      },
    });

    handleEvent({
      type: "assistant_part",
      externalSessionId: "session-1",
      timestamp: "2026-02-22T08:00:02.325Z",
      part: {
        kind: "subagent",
        messageId: "m2",
        partId: "p-subtask-spawn-2",
        correlationKey: "part:m2:p-subtask-spawn-2",
        status: "running",
        agent: "build",
        prompt: "Do work",
        description: "Starting subagent 2",
        startedAtMs: 120,
      },
    });

    handleEvent({
      type: "assistant_part",
      externalSessionId: "session-1",
      timestamp: "2026-02-22T08:00:02.350Z",
      part: {
        kind: "subagent",
        messageId: "m3",
        partId: "p-subtask-complete",
        correlationKey: "session:m3:session-child-1",
        status: "completed",
        agent: "build",
        prompt: "Do work",
        description: "Done subtask",
        externalSessionId: "session-child-1",
        startedAtMs: 100,
        endedAtMs: 300,
      },
    });

    const subagentMessages = getSessionMessages(sessionsRef).filter(
      (message) => message.role === "system" && message.meta?.kind === "subagent",
    );
    expect(subagentMessages).toHaveLength(3);
  });
});
