import { describe, expect, test } from "bun:test";
import { createFeedbackFake } from "../../../test-support/feedback-fake";
import {
  buildSession,
  createSessionsRef,
  createSessionUpdater,
  getSession,
  getSessionMessages,
  listenToAgentSessionEvents,
  type SessionEvent,
  type SessionEventAdapter,
} from "./session-events-test-harness";

describe("agent-orchestrator session transcript events", () => {
  test("records inputReadyAtMs when tool input first becomes meaningful", async () => {
    const originalDateNow = Date.now;
    const handlers: Array<Parameters<SessionEventAdapter["subscribeEvents"]>[1]> = [];
    const adapter: SessionEventAdapter = {
      subscribeEvents: async (_externalSessionId, handler) => {
        handlers.push(handler);
        return () => {};
      },
      replyApproval: async () => {},
    };

    const sessionsRef = createSessionsRef([
      buildSession({
        sessionAssociation: {
          kind: "workflow",
          workspaceId: "workspace-1",
          taskId: "task-1",
          role: "planner",
        },
      }),
    ]);

    const updateSession = createSessionUpdater(sessionsRef);

    try {
      await listenToAgentSessionEvents({
        adapter,
        workspaceId: "workspace-1",
        externalSessionId: "session-1",
        sessionsRef,
        updateSession,
        resolveTurnDurationMs: () => undefined,
        clearTurnDuration: () => {},
      });

      const handleEvent = handlers[0];
      if (!handleEvent) {
        throw new Error("Expected session event handler to be registered");
      }

      Date.now = () => Date.parse("2026-02-22T08:00:05.000Z");
      handleEvent({
        type: "assistant_part",
        externalSessionId: "session-1",
        timestamp: "2026-02-22T08:00:05.000Z",
        part: {
          kind: "tool",
          messageId: "tool-msg-1",
          partId: "part-1",
          callId: "call-1",
          tool: "odt_set_spec",
          toolType: "generic" as const,
          status: "pending",
          input: {},
          output: "",
          error: "",
        },
      });

      const queuedMessage = getSessionMessages(sessionsRef).find(
        (message) => message.meta?.kind === "tool" && message.meta.callId === "call-1",
      );
      if (queuedMessage?.meta?.kind !== "tool") {
        throw new Error("Expected queued tool message");
      }
      expect(queuedMessage.meta.inputReadyAtMs).toBeUndefined();

      Date.now = () => Date.parse("2026-02-22T08:00:10.000Z");
      handleEvent({
        type: "assistant_part",
        externalSessionId: "session-1",
        timestamp: "2026-02-22T08:00:10.000Z",
        part: {
          kind: "tool",
          messageId: "tool-msg-1",
          partId: "part-1",
          callId: "call-1",
          tool: "odt_set_spec",
          toolType: "generic" as const,
          status: "pending",
          input: {
            taskId: "fairnest-123",
            markdown: "# Plan",
          },
          output: "",
          error: "",
        },
      });

      const inputReadyMessage = getSessionMessages(sessionsRef).find(
        (message) => message.meta?.kind === "tool" && message.meta.callId === "call-1",
      );
      if (inputReadyMessage?.meta?.kind !== "tool") {
        throw new Error("Expected input-ready tool message");
      }
      expect(inputReadyMessage.meta.inputReadyAtMs).toBe(Date.parse("2026-02-22T08:00:10.000Z"));

      Date.now = () => Date.parse("2026-02-22T08:00:20.000Z");
      handleEvent({
        type: "assistant_part",
        externalSessionId: "session-1",
        timestamp: "2026-02-22T08:00:20.000Z",
        part: {
          kind: "tool",
          messageId: "tool-msg-1",
          partId: "part-1",
          callId: "call-1",
          tool: "odt_set_spec",
          toolType: "generic" as const,
          status: "completed",
          input: {
            taskId: "fairnest-123",
            markdown: "# Plan",
          },
          output: "ok",
          error: "",
        },
      });

      const completedMessage = getSessionMessages(sessionsRef).find(
        (message) => message.meta?.kind === "tool" && message.meta.callId === "call-1",
      );
      if (completedMessage?.meta?.kind !== "tool") {
        throw new Error("Expected completed tool message");
      }
      expect(completedMessage.meta.inputReadyAtMs).toBe(Date.parse("2026-02-22T08:00:10.000Z"));
    } finally {
      Date.now = originalDateNow;
    }
  });

  test("preserves file edit diffs across later tool updates for the same call", async () => {
    const handlers: Array<Parameters<SessionEventAdapter["subscribeEvents"]>[1]> = [];
    const adapter: SessionEventAdapter = {
      subscribeEvents: async (_externalSessionId, handler) => {
        handlers.push(handler);
        return () => {};
      },
      replyApproval: async () => {},
    };
    const sessionsRef = createSessionsRef([buildSession({ status: "running" })]);
    const updateSession = createSessionUpdater(sessionsRef);

    await listenToAgentSessionEvents({
      adapter,
      workspaceId: "workspace-1",
      externalSessionId: "session-1",
      sessionsRef,
      updateSession,
      resolveTurnDurationMs: () => undefined,
      clearTurnDuration: () => {},
    });

    const handleEvent = handlers[0];
    if (!handleEvent) {
      throw new Error("Expected session event handler to be registered");
    }

    const fileDiffs = [
      {
        file: "/tmp/repo/src/auth.ts",
        type: "modified" as const,
        additions: 1,
        deletions: 1,
        diff: "diff --git a/src/auth.ts b/src/auth.ts\n--- a/src/auth.ts\n+++ b/src/auth.ts\n@@ -1,1 +1,1 @@\n-old\n+new",
      },
    ];

    handleEvent({
      type: "assistant_part",
      externalSessionId: "session-1",
      timestamp: "2026-02-22T08:00:20.000Z",
      part: {
        kind: "tool",
        messageId: "tool-msg-1",
        partId: "toolu_edit_1",
        callId: "toolu_edit_1",
        tool: "Edit",
        toolType: "file_edit" as const,
        status: "completed",
        input: { file_path: "/tmp/repo/src/auth.ts" },
        output: "updated",
        fileDiffs,
      },
    });

    handleEvent({
      type: "assistant_part",
      externalSessionId: "session-1",
      timestamp: "2026-02-22T08:00:21.000Z",
      part: {
        kind: "tool",
        messageId: "tool-msg-1",
        partId: "toolu_edit_1",
        callId: "toolu_edit_1",
        tool: "Edit",
        toolType: "file_edit" as const,
        status: "error",
        error: "<tool_use_error>File has not been read yet.</tool_use_error>",
      },
    });

    const message = getSessionMessages(sessionsRef).find(
      (entry) => entry.meta?.kind === "tool" && entry.meta.callId === "toolu_edit_1",
    );
    if (message?.meta?.kind !== "tool") {
      throw new Error("Expected Edit tool message");
    }
    expect(message.meta.status).toBe("error");
    expect(message.meta.fileDiffs).toEqual(fileDiffs);
    expect(message.meta.input).toEqual({ file_path: "/tmp/repo/src/auth.ts" });
  });

  test("preserves computer use screenshots across later tool updates for the same call", async () => {
    const handlers: Array<Parameters<SessionEventAdapter["subscribeEvents"]>[1]> = [];
    const adapter: SessionEventAdapter = {
      subscribeEvents: async (_externalSessionId, handler) => {
        handlers.push(handler);
        return () => {};
      },
      replyApproval: async () => {},
    };
    const sessionsRef = createSessionsRef([buildSession({ status: "running" })]);
    const updateSession = createSessionUpdater(sessionsRef);

    await listenToAgentSessionEvents({
      adapter,
      workspaceId: "workspace-1",
      externalSessionId: "session-1",
      sessionsRef,
      updateSession,
      resolveTurnDurationMs: () => undefined,
      clearTurnDuration: () => {},
    });

    const handleEvent = handlers[0];
    if (!handleEvent) {
      throw new Error("Expected session event handler to be registered");
    }

    const computerUse = {
      action: "Click the button",
      code: "await tab.click()",
      images: [{ mimeType: "image/png", dataBase64: "AAAA" }],
    };

    handleEvent({
      type: "assistant_part",
      externalSessionId: "session-1",
      timestamp: "2026-02-22T08:00:20.000Z",
      part: {
        kind: "tool",
        messageId: "tool-msg-cua",
        partId: "cua-1",
        callId: "cua-1",
        tool: "cua_repl.js",
        toolType: "computer_use" as const,
        status: "completed",
        computerUse,
      },
    });

    handleEvent({
      type: "assistant_part",
      externalSessionId: "session-1",
      timestamp: "2026-02-22T08:00:21.000Z",
      part: {
        kind: "tool",
        messageId: "tool-msg-cua",
        partId: "cua-1",
        callId: "cua-1",
        tool: "cua_repl.js",
        toolType: "computer_use" as const,
        status: "error",
        error: "Script error: boom",
      },
    });

    const message = getSessionMessages(sessionsRef).find(
      (entry) => entry.meta?.kind === "tool" && entry.meta.callId === "cua-1",
    );
    if (message?.meta?.kind !== "tool") {
      throw new Error("Expected computer use tool message");
    }
    expect(message.meta.status).toBe("error");
    expect(message.meta.computerUse).toEqual(computerUse);
  });

  test("removes a superseded tool error when the same call resumes or completes", async () => {
    const handlers: Array<Parameters<SessionEventAdapter["subscribeEvents"]>[1]> = [];
    const adapter: SessionEventAdapter = {
      subscribeEvents: async (_externalSessionId, handler) => {
        handlers.push(handler);
        return () => {};
      },
      replyApproval: async () => {},
    };
    const sessionsRef = createSessionsRef([buildSession({ status: "running" })]);
    const unsubscribe = await listenToAgentSessionEvents({
      adapter,
      workspaceId: "workspace-1",
      externalSessionId: "session-1",
      eventBatchWindowMs: 0,
      sessionsRef,
      updateSession: createSessionUpdater(sessionsRef),
      resolveTurnDurationMs: () => undefined,
      clearTurnDuration: () => {},
    });
    const handleEvent = handlers[0];
    if (!handleEvent) throw new Error("Expected session event handler to be registered");
    let eventOrdinal = 0;
    const sendToolPart = (
      status: "error" | "running" | "completed",
      options: { error?: string; output?: string } = {},
    ) =>
      handleEvent({
        type: "assistant_part",
        externalSessionId: "session-1",
        timestamp: new Date(Date.parse("2026-02-22T08:00:20.000Z") + eventOrdinal++).toISOString(),
        part: {
          kind: "tool",
          messageId: "tool-msg-1",
          partId: "bash-1",
          callId: "bash-1",
          tool: "Bash",
          toolType: "bash",
          status,
          ...options,
        },
      });
    const toolMeta = () =>
      getSessionMessages(sessionsRef).find((message) => message.meta?.kind === "tool")?.meta;

    sendToolPart("error", {
      error: "Claude ended the background task without a terminal outcome.",
    });
    expect(toolMeta()).toMatchObject({ status: "error", error: expect.any(String) });
    sendToolPart("running");
    handleEvent({
      type: "session_idle",
      externalSessionId: "session-1",
      timestamp: new Date(Date.parse("2026-02-22T08:00:20.000Z") + eventOrdinal++).toISOString(),
    });
    expect(toolMeta()).toMatchObject({ status: "running" });
    expect(toolMeta()).not.toHaveProperty("error");

    sendToolPart("error", {
      error: "Claude ended the background task without a terminal outcome.",
    });
    sendToolPart("error");
    expect(toolMeta()).toMatchObject({
      status: "error",
      error: "Claude ended the background task without a terminal outcome.",
    });
    sendToolPart("completed", { output: "Build passed" });
    expect(toolMeta()).toMatchObject({ status: "completed", output: "Build passed" });
    expect(toolMeta()).not.toHaveProperty("error");
    unsubscribe();
  });

  test("keeps the cut-details flag only while values from compact history stay", async () => {
    const handlers: Array<Parameters<SessionEventAdapter["subscribeEvents"]>[1]> = [];
    const adapter: SessionEventAdapter = {
      subscribeEvents: async (_externalSessionId, handler) => {
        handlers.push(handler);
        return () => {};
      },
      replyApproval: async () => {},
    };
    const sessionsRef = createSessionsRef([
      buildSession({
        messages: [
          {
            id: "tool:tool-msg-1:bash-1",
            role: "tool",
            content: "Tool Bash completed",
            timestamp: "2026-02-22T08:00:10.000Z",
            meta: {
              kind: "tool",
              partId: "bash-1",
              callId: "bash-1",
              tool: "Bash",
              toolType: "bash",
              status: "completed",
              input: { command: "cut" },
              output: "cut",
              detailsOmitted: { input: true, output: true },
            },
          },
        ],
      }),
    ]);
    const unsubscribe = await listenToAgentSessionEvents({
      adapter,
      workspaceId: "workspace-1",
      externalSessionId: "session-1",
      eventBatchWindowMs: 0,
      sessionsRef,
      updateSession: createSessionUpdater(sessionsRef),
      resolveTurnDurationMs: () => undefined,
      clearTurnDuration: () => {},
    });
    const handleEvent = handlers[0];
    if (!handleEvent) throw new Error("Expected session event handler to be registered");
    const sendToolPart = (
      fields: { input?: { command: string }; output?: string },
      ordinal: number,
    ) =>
      handleEvent({
        type: "assistant_part",
        externalSessionId: "session-1",
        timestamp: `2026-02-22T08:00:2${ordinal}.000Z`,
        part: {
          kind: "tool",
          messageId: "tool-msg-1",
          partId: "bash-1",
          callId: "bash-1",
          tool: "Bash",
          toolType: "bash",
          status: "completed",
          ...fields,
        },
      });
    const toolMeta = () =>
      getSessionMessages(sessionsRef).find((message) => message.meta?.kind === "tool")?.meta;

    sendToolPart({ output: "full output" }, 0);
    expect(toolMeta()).toMatchObject({ input: { command: "cut" } });
    expect(toolMeta()).toHaveProperty("detailsOmitted", { input: true });
    sendToolPart({ input: { command: "full command" }, output: "full output" }, 1);
    expect(toolMeta()).toMatchObject({ input: { command: "full command" }, output: "full output" });
    expect(toolMeta()).not.toHaveProperty("detailsOmitted");
    unsubscribe();
  });

  test("does not revive an idle session from a terminal tool update", async () => {
    const handlers: Array<Parameters<SessionEventAdapter["subscribeEvents"]>[1]> = [];
    const adapter: SessionEventAdapter = {
      subscribeEvents: async (_externalSessionId, handler) => {
        handlers.push(handler);
        return () => {};
      },
      replyApproval: async () => {},
    };
    const sessionsRef = createSessionsRef([buildSession({ status: "running" })]);
    const updateSession = createSessionUpdater(sessionsRef);

    await listenToAgentSessionEvents({
      adapter,
      workspaceId: "workspace-1",
      externalSessionId: "session-1",
      sessionsRef,
      updateSession,
      resolveTurnDurationMs: () => undefined,
      clearTurnDuration: () => {},
    });

    const handleEvent = handlers[0];
    if (!handleEvent) {
      throw new Error("Expected session event handler to be registered");
    }
    handleEvent({
      type: "session_idle",
      externalSessionId: "session-1",
      timestamp: "2026-02-22T08:00:10.000Z",
    });
    handleEvent({
      type: "assistant_part",
      externalSessionId: "session-1",
      timestamp: "2026-02-22T08:00:11.000Z",
      part: {
        kind: "tool",
        messageId: "tool-msg-1",
        partId: "part-1",
        callId: "call-1",
        tool: "mcp__openducktor__odt_read_task",
        toolType: "workflow" as const,
        status: "completed",
        input: { taskId: "task-1" },
        output: "ok",
      },
    });

    expect(getSession(sessionsRef).status).toBe("idle");
    const toolMessage = getSessionMessages(sessionsRef).find(
      (message) => message.meta?.kind === "tool" && message.meta.callId === "call-1",
    );
    expect(toolMessage?.meta).toMatchObject({
      kind: "tool",
      input: { taskId: "task-1" },
      output: "ok",
      status: "completed",
    });
  });

  test("inserts delayed live tool rows by transcript timestamp instead of arrival order", async () => {
    const handlers: Array<Parameters<SessionEventAdapter["subscribeEvents"]>[1]> = [];
    const adapter: SessionEventAdapter = {
      subscribeEvents: async (_externalSessionId, handler) => {
        handlers.push(handler);
        return () => {};
      },
      replyApproval: async () => {},
    };
    const sessionsRef = createSessionsRef([buildSession({ status: "running" })]);
    const updateSession = createSessionUpdater(sessionsRef);

    await listenToAgentSessionEvents({
      adapter,
      workspaceId: "workspace-1",
      externalSessionId: "session-1",
      eventBatchWindowMs: 0,
      sessionsRef,
      updateSession,
      resolveTurnDurationMs: () => undefined,
      clearTurnDuration: () => {},
    });

    const handleEvent = handlers[0];
    if (!handleEvent) {
      throw new Error("Expected session event handler to be registered");
    }

    handleEvent({
      type: "assistant_message",
      externalSessionId: "session-1",
      messageId: "assistant-final",
      timestamp: "2026-02-22T08:00:10.000Z",
      message: "Done.",
    });
    handleEvent({
      type: "assistant_part",
      externalSessionId: "session-1",
      timestamp: "2026-02-22T08:00:05.000Z",
      part: {
        kind: "tool",
        messageId: "tool-msg-1",
        partId: "part-1",
        callId: "call-1",
        tool: "Read",
        toolType: "read" as const,
        status: "running",
        input: { file_path: "src/auth.ts" },
      },
    });

    expect(getSessionMessages(sessionsRef).map((message) => message.id)).toEqual([
      "tool:tool-msg-1:call-1",
      "assistant-final",
    ]);

    handleEvent({
      type: "assistant_part",
      externalSessionId: "session-1",
      timestamp: "2026-02-22T08:00:11.000Z",
      part: {
        kind: "tool",
        messageId: "tool-msg-1",
        partId: "part-1",
        callId: "call-1",
        tool: "Read",
        toolType: "read" as const,
        status: "completed",
        output: "ok",
      },
    });

    expect(getSessionMessages(sessionsRef).map((message) => message.id)).toEqual([
      "tool:tool-msg-1:call-1",
      "assistant-final",
    ]);
  });

  test("shows a toast when OpenDucktor starts MCP reconnect recovery", async () => {
    const feedback = createFeedbackFake();
    const handlers: Array<(event: SessionEvent) => void> = [];
    const adapter: SessionEventAdapter = {
      subscribeEvents: async (_externalSessionId, handler) => {
        handlers.push(handler);
        return () => {};
      },
      replyApproval: async () => {},
    };
    const sessionsRef = createSessionsRef([
      buildSession({
        sessionAssociation: {
          kind: "workflow",
          workspaceId: "workspace-1",
          taskId: "task-1",
          role: "build",
        },
      }),
    ]);

    await listenToAgentSessionEvents({
      adapter,
      workspaceId: "workspace-1",
      externalSessionId: "session-1",
      sessionsRef,
      updateSession: () => null,
      resolveTurnDurationMs: () => undefined,
      clearTurnDuration: () => {},
      feedback,
    });

    const handleEvent = handlers[0];
    if (!handleEvent) {
      throw new Error("Expected session event handler to be registered");
    }

    handleEvent({
      type: "mcp_reconnect_started",
      externalSessionId: "session-1",
      timestamp: "2026-02-22T08:00:05.000Z",
      serverName: "openducktor",
      workingDirectory: "/tmp/repo/.openducktor/worktrees/task-1",
      status: "failed",
      errorDetails: "MCP error -32000: Connection closed",
    });

    expect(feedback.shown).toEqual([
      {
        kind: "info",
        message: "Reconnecting OpenDucktor MCP",
        options: {
          description:
            "OpenDucktor MCP is failed for /tmp/repo/.openducktor/worktrees/task-1. MCP error -32000: Connection closed. OpenDucktor is trying to reconnect.",
        },
      },
    ]);
    expect(getSessionMessages(sessionsRef)).toEqual([]);
  });
});
