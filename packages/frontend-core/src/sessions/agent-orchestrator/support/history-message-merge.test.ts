import { describe, expect, test } from "bun:test";
import { extractToolCallImages } from "../../messages/tool-images";
import { sessionMessagesToArray } from "../../../test-support/session-message-test-helpers";
import type { AgentChatMessage, SessionMessagesState } from "../../../types/agent-orchestrator";
import { mergeHistoryMessages } from "./history-message-merge";
import { createSessionMessagesState } from "./messages";

const EXTERNAL_SESSION_ID = "session-1";

const createSession = (messages: SessionMessagesState) => ({
  externalSessionId: EXTERNAL_SESSION_ID,
  messages,
});

const mergedMessages = (
  historyMessages: AgentChatMessage[],
  currentMessages: AgentChatMessage[],
): AgentChatMessage[] => {
  return sessionMessagesToArray(
    createSession(mergedMessageState(historyMessages, currentMessages)),
  );
};

const mergedMessageState = (
  historyMessages: AgentChatMessage[],
  currentMessages: AgentChatMessage[],
  currentVersion = 0,
): SessionMessagesState => {
  return mergeHistoryMessages(
    EXTERNAL_SESSION_ID,
    createSessionMessagesState(EXTERNAL_SESSION_ID, historyMessages),
    createSessionMessagesState(EXTERNAL_SESSION_ID, currentMessages, currentVersion),
  );
};

const imageUserMessage = ({
  id,
  image,
  timestamp,
  providerId = "current",
}: {
  id: string;
  image: "a" | "b";
  timestamp: string;
  providerId?: string;
}): AgentChatMessage => ({
  id,
  role: "user",
  content: "Inspect this image",
  timestamp,
  meta: {
    kind: "user",
    state: "read",
    providerId,
    parts: [
      { kind: "text", text: "Inspect this image" },
      {
        kind: "attachment",
        attachment: {
          id: `${id}-attachment`,
          kind: "image",
          name: `image-${image}.png`,
          path: `/tmp/image-${image}.png`,
        },
      },
    ],
  },
});

const compactionNotice = (
  content: string,
  status: "running" | "completed",
  timestamp: string,
): AgentChatMessage => {
  const meta: Extract<
    NonNullable<AgentChatMessage["meta"]>,
    { kind: "session_notice"; reason: "session_compacted" }
  > = {
    kind: "session_notice",
    tone: "info",
    reason: "session_compacted",
    title: status === "running" ? "Compacting" : "Compacted",
    compactionStatus: status,
  };
  if (status === "completed") {
    meta.summary = content;
  }
  return {
    id: "session-compaction:session-1",
    role: "system",
    content,
    timestamp,
    meta,
  };
};

describe("agent-orchestrator/support/history-message-merge", () => {
  test("keeps a live read user message read when older history has it pending or queued", () => {
    const userMessage = (state: "pending" | "queued" | "read"): AgentChatMessage => ({
      id: "user-1",
      role: "user",
      content: "Hello",
      timestamp: "2026-03-01T09:00:00.000Z",
      meta: { kind: "user", state, parts: [{ kind: "text", text: "Hello" }] },
    });

    for (const stale of ["pending", "queued"] as const) {
      const [merged] = mergedMessages([userMessage(stale)], [userMessage("read")]);
      expect(merged?.meta?.kind === "user" ? merged.meta.state : null).toBe("read");
    }
    const [advanced] = mergedMessages([userMessage("read")], [userMessage("queued")]);
    expect(advanced?.meta?.kind === "user" ? advanced.meta.state : null).toBe("read");
  });

  test("deduplicates a live turn failure when hydration returns the same result", () => {
    const errorNotice = {
      id: "result-error-1",
      role: "system" as const,
      content: "Attachment could not be processed.",
      timestamp: "2026-03-01T09:00:02.000Z",
      meta: {
        kind: "session_notice" as const,
        tone: "error" as const,
        reason: "session_error" as const,
        title: "Error",
      },
    };

    expect(mergedMessages([errorNotice], [errorNotice])).toEqual([errorNotice]);
  });

  test("replaces a running compaction notice with completed history", () => {
    const running = compactionNotice("Compacting...", "running", "2026-03-01T09:00:00.000Z");
    const completed = compactionNotice(
      "Context after compaction",
      "completed",
      "2026-03-01T09:00:05.000Z",
    );

    expect(mergedMessages([completed], [running])).toEqual([completed]);
  });

  test("keeps a newer live compaction update when history completes an older notice", () => {
    const runningAtReadStart = compactionNotice(
      "Compacting...",
      "running",
      "2026-03-01T09:00:00.000Z",
    );
    const runningAfterRead = { ...runningAtReadStart, content: "Still compacting..." };
    const completed = compactionNotice(
      "Context after compaction",
      "completed",
      "2026-03-01T09:00:05.000Z",
    );
    const merged = mergeHistoryMessages(
      EXTERNAL_SESSION_ID,
      createSessionMessagesState(EXTERNAL_SESSION_ID, [completed]),
      createSessionMessagesState(EXTERNAL_SESSION_ID, [runningAfterRead]),
      createSessionMessagesState(EXTERNAL_SESSION_ID, [runningAtReadStart]),
    );

    expect(sessionMessagesToArray(createSession(merged))).toEqual([runningAfterRead]);
  });

  test("commits loaded history as one transcript revision", () => {
    const merged = mergedMessageState(
      [
        {
          id: "history-user",
          role: "user",
          content: "History user message",
          timestamp: "2026-03-01T09:00:00.000Z",
        },
        {
          id: "history-assistant",
          role: "assistant",
          content: "History assistant message",
          timestamp: "2026-03-01T09:00:01.000Z",
        },
      ],
      [
        {
          id: "live-user",
          role: "user",
          content: "Live message still pending",
          timestamp: "2026-03-01T09:00:02.000Z",
        },
      ],
      41,
    );

    expect(merged.version).toBe(42);
    expect(sessionMessagesToArray(createSession(merged)).map((message) => message.id)).toEqual([
      "history-user",
      "history-assistant",
      "live-user",
    ]);
  });

  test("inserts unmatched current subagent messages by timestamp during hydration", () => {
    const merged = mergedMessages(
      [
        {
          id: "history-user",
          role: "user",
          content: "Start",
          timestamp: "2026-03-01T09:00:00.000Z",
        },
        {
          id: "history-assistant",
          role: "assistant",
          content: "Done",
          timestamp: "2026-03-01T09:00:10.000Z",
          meta: {
            kind: "assistant",
            agentRole: "build",
            isFinal: true,
          },
        },
      ],
      [
        {
          id: "subagent:task-1",
          role: "system",
          content: "Subagent (general-purpose): Run affected web tests",
          timestamp: "2026-03-01T09:00:04.000Z",
          meta: {
            kind: "subagent",
            partId: "claude-subagent:task-1",
            correlationKey: "task-1",
            status: "completed",
            agent: "general-purpose",
            description: "Run affected web tests",
          },
        },
      ],
    );

    expect(merged.map((message) => message.id)).toEqual([
      "history-user",
      "subagent:task-1",
      "history-assistant",
    ]);
  });

  test("inserts unmatched current tool messages by timestamp during hydration", () => {
    const merged = mergedMessages(
      [
        {
          id: "history-user",
          role: "user",
          content: "Start",
          timestamp: "2026-03-01T09:00:00.000Z",
        },
        {
          id: "history-assistant",
          role: "assistant",
          content: "Done",
          timestamp: "2026-03-01T09:00:10.000Z",
          meta: {
            kind: "assistant",
            agentRole: "build",
            isFinal: true,
          },
        },
      ],
      [
        {
          id: "tool-read",
          role: "tool",
          content: "Read src/auth.ts",
          timestamp: "2026-03-01T09:00:04.000Z",
          meta: {
            kind: "tool",
            partId: "tool-read",
            callId: "tool-read",
            tool: "Read",
            toolType: "read",
            status: "completed",
            input: { file_path: "src/auth.ts" },
          },
        },
      ],
    );

    expect(merged.map((message) => message.id)).toEqual([
      "history-user",
      "tool-read",
      "history-assistant",
    ]);
  });

  test("prefers history final assistant messages while preserving current metadata", () => {
    const merged = mergedMessages(
      [
        {
          id: "assistant-1",
          role: "assistant",
          content: "Final answer",
          timestamp: "2026-03-01T09:00:02.000Z",
          meta: {
            kind: "assistant",
            agentRole: "build",
            isFinal: true,
            modelId: "gpt-5",
            totalTokens: 120,
          },
        },
      ],
      [
        {
          id: "assistant-1",
          role: "assistant",
          content: "Still streaming",
          timestamp: "2026-03-01T09:00:01.000Z",
          meta: {
            kind: "assistant",
            agentRole: "build",
            isFinal: false,
            providerId: "anthropic",
            variant: "sonnet-stream",
            durationMs: 44,
          },
        },
      ],
    );

    expect(merged).toHaveLength(1);
    expect(merged[0]).toMatchObject({
      id: "assistant-1",
      role: "assistant",
      content: "Final answer",
      meta: {
        kind: "assistant",
        agentRole: "build",
        isFinal: true,
        providerId: "anthropic",
        modelId: "gpt-5",
        variant: "sonnet-stream",
        durationMs: 44,
        totalTokens: 120,
      },
    });
  });

  test("updates current final assistant metadata from history duration", () => {
    const merged = mergedMessages(
      [
        {
          id: "assistant-1",
          role: "assistant",
          content: "Final answer",
          timestamp: "2026-03-01T09:00:02.000Z",
          meta: {
            kind: "assistant",
            agentRole: "build",
            isFinal: true,
            durationMs: 12_000,
          },
        },
      ],
      [
        {
          id: "assistant-1",
          role: "assistant",
          content: "Final answer",
          timestamp: "2026-03-01T09:00:02.000Z",
          meta: {
            kind: "assistant",
            agentRole: "build",
            isFinal: true,
          },
        },
      ],
    );

    expect(merged).toHaveLength(1);
    expect(merged[0]).toMatchObject({
      id: "assistant-1",
      role: "assistant",
      content: "Final answer",
      meta: {
        kind: "assistant",
        agentRole: "build",
        isFinal: true,
        durationMs: 12_000,
      },
    });
  });

  test("deduplicates the final Claude assistant row against its live text part row", () => {
    const merged = mergedMessages(
      [
        {
          id: "response-1",
          role: "assistant",
          content: "Complete final answer",
          timestamp: "2026-03-01T09:00:03.000Z",
          meta: {
            kind: "assistant",
            agentRole: "build",
            isFinal: true,
            durationMs: 211_000,
          },
        },
      ],
      [
        {
          id: "text:response-1:response-1:text",
          role: "assistant",
          content: "Complete final answer",
          timestamp: "2026-03-01T09:00:01.000Z",
          meta: {
            kind: "assistant",
            agentRole: "build",
            isFinal: true,
            providerId: "claude",
            modelId: "claude-opus-5",
            variant: "high",
            durationMs: 159_000,
            sourceMessageId: "response-1",
            partId: "response-1:text",
          },
        },
      ],
    );

    expect(merged).toHaveLength(1);
    expect(merged[0]).toMatchObject({
      id: "response-1",
      content: "Complete final answer",
      meta: {
        kind: "assistant",
        isFinal: true,
        providerId: "claude",
        modelId: "claude-opus-5",
        variant: "high",
        durationMs: 211_000,
        sourceMessageId: "response-1",
      },
    });
  });

  test("deduplicates a streaming Claude assistant row against its live text part row", () => {
    const merged = mergedMessages(
      [
        {
          id: "response-1",
          role: "assistant",
          content: "Draft answer",
          timestamp: "2026-03-01T09:00:02.000Z",
          meta: {
            kind: "assistant",
            agentRole: "build",
            isFinal: false,
          },
        },
      ],
      [
        {
          id: "text:response-1:response-1:text",
          role: "assistant",
          content: "Draft answer",
          timestamp: "2026-03-01T09:00:01.000Z",
          meta: {
            kind: "assistant",
            agentRole: "build",
            isFinal: false,
            providerId: "claude",
            modelId: "claude-opus-5",
            sourceMessageId: "response-1",
            partId: "response-1:text",
          },
        },
      ],
    );

    expect(merged).toHaveLength(1);
    expect(merged[0]).toMatchObject({
      id: "text:response-1:response-1:text",
      content: "Draft answer",
      meta: {
        kind: "assistant",
        isFinal: false,
        providerId: "claude",
        modelId: "claude-opus-5",
        sourceMessageId: "response-1",
      },
    });
  });

  test("keeps distinct runtime assistant messages with the same text apart", () => {
    const merged = mergedMessages(
      [
        {
          id: "response-2",
          role: "assistant",
          content: "Complete final answer",
          timestamp: "2026-03-01T09:00:03.000Z",
          meta: {
            kind: "assistant",
            agentRole: "build",
            isFinal: true,
          },
        },
      ],
      [
        {
          id: "text:response-1:response-1:text",
          role: "assistant",
          content: "Complete final answer",
          timestamp: "2026-03-01T09:00:01.000Z",
          meta: {
            kind: "assistant",
            agentRole: "build",
            isFinal: true,
            sourceMessageId: "response-1",
            partId: "response-1:text",
          },
        },
      ],
    );

    expect(merged.map((message) => message.id)).toEqual([
      "text:response-1:response-1:text",
      "response-2",
    ]);
  });

  test("keeps distinct text part rows of one assistant message apart", () => {
    const merged = mergedMessages(
      [
        {
          id: "text:response-1:response-1:text:3",
          role: "assistant",
          content: "Second block",
          timestamp: "2026-03-01T09:00:03.000Z",
          meta: {
            kind: "assistant",
            agentRole: "build",
            isFinal: true,
            sourceMessageId: "response-1",
            partId: "response-1:text:3",
          },
        },
      ],
      [
        {
          id: "text:response-1:response-1:text:0",
          role: "assistant",
          content: "First block",
          timestamp: "2026-03-01T09:00:01.000Z",
          meta: {
            kind: "assistant",
            agentRole: "build",
            isFinal: false,
            sourceMessageId: "response-1",
            partId: "response-1:text:0",
          },
        },
      ],
    );

    expect(merged.map((message) => message.id)).toEqual([
      "text:response-1:response-1:text:0",
      "text:response-1:response-1:text:3",
    ]);
  });

  test.each([false, true])(
    "replaces a whole assistant row with separate history parts, live first part=%s",
    (hasLivePart) => {
      const firstPart: AgentChatMessage = {
        id: "text:response-1:first",
        role: "assistant",
        content: "    First block\n\n\n",
        timestamp: "2026-03-01T09:00:01.000Z",
        meta: {
          kind: "assistant",
          isFinal: false,
          sourceMessageId: "response-1",
          partId: "first",
        },
      };
      const tool: AgentChatMessage = {
        id: "tool:response-1:call-1",
        role: "tool",
        content: "Tool read completed",
        timestamp: "2026-03-01T09:00:01.000Z",
        meta: {
          kind: "tool",
          tool: "read",
          toolType: "read",
          status: "completed",
          callId: "call-1",
          partId: "tool-1",
        },
      };
      const lastPart = {
        ...firstPart,
        id: "text:response-1:last",
        content: "    Last block\n",
        meta: {
          kind: "assistant",
          isFinal: true,
          sourceMessageId: "response-1",
          partId: "last",
        },
      } satisfies AgentChatMessage;
      const wholeMessage: AgentChatMessage = {
        id: "response-1",
        role: "assistant",
        content: "First block\nLast block",
        timestamp: "2026-03-01T09:00:01.000Z",
        meta: { kind: "assistant", isFinal: true, generationTokensPerSecond: 42.14 },
      };
      const livePart: AgentChatMessage = { ...firstPart, content: "    Newer first block\n" };
      const otherMessage: AgentChatMessage = {
        ...wholeMessage,
        id: "response-2",
        meta: { kind: "assistant", isFinal: true },
        timestamp: "2026-03-01T09:00:02.000Z",
      };

      expect(
        mergedMessages(
          [firstPart, tool, lastPart],
          [...(hasLivePart ? [livePart] : []), wholeMessage, otherMessage],
        ),
      ).toEqual([
        hasLivePart ? livePart : firstPart,
        tool,
        { ...lastPart, meta: { ...lastPart.meta, generationTokensPerSecond: 42.14 } },
        otherMessage,
      ]);
    },
  );

  test("keeps completed current reasoning when history reasoning is still incomplete", () => {
    const merged = mergedMessages(
      [
        {
          id: "thinking:assistant-1:reasoning-1",
          role: "thinking",
          content: "History reasoning",
          timestamp: "2026-03-01T09:00:02.000Z",
          meta: {
            kind: "reasoning",
            partId: "reasoning-1",
            completed: false,
          },
        },
      ],
      [
        {
          id: "thinking:assistant-1:reasoning-1",
          role: "thinking",
          content: "Current completed reasoning",
          timestamp: "2026-03-01T09:00:03.000Z",
          meta: {
            kind: "reasoning",
            partId: "reasoning-1",
            completed: true,
          },
        },
      ],
    );

    expect(merged).toHaveLength(1);
    expect(merged[0]).toMatchObject({
      id: "thinking:assistant-1:reasoning-1",
      role: "thinking",
      content: "Current completed reasoning",
      meta: {
        kind: "reasoning",
        partId: "reasoning-1",
        completed: true,
      },
    });
  });

  test("keeps an exact current reasoning timestamp when completed history uses an approximate timestamp", () => {
    const merged = mergedMessages(
      [
        {
          id: "thinking:assistant-1:reasoning-1",
          role: "thinking",
          content: "Completed reasoning",
          timestamp: "2026-03-01T09:00:00.000Z",
          timestampIsApproximate: true,
          meta: {
            kind: "reasoning",
            partId: "reasoning-1",
            completed: true,
          },
        },
      ],
      [
        {
          id: "thinking:assistant-1:reasoning-1",
          role: "thinking",
          content: "Completed reasoning",
          timestamp: "2026-03-01T09:00:03.000Z",
          meta: {
            kind: "reasoning",
            partId: "reasoning-1",
            completed: true,
          },
        },
      ],
    );

    expect(merged[0]?.timestamp).toBe("2026-03-01T09:00:03.000Z");
    expect(merged[0]?.timestampIsApproximate).toBeUndefined();
  });

  test("preserves a current terminal tool row and loads identity from the history row", () => {
    const merged = mergedMessages(
      [
        {
          id: "tool:assistant-1:history-tool",
          role: "tool",
          content: "History running output",
          timestamp: "2026-03-01T09:00:02.000Z",
          meta: {
            kind: "tool",
            partId: "tool-part-1",
            callId: "call-123",
            tool: "bash",
            toolType: "generic" as const,
            status: "running",
            observedStartedAtMs: 100,
          },
        },
      ],
      [
        {
          id: "tool:assistant-1:current-tool",
          role: "tool",
          content: "Current completed output",
          timestamp: "2026-03-01T09:00:03.000Z",
          meta: {
            kind: "tool",
            partId: "tool-part-1",
            callId: "",
            tool: "bash",
            toolType: "generic" as const,
            status: "completed",
            output: "done",
          },
        },
      ],
    );

    expect(merged).toHaveLength(1);
    expect(merged[0]).toMatchObject({
      id: "tool:assistant-1:call-123",
      role: "tool",
      content: "Current completed output",
      meta: {
        kind: "tool",
        partId: "tool-part-1",
        callId: "call-123",
        tool: "bash",
        toolType: "generic" as const,
        status: "completed",
        output: "done",
      },
    });
  });

  test("takes the cut-details flag of a terminal tool row from the loaded history", () => {
    const toolRow = (fields: {
      output: string;
      detailsOmitted?: { output: true };
    }): AgentChatMessage => ({
      id: "tool:assistant-1:call-1",
      role: "tool",
      content: "Tool bash completed",
      timestamp: "2026-03-01T09:00:02.000Z",
      meta: {
        kind: "tool",
        partId: "tool-part-1",
        callId: "call-1",
        tool: "bash",
        toolType: "bash",
        status: "completed",
        ...fields,
      },
    });
    const cut = toolRow({ output: "cut", detailsOmitted: { output: true } });
    const full = toolRow({ output: "full output" });
    expect(mergedMessages([full], [cut])[0]?.meta).toEqual(full.meta);
    expect(mergedMessages([cut], [full])[0]?.meta).toEqual(cut.meta);
  });

  test("canonicalizes a preserved terminal tool row that already learned its call id", () => {
    const merged = mergedMessages(
      [
        {
          id: "tool:assistant-1:call-123",
          role: "tool",
          content: "History running output",
          timestamp: "2026-03-01T09:00:02.000Z",
          meta: {
            kind: "tool",
            partId: "tool-part-1",
            callId: "call-123",
            tool: "bash",
            toolType: "generic" as const,
            status: "running",
          },
        },
      ],
      [
        {
          id: "tool:assistant-1:tool-part-1",
          role: "tool",
          content: "Current completed output",
          timestamp: "2026-03-01T09:00:03.000Z",
          meta: {
            kind: "tool",
            partId: "tool-part-1",
            callId: "call-123",
            tool: "bash",
            toolType: "generic" as const,
            status: "completed",
            output: "done",
          },
        },
      ],
    );

    expect(merged).toHaveLength(1);
    expect(merged[0]).toMatchObject({
      id: "tool:assistant-1:call-123",
      content: "Current completed output",
      meta: {
        kind: "tool",
        partId: "tool-part-1",
        callId: "call-123",
        status: "completed",
        output: "done",
      },
    });
  });

  test("matches tool rows without call ids by scoped part and avoids duplicate current rows", () => {
    const merged = mergedMessages(
      [
        {
          id: "tool:assistant-1:history-part",
          role: "tool",
          content: "History completed output",
          timestamp: "2026-03-01T09:00:02.000Z",
          meta: {
            kind: "tool",
            partId: "tool-part-1",
            callId: "",
            tool: "bash",
            toolType: "generic" as const,
            status: "completed",
            output: "done",
          },
        },
      ],
      [
        {
          id: "tool:assistant-1:current-part",
          role: "tool",
          content: "Current running output",
          timestamp: "2026-03-01T09:00:03.000Z",
          meta: {
            kind: "tool",
            partId: "tool-part-1",
            callId: " ",
            tool: "bash",
            toolType: "generic" as const,
            status: "running",
            observedStartedAtMs: 101,
          },
        },
      ],
    );

    expect(merged).toHaveLength(1);
    expect(merged[0]).toMatchObject({
      id: "tool:assistant-1:history-part",
      role: "tool",
      content: "History completed output",
      meta: {
        kind: "tool",
        partId: "tool-part-1",
        status: "completed",
        output: "done",
        observedStartedAtMs: 101,
      },
    });
  });

  test("keeps an exact current tool timestamp when terminal history uses an approximate timestamp", () => {
    const merged = mergedMessages(
      [
        {
          id: "tool:assistant-1:tool-part-1",
          role: "tool",
          content: "History completed output",
          timestamp: "2026-03-01T09:00:00.000Z",
          timestampIsApproximate: true,
          meta: {
            kind: "tool",
            partId: "tool-part-1",
            callId: "call-1",
            tool: "bash",
            toolType: "generic" as const,
            status: "completed",
          },
        },
      ],
      [
        {
          id: "tool:assistant-1:tool-part-1",
          role: "tool",
          content: "Current running output",
          timestamp: "2026-03-01T09:00:03.000Z",
          meta: {
            kind: "tool",
            partId: "tool-part-1",
            callId: "call-1",
            tool: "bash",
            toolType: "generic" as const,
            status: "running",
          },
        },
      ],
    );

    expect(merged[0]?.timestamp).toBe("2026-03-01T09:00:03.000Z");
    expect(merged[0]?.timestampIsApproximate).toBeUndefined();
  });

  test("keeps an exact current subagent timestamp when history uses an approximate timestamp", () => {
    const subagentMeta = {
      kind: "subagent" as const,
      partId: "subagent-part-1",
      correlationKey: "session:parent:child",
      externalSessionId: "child",
      status: "completed" as const,
    };
    const merged = mergedMessages(
      [
        {
          id: "subagent:session:parent:child",
          role: "system",
          content: "Subagent completed",
          timestamp: "2026-03-01T09:00:00.000Z",
          timestampIsApproximate: true,
          meta: subagentMeta,
        },
      ],
      [
        {
          id: "subagent:session:parent:child",
          role: "system",
          content: "Subagent completed",
          timestamp: "2026-03-01T09:00:03.000Z",
          meta: subagentMeta,
        },
      ],
    );

    expect(merged[0]?.timestamp).toBe("2026-03-01T09:00:03.000Z");
    expect(merged[0]?.timestampIsApproximate).toBeUndefined();
  });

  test("appends unmatched current messages after loaded history", () => {
    const merged = mergedMessages(
      [
        {
          id: "assistant-1",
          role: "assistant",
          content: "History history",
          timestamp: "2026-03-01T09:00:01.000Z",
          meta: {
            kind: "assistant",
            agentRole: "build",
            isFinal: true,
          },
        },
      ],
      [
        {
          id: "assistant-2",
          role: "assistant",
          content: "Unmatched current row",
          timestamp: "2026-03-01T09:00:02.000Z",
          meta: {
            kind: "assistant",
            agentRole: "build",
            isFinal: false,
          },
        },
      ],
    );

    expect(merged.map((message) => message.id)).toEqual(["assistant-1", "assistant-2"]);
  });

  test("preserves the local system prompt header when runtime history has not emitted it yet", () => {
    const merged = mergedMessages(
      [
        {
          id: "assistant-1",
          role: "assistant",
          content: "Runtime history answer",
          timestamp: "2026-03-01T09:00:02.000Z",
          meta: {
            kind: "assistant",
            agentRole: "build",
            isFinal: true,
          },
        },
      ],
      [
        {
          id: "history:system-prompt:session-1",
          role: "system",
          content: "System prompt:\n\nBuild the task from repo rules.",
          timestamp: "2026-03-01T09:00:00.000Z",
        },
      ],
    );

    expect(merged.map((message) => message.id)).toEqual([
      "history:system-prompt:session-1",
      "assistant-1",
    ]);
  });

  test("does not duplicate the local system prompt header when runtime history provides one", () => {
    const merged = mergedMessages(
      [
        {
          id: "codex-system-prompt:session-1",
          role: "system",
          content: "System prompt:\n\nRuntime-owned prompt.",
          timestamp: "2026-03-01T09:00:00.000Z",
        },
        {
          id: "assistant-1",
          role: "assistant",
          content: "Runtime history answer",
          timestamp: "2026-03-01T09:00:02.000Z",
          meta: {
            kind: "assistant",
            agentRole: "build",
            isFinal: true,
          },
        },
      ],
      [
        {
          id: "history:system-prompt:session-1",
          role: "system",
          content: "System prompt:\n\nLocal computed prompt.",
          timestamp: "2026-03-01T09:00:00.000Z",
        },
      ],
    );

    expect(merged.map((message) => message.id)).toEqual([
      "codex-system-prompt:session-1",
      "assistant-1",
    ]);
  });

  test("keeps runtime user messages that arrived after the loaded history snapshot", () => {
    const merged = mergedMessages(
      [
        {
          id: "runtime-user-older",
          role: "user",
          content: "Earlier request",
          timestamp: "2026-03-01T09:00:00.000Z",
          meta: {
            kind: "user",
            state: "read",
            parts: [{ kind: "text", text: "Earlier request" }],
          },
        },
      ],
      [
        {
          id: "runtime-user-kickoff",
          role: "user",
          content: "Resume the builder after QA rejection",
          timestamp: "2026-03-01T09:00:05.000Z",
          meta: {
            kind: "user",
            state: "queued",
            parts: [{ kind: "text", text: "Resume the builder after QA rejection" }],
          },
        },
      ],
    );

    expect(merged.map((message) => message.id)).toEqual([
      "runtime-user-older",
      "runtime-user-kickoff",
    ]);
  });

  test("keeps the hydrated launch description while merging terminal status", () => {
    const merged = mergedMessages(
      [
        {
          id: "subagent:part:msg-200:child-a",
          role: "system",
          content: "Subagent (build): Finished A",
          timestamp: "2026-03-01T09:00:02.000Z",
          meta: {
            kind: "subagent",
            partId: "part-a-completed",
            correlationKey: "part:msg-200:child-a",
            status: "completed",
            agent: "build",
            prompt: "Inspect repo",
            description: "Finished A",
            externalSessionId: "child-a",
            startedAtMs: 100,
            endedAtMs: 300,
          },
        },
      ],
      [
        {
          id: "subagent:session:msg-200:child-a",
          role: "system",
          content: "Subagent (build): Error A",
          timestamp: "2026-03-01T09:00:03.000Z",
          meta: {
            kind: "subagent",
            partId: "session-a-error",
            correlationKey: "session:msg-200:child-a",
            status: "error",
            agent: "build",
            prompt: "Inspect repo",
            description: "Error A",
            externalSessionId: "child-a",
            startedAtMs: 95,
            endedAtMs: 320,
          },
        },
      ],
    );

    expect(merged).toHaveLength(1);
    expect(merged[0]).toMatchObject({
      id: "subagent:part:msg-200:child-a",
      role: "system",
      content: "Subagent (build): Finished A",
      meta: {
        kind: "subagent",
        correlationKey: "part:msg-200:child-a",
        status: "error",
        agent: "build",
        prompt: "Inspect repo",
        description: "Finished A",
        externalSessionId: "child-a",
        startedAtMs: 95,
        endedAtMs: 320,
      },
    });
  });

  test("absorbs a current subagent session row into only one history part row", () => {
    const merged = mergedMessages(
      [
        {
          id: "subagent:part:msg-200:child-a-1",
          role: "system",
          content: "Subagent (build): Part one",
          timestamp: "2026-03-01T09:00:02.000Z",
          meta: {
            kind: "subagent",
            partId: "part-a-1",
            correlationKey: "part:msg-200:child-a-1",
            status: "completed",
            agent: "build",
            prompt: "Inspect repo",
            description: "Part one",
            externalSessionId: "child-a",
            startedAtMs: 100,
            endedAtMs: 300,
          },
        },
        {
          id: "subagent:part:msg-200:child-a-2",
          role: "system",
          content: "Subagent (build): Part two",
          timestamp: "2026-03-01T09:00:03.000Z",
          meta: {
            kind: "subagent",
            partId: "part-a-2",
            correlationKey: "part:msg-200:child-a-2",
            status: "completed",
            agent: "build",
            prompt: "Inspect repo",
            description: "Part two",
            externalSessionId: "child-a",
            startedAtMs: 110,
            endedAtMs: 310,
          },
        },
      ],
      [
        {
          id: "subagent:session:msg-200:child-a",
          role: "system",
          content: "Subagent (build): Current session row",
          timestamp: "2026-03-01T09:00:01.000Z",
          meta: {
            kind: "subagent",
            partId: "session-a",
            correlationKey: "session:msg-200:child-a",
            status: "running",
            agent: "build",
            prompt: "Inspect repo",
            description: "Current session row",
            externalSessionId: "child-a",
            startedAtMs: 90,
          },
        },
      ],
    );

    expect(merged).toHaveLength(2);
    expect(merged.map((message) => message.id)).toEqual([
      "subagent:part:msg-200:child-a-1",
      "subagent:part:msg-200:child-a-2",
    ]);
    expect(merged.every((message) => message.meta?.kind === "subagent")).toBe(true);
    expect(merged[0]?.meta?.kind === "subagent" ? merged[0].meta.startedAtMs : null).toBe(90);
    expect(merged[1]?.meta?.kind === "subagent" ? merged[1].meta.startedAtMs : null).toBe(110);
  });

  test("bridges a unique current session-scoped subagent row only once", () => {
    const merged = mergedMessages(
      [
        {
          id: "subagent:part:msg-200:child-a-1",
          role: "system",
          content: "Subagent (build): Part one",
          timestamp: "2026-03-01T09:00:02.000Z",
          meta: {
            kind: "subagent",
            partId: "part-a-1",
            correlationKey: "part:msg-200:child-a-1",
            status: "completed",
            agent: "build",
            prompt: "Inspect repo",
            description: "Part one",
            startedAtMs: 100,
            endedAtMs: 300,
          },
        },
        {
          id: "subagent:part:msg-200:child-a-2",
          role: "system",
          content: "Subagent (build): Part two",
          timestamp: "2026-03-01T09:00:03.000Z",
          meta: {
            kind: "subagent",
            partId: "part-a-2",
            correlationKey: "part:msg-200:child-a-2",
            status: "completed",
            agent: "build",
            prompt: "Inspect repo",
            description: "Part two",
            startedAtMs: 110,
            endedAtMs: 310,
          },
        },
      ],
      [
        {
          id: "subagent:session:msg-200:child-a",
          role: "system",
          content: "Subagent (build): Current session row",
          timestamp: "2026-03-01T09:00:01.000Z",
          meta: {
            kind: "subagent",
            partId: "session-a",
            correlationKey: "session:msg-200:child-a",
            status: "running",
            agent: "build",
            prompt: "Inspect repo",
            description: "Current session row",
            externalSessionId: "child-a",
            startedAtMs: 90,
          },
        },
      ],
    );

    expect(merged).toHaveLength(2);
    expect(merged[0]?.meta?.kind === "subagent" ? merged[0].meta.externalSessionId : null).toBe(
      "child-a",
    );
    expect(
      merged[1]?.meta?.kind === "subagent" ? merged[1].meta.externalSessionId : null,
    ).toBeUndefined();
    expect(merged[0]?.meta?.kind === "subagent" ? merged[0].meta.startedAtMs : null).toBe(90);
    expect(merged[1]?.meta?.kind === "subagent" ? merged[1].meta.startedAtMs : null).toBe(110);
  });

  test("absorbs a matching current tool row only once", () => {
    const merged = mergedMessages(
      [
        {
          id: "tool:assistant-1:history-tool-a",
          role: "tool",
          content: "History running A",
          timestamp: "2026-03-01T09:00:02.000Z",
          meta: {
            kind: "tool",
            partId: "tool-part-1",
            callId: "",
            tool: "bash",
            toolType: "generic" as const,
            status: "running",
          },
        },
        {
          id: "tool:assistant-1:history-tool-b",
          role: "tool",
          content: "History running B",
          timestamp: "2026-03-01T09:00:03.000Z",
          meta: {
            kind: "tool",
            partId: "tool-part-1",
            callId: "",
            tool: "bash",
            toolType: "generic" as const,
            status: "running",
          },
        },
      ],
      [
        {
          id: "tool:assistant-1:current-tool",
          role: "tool",
          content: "Current completed output",
          timestamp: "2026-03-01T09:00:04.000Z",
          meta: {
            kind: "tool",
            partId: "tool-part-1",
            callId: "",
            tool: "bash",
            toolType: "generic" as const,
            status: "completed",
            output: "done",
          },
        },
      ],
    );

    expect(merged).toHaveLength(2);
    expect(merged[0]).toMatchObject({
      id: "tool:assistant-1:tool-part-1",
      content: "Current completed output",
      meta: { kind: "tool", status: "completed", output: "done" },
    });
    expect(merged[1]).toMatchObject({
      id: "tool:assistant-1:history-tool-b",
      content: "History running B",
      meta: { kind: "tool", status: "running" },
    });
  });

  test("keeps history terminal subagent status and description over stale current state", () => {
    const merged = mergedMessages(
      [
        {
          id: "subagent:part:msg-200:child-a",
          role: "system",
          content: "Subagent (build): Failed A",
          timestamp: "2026-03-01T09:00:03.000Z",
          meta: {
            kind: "subagent",
            partId: "part-a-error",
            correlationKey: "part:msg-200:child-a",
            status: "error",
            agent: "build",
            prompt: "Inspect repo",
            description: "Failed A",
            externalSessionId: "child-a",
            startedAtMs: 100,
            endedAtMs: 300,
          },
        },
      ],
      [
        {
          id: "subagent:session:msg-200:child-a",
          role: "system",
          content: "Subagent (build): Still running A",
          timestamp: "2026-03-01T09:00:02.000Z",
          meta: {
            kind: "subagent",
            partId: "session-a-running",
            correlationKey: "session:msg-200:child-a",
            status: "running",
            agent: "build",
            prompt: "Inspect repo",
            description: "Still running A",
            externalSessionId: "child-a",
            startedAtMs: 95,
          },
        },
      ],
    );

    expect(merged).toHaveLength(1);
    expect(merged[0]).toMatchObject({
      content: "Subagent (build): Failed A",
      meta: {
        kind: "subagent",
        status: "error",
        description: "Failed A",
        startedAtMs: 95,
        endedAtMs: 300,
      },
    });
  });

  test("updates current user messages from loaded history by runtime id", () => {
    const merged = mergedMessages(
      [
        {
          id: "runtime-user-queued",
          role: "user",
          content: "Resume the builder after QA rejection",
          timestamp: "2026-03-01T09:00:02.000Z",
          meta: {
            kind: "user",
            state: "read",
            parts: [{ kind: "text", text: "Resume the builder after QA rejection" }],
          },
        },
      ],
      [
        {
          id: "runtime-user-queued",
          role: "user",
          content: "Resume the builder after QA rejection",
          timestamp: "2026-03-01T09:00:01.000Z",
          meta: {
            kind: "user",
            state: "queued",
            providerId: "openai",
            modelId: "gpt-5",
            parts: [{ kind: "text", text: "Resume the builder after QA rejection" }],
          },
        },
      ],
    );

    expect(merged).toHaveLength(1);
    expect(merged[0]).toEqual(
      expect.objectContaining({
        id: "runtime-user-queued",
        role: "user",
        content: "Resume the builder after QA rejection",
        meta: {
          kind: "user",
          state: "read",
          providerId: "openai",
          modelId: "gpt-5",
          parts: [{ kind: "text", text: "Resume the builder after QA rejection" }],
        },
      }),
    );
  });

  test("keeps live user message content when history catches up with the same runtime id", () => {
    const merged = mergedMessages(
      [
        {
          id: "runtime-user-queued",
          role: "user",
          content: "",
          timestamp: "2026-03-01T09:00:02.000Z",
          meta: {
            kind: "user",
            state: "read",
          },
        },
      ],
      [
        {
          id: "runtime-user-queued",
          role: "user",
          content: "Resume the builder after QA rejection",
          timestamp: "2026-03-01T09:00:01.000Z",
          meta: {
            kind: "user",
            state: "queued",
            providerId: "openai",
            modelId: "gpt-5",
            parts: [{ kind: "text", text: "Resume the builder after QA rejection" }],
          },
        },
      ],
    );

    expect(merged).toHaveLength(1);
    expect(merged[0]).toEqual(
      expect.objectContaining({
        id: "runtime-user-queued",
        role: "user",
        content: "Resume the builder after QA rejection",
        timestamp: "2026-03-01T09:00:01.000Z",
        meta: {
          kind: "user",
          state: "read",
          providerId: "openai",
          modelId: "gpt-5",
          parts: [{ kind: "text", text: "Resume the builder after QA rejection" }],
        },
      }),
    );
  });

  test("reconciles a local accepted user send when history confirms it with a nearby timestamp", () => {
    const merged = mergedMessages(
      [
        {
          id: "runtime-user-confirmed",
          role: "user",
          content: "Hi",
          timestamp: "2026-03-01T09:00:01.000Z",
          meta: {
            kind: "user",
            state: "read",
            parts: [{ kind: "text", text: "Hi" }],
          },
        },
      ],
      [
        {
          id: "codex-user-1772355601123-1",
          role: "user",
          content: "Hi",
          timestamp: "2026-03-01T09:00:01.123Z",
          meta: {
            kind: "user",
            state: "read",
            parts: [{ kind: "text", text: "Hi" }],
          },
        },
      ],
    );

    expect(merged).toHaveLength(1);
    expect(merged[0]).toEqual(
      expect.objectContaining({
        id: "codex-user-1772355601123-1",
        role: "user",
        content: "Hi",
        timestamp: "2026-03-01T09:00:01.123Z",
      }),
    );
  });

  test("reconciles a local accepted user send when history confirms it after an approval delay", () => {
    const merged = mergedMessages(
      [
        {
          id: "runtime-user-confirmed",
          role: "user",
          content: "Check network with curl",
          timestamp: "2026-03-01T09:00:06.000Z",
          meta: {
            kind: "user",
            state: "read",
            parts: [{ kind: "text", text: "Check network with curl" }],
          },
        },
      ],
      [
        {
          id: "codex-user-1772355601123-1",
          role: "user",
          content: "Check network with curl",
          timestamp: "2026-03-01T09:00:01.123Z",
          meta: {
            kind: "user",
            state: "read",
            parts: [{ kind: "text", text: "Check network with curl" }],
          },
        },
      ],
    );

    expect(merged).toHaveLength(1);
    expect(merged[0]).toEqual(
      expect.objectContaining({
        id: "codex-user-1772355601123-1",
        role: "user",
        content: "Check network with curl",
        timestamp: "2026-03-01T09:00:01.123Z",
      }),
    );
  });

  test("matches the nearest local accepted user send when repeated text exists", () => {
    const merged = mergedMessages(
      [
        {
          id: "runtime-user-confirmed",
          role: "user",
          content: "ok",
          timestamp: "2026-03-01T09:00:00.000Z",
          meta: {
            kind: "user",
            state: "read",
            parts: [{ kind: "text", text: "ok" }],
          },
        },
      ],
      [
        {
          id: "codex-user-1772355600120-1",
          role: "user",
          content: "ok",
          timestamp: "2026-03-01T09:00:00.120Z",
          meta: {
            kind: "user",
            state: "read",
            parts: [{ kind: "text", text: "ok" }],
          },
        },
        {
          id: "codex-user-1772355600900-1",
          role: "user",
          content: "ok",
          timestamp: "2026-03-01T09:00:00.900Z",
          meta: {
            kind: "user",
            state: "read",
            parts: [{ kind: "text", text: "ok" }],
          },
        },
      ],
    );

    expect(merged.map((message) => message.id)).toEqual([
      "codex-user-1772355600120-1",
      "codex-user-1772355600900-1",
    ]);
  });

  test("matches repeated image messages by attachment identity", () => {
    const merged = mergedMessages(
      [
        imageUserMessage({
          id: "runtime-user-image-a",
          image: "a",
          timestamp: "2026-03-01T09:00:00.100Z",
          providerId: "history-image-a",
        }),
        imageUserMessage({
          id: "runtime-user-image-b",
          image: "b",
          timestamp: "2026-03-01T09:00:00.900Z",
          providerId: "history-image-b",
        }),
      ],
      [
        imageUserMessage({
          id: "codex-user-image-a",
          image: "a",
          timestamp: "2026-03-01T09:00:00.900Z",
        }),
        imageUserMessage({
          id: "codex-user-image-b",
          image: "b",
          timestamp: "2026-03-01T09:00:00.100Z",
        }),
      ],
    );

    expect(
      merged.map((message) => ({
        id: message.id,
        providerId: message.meta?.kind === "user" ? message.meta.providerId : undefined,
        path:
          message.meta?.kind === "user" && message.meta.parts?.[1]?.kind === "attachment"
            ? message.meta.parts[1].attachment.path
            : undefined,
      })),
    ).toEqual([
      {
        id: "codex-user-image-a",
        providerId: "history-image-a",
        path: "/tmp/image-a.png",
      },
      {
        id: "codex-user-image-b",
        providerId: "history-image-b",
        path: "/tmp/image-b.png",
      },
    ]);
  });

  test("keeps different runtime user message ids distinct even when text matches", () => {
    const merged = mergedMessages(
      [
        {
          id: "runtime-user-older",
          role: "user",
          content: "ok",
          timestamp: "2026-03-01T09:00:00.000Z",
          meta: {
            kind: "user",
            state: "read",
            parts: [{ kind: "text", text: "ok" }],
          },
        },
      ],
      [
        {
          id: "runtime-user-newer",
          role: "user",
          content: "ok",
          timestamp: "2026-03-01T09:00:05.000Z",
          meta: {
            kind: "user",
            state: "queued",
            parts: [{ kind: "text", text: "ok" }],
          },
        },
      ],
    );

    expect(merged.map((message) => message.id)).toEqual([
      "runtime-user-older",
      "runtime-user-newer",
    ]);
  });

  test("keeps an undated current message after the newest loaded message", () => {
    const merged = mergedMessages(
      [
        {
          id: "assistant-1",
          role: "assistant",
          content: "History history",
          timestamp: "2026-03-01T09:00:01.000Z",
          meta: { kind: "assistant", agentRole: "build", isFinal: true },
        },
        {
          id: "assistant-2",
          role: "assistant",
          content: "History newer",
          timestamp: "2026-03-01T09:00:03.000Z",
          meta: { kind: "assistant", agentRole: "build", isFinal: true },
        },
      ],
      [
        {
          id: "assistant-3",
          role: "assistant",
          content: "Unmatched current row",
          timestamp: "2026-03-01T09:00:02.000Z",
          meta: { kind: "assistant", agentRole: "build", isFinal: false },
        },
        {
          id: "assistant-undated",
          role: "assistant",
          content: "Current row without a timestamp",
          timestamp: "not-a-timestamp",
          meta: { kind: "assistant", agentRole: "build", isFinal: false },
        },
      ],
    );

    expect(merged.map((message) => message.id)).toEqual([
      "assistant-1",
      "assistant-3",
      "assistant-2",
      "assistant-undated",
    ]);
  });

  test("keeps an undated current message after merged rows without usable timestamps", () => {
    const merged = mergedMessages(
      [
        {
          id: "loaded-undated",
          role: "assistant",
          content: "Loaded without a usable timestamp",
          timestamp: "not-a-timestamp",
          meta: { kind: "assistant", agentRole: "build", isFinal: true },
        },
      ],
      [
        {
          id: "current-undated",
          role: "assistant",
          content: "Current without a usable timestamp",
          timestamp: "also-not-a-timestamp",
          meta: { kind: "assistant", agentRole: "build", isFinal: false },
        },
        {
          id: "current-dated",
          role: "assistant",
          content: "Current dated",
          timestamp: "2026-03-01T09:00:05.000Z",
          meta: { kind: "assistant", agentRole: "build", isFinal: false },
        },
      ],
    );

    expect(merged.map((message) => message.id)).toEqual([
      "loaded-undated",
      "current-undated",
      "current-dated",
    ]);
  });

  test("merges a long transcript without superlinear work", () => {
    // Regression guard for the Agent Studio tab-switch freeze. The merge used to
    // rescan the current transcript for every loaded message and splice the
    // merged list for every unmatched message, so the work grew with the loaded
    // size times the current size. The guard counts reads of the input message
    // fields instead of wall-clock time: the count is deterministic, so a busy
    // parallel test worker cannot fail it, while superlinear work cannot pass it.
    const baseMs = Date.parse("2026-09-21T10:00:00.000Z");
    const buildTranscript = (
      count: number,
      indexOffset: number,
      subagentIdPrefix: string,
    ): AgentChatMessage[] =>
      Array.from({ length: count }, (_value, index) => {
        const absoluteIndex = indexOffset + index;
        const timestamp = new Date(baseMs + absoluteIndex * 1000).toISOString();
        const kind = absoluteIndex % 5;
        if (kind === 0) {
          return {
            id: `user-${absoluteIndex}`,
            role: "user",
            content: `user message ${absoluteIndex}`,
            timestamp,
            meta: { kind: "user", state: "read" },
          } satisfies AgentChatMessage;
        }
        if (kind === 1) {
          return {
            id: `assistant-${absoluteIndex}`,
            role: "assistant",
            content: `assistant message ${absoluteIndex}`,
            timestamp,
            meta: { kind: "assistant", isFinal: true },
          } satisfies AgentChatMessage;
        }
        if (kind === 4) {
          return {
            id: `${subagentIdPrefix}subagent-${absoluteIndex}`,
            role: "system",
            content: `Subagent (build): task ${absoluteIndex}`,
            timestamp,
            meta: {
              kind: "subagent",
              partId: `subagent-part-${absoluteIndex}`,
              correlationKey: `session:turn-${absoluteIndex}`,
              externalSessionId: `subagent-session-${absoluteIndex}`,
              agent: "build",
              prompt: `task ${absoluteIndex}`,
              status: "completed",
            },
          } satisfies AgentChatMessage;
        }
        return {
          id: `tool:turn-${absoluteIndex}:call-${absoluteIndex}`,
          role: "tool",
          content: "",
          timestamp,
          meta: {
            kind: "tool",
            partId: `part-${absoluteIndex}`,
            callId: `call-${absoluteIndex}`,
            tool: "bash",
            toolType: "generic" as const,
            status: "completed",
            output: `tool output ${absoluteIndex}`,
          },
        } satisfies AgentChatMessage;
      });

    const countMessageFieldReads = (loadedCount: number, currentCount: number): number => {
      const overlap = Math.floor(loadedCount / 4);
      const reads = { count: 0 };
      const countedMessages = (messages: AgentChatMessage[]): AgentChatMessage[] =>
        messages.map(
          (message) =>
            new Proxy(message, {
              get(target, property) {
                reads.count += 1;
                // SAFETY: the trap forwards every read to the wrapped message.
                return target[property as keyof AgentChatMessage];
              },
            }),
        );
      const currentMessages = countedMessages(buildTranscript(currentCount, 0, "current-"));
      const loadedMessages = countedMessages(
        buildTranscript(loadedCount, currentCount - overlap, "loaded-"),
      );
      const merged = mergedMessageState(loadedMessages, currentMessages);
      // The loaded history overlaps the newest current messages, so the merge
      // absorbs the overlap into the loaded rows.
      expect(merged.items).toHaveLength(loadedCount + currentCount - overlap);
      return reads.count;
    };

    const smallReads = countMessageFieldReads(160, 1_600);
    const largeReads = countMessageFieldReads(640, 6_400);
    expect(largeReads).toBeLessThan(smallReads * 8);
  });

  test("preserves recovered computer_use screenshots across repeated compact refreshes with short output", () => {
    const liveRow: AgentChatMessage = {
      id: "tool:m-1:cua-1",
      role: "tool",
      content: "",
      timestamp: "2026-12-20T08:00:00.000Z",
      meta: {
        kind: "tool",
        partId: "cua-1",
        callId: "cua-1",
        tool: "computer_use",
        toolType: "computer_use",
        status: "completed",
        output: "done",
        computerUse: {
          action: "Click save",
          images: [{ mimeType: "image/png", dataBase64: "AAAA" }],
        },
      },
    };
    const compactRow: AgentChatMessage = {
      id: "tool:m-1:cua-1",
      role: "tool",
      content: "",
      timestamp: "2026-12-20T08:00:00.000Z",
      meta: {
        kind: "tool",
        partId: "cua-1",
        callId: "cua-1",
        tool: "computer_use",
        toolType: "computer_use",
        status: "completed",
        output: "done",
        detailsOmitted: { output: true },
        computerUse: {
          action: "Click save",
          omittedImages: [{ mimeType: "image/png" }],
        },
      },
    };

    const afterFirstRefresh = mergedMessages([compactRow], [liveRow]);
    const afterSecondRefresh = mergedMessages([compactRow], afterFirstRefresh);
    expect(afterSecondRefresh).toHaveLength(1);
    expect(afterSecondRefresh[0]?.meta).toMatchObject({
      kind: "tool",
      detailsOmitted: { output: true },
      computerUse: {
        action: "Click save",
        images: [{ mimeType: "image/png", dataBase64: "AAAA" }],
      },
    });
  });

  test("preserves live resultContent images and deferred image flags when compact refresh omits text output", () => {
    const compactSearchRow: AgentChatMessage = {
      id: "tool:m-1:search-1",
      role: "tool",
      content: "",
      timestamp: "2026-12-20T08:00:00.000Z",
      meta: {
        kind: "tool",
        partId: "search-1",
        callId: "search-1",
        tool: "search",
        toolType: "search",
        status: "completed",
        detailsOmitted: { output: true },
        resultContent: [{ kind: "file", file: { mime: "image/png", name: "shot.png" } }],
      },
    };
    const liveWithInlineImage: AgentChatMessage = {
      id: "tool:m-1:search-1",
      role: "tool",
      content: "",
      timestamp: "2026-12-20T08:00:00.000Z",
      meta: {
        kind: "tool",
        partId: "search-1",
        callId: "search-1",
        tool: "search",
        toolType: "search",
        status: "completed",
        output: "Found 1 screenshot",
        resultContent: [
          {
            kind: "file",
            file: {
              mime: "image/png",
              name: "shot.png",
              uri: "data:image/png;base64,AAAA",
            },
          },
        ],
      },
    };

    const mergedWithLiveImage = mergedMessages([compactSearchRow], [liveWithInlineImage]);
    expect(mergedWithLiveImage).toHaveLength(1);
    const liveMeta = mergedWithLiveImage[0]?.meta;
    expect(liveMeta?.kind).toBe("tool");
    if (liveMeta?.kind === "tool") {
      expect(liveMeta.output).toBe("Found 1 screenshot");
      expect(liveMeta.detailsOmitted).toBeUndefined();
      expect(extractToolCallImages(liveMeta)).toEqual([
        {
          kind: "data_uri",
          id: "tool-img:search-1:0",
          uri: "data:image/png;base64,AAAA",
          mediaType: "image/png",
          name: "shot.png",
        },
      ]);
    }

    // If the live row lacked resultContent bytes, keep detailsOmitted.output so deferred loading works.
    const liveTextOnly: AgentChatMessage = {
      ...liveWithInlineImage,
      meta: {
        kind: "tool",
        partId: "search-1",
        callId: "search-1",
        tool: "search",
        toolType: "search",
        status: "completed",
        output: "Found 1 screenshot",
      },
    };
    const mergedTextOnly = mergedMessages([compactSearchRow], [liveTextOnly]);
    expect(mergedTextOnly).toHaveLength(1);
    const textOnlyMeta = mergedTextOnly[0]?.meta;
    expect(textOnlyMeta?.kind).toBe("tool");
    if (textOnlyMeta?.kind === "tool") {
      expect(textOnlyMeta.detailsOmitted).toEqual({ output: true });
      const images = extractToolCallImages(textOnlyMeta);
      expect(images).toHaveLength(1);
      expect(images[0]?.kind).toBe("deferred_tool_image");
    }
  });
});
