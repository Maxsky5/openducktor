import { describe, expect, spyOn, test } from "bun:test";
import { CLAUDE_RUNTIME_DESCRIPTOR } from "@openducktor/contracts";
import type { AgentSessionHistoryMessage } from "@openducktor/core";
import { canResumeInterruptedTurn } from "@openducktor/frontend-core/lib/agent-session-interrupted-turn";
import {
  createSessionMessagesFixture,
  findSessionMessageForTest,
  sessionMessageAt,
} from "@openducktor/frontend-core/test-support/session-message-test-helpers";
import type { AgentChatMessage } from "@openducktor/frontend-core/types/agent-orchestrator";
import { createAgentSessionFixture } from "@/test-utils/shared-test-fixtures";
import { getToolDuration } from "@openducktor/frontend-core/sessions/messages/tool-duration";
import { buildAgentChatTranscriptModel } from "@openducktor/frontend-core/sessions/transcript/agent-chat-transcript-model";
import { getAssistantFooterData } from "@openducktor/frontend-core/sessions/messages/message-formatting";
import { historyToChatMessages } from "@openducktor/frontend-core/sessions/agent-orchestrator/support/session-history-chat-messages";
import { applyLoadedSessionHistory } from "@openducktor/frontend-core/sessions/agent-orchestrator/support/session-history-page-messages";
import { createSessionMessagesState } from "@openducktor/frontend-core/sessions/agent-orchestrator/support/messages";

const historyOwner = (messages: readonly AgentChatMessage[]) => ({
  externalSessionId: "external-1",
  messages: createSessionMessagesFixture("external-1", messages),
});

test("an unchanged history read keeps message objects and the transcript revision", () => {
  const history: AgentSessionHistoryMessage[] = [
    {
      messageId: "answer",
      role: "assistant",
      text: "Done",
      parts: [],
      timestamp: "2026-10-05T08:00:00.000Z",
    },
  ];
  const current = applyLoadedSessionHistory(createAgentSessionFixture(), history);
  const refreshed = applyLoadedSessionHistory(current, structuredClone(history), current.messages);
  expect(refreshed.messages).toBe(current.messages);
  expect(refreshed.messages.items[0]).toBe(current.messages.items[0]);
  expect(refreshed.messages.version).toBe(current.messages.version);
});

test("history without execution timing keeps the known live tool duration", () => {
  const history: AgentSessionHistoryMessage[] = [
    {
      messageId: "answer",
      role: "assistant",
      text: "",
      timestamp: "2026-10-05T08:00:02.000Z",
      parts: [
        {
          kind: "tool",
          messageId: "answer",
          partId: "tool",
          callId: "call",
          tool: "Bash",
          toolType: "bash",
          status: "completed",
          input: { command: "bun run lint" },
          output: "ok",
          startedAtMs: 1000,
          endedAtMs: 2200,
        },
      ],
    },
  ];
  const current = applyLoadedSessionHistory(createAgentSessionFixture(), history);
  const withoutTiming = structuredClone(history);
  const part = withoutTiming[0]?.parts[0];
  if (part?.kind !== "tool") throw new Error("Expected a tool fixture");
  delete part.startedAtMs;
  delete part.endedAtMs;
  const refreshed = applyLoadedSessionHistory(current, withoutTiming, current.messages);
  const tool = refreshed.messages.items[0];
  if (tool?.meta?.kind !== "tool") throw new Error("Expected a tool message");
  expect(getToolDuration(tool.meta, tool.timestamp)).toBe(1200);
  expect(refreshed.messages).toBe(current.messages);
});

test("a delayed history read keeps a tool result received after the read started", () => {
  const initial = createAgentSessionFixture({ messages: [] });
  const timestamp = "2026-10-05T08:00:02.000Z";
  const live = {
    ...initial,
    messages: createSessionMessagesState(initial.externalSessionId, [
      {
        id: "tool:answer:call",
        role: "tool",
        content: "Permission denied",
        timestamp,
        meta: {
          kind: "tool",
          partId: "tool",
          callId: "call",
          tool: "Bash",
          toolType: "bash",
          status: "error",
          error: "Permission denied",
          startedAtMs: 1000,
          endedAtMs: 2200,
        },
      },
    ]),
  };
  const refreshed = applyLoadedSessionHistory(
    live,
    [
      {
        messageId: "answer",
        role: "assistant",
        text: "",
        timestamp,
        parts: [
          {
            kind: "tool",
            messageId: "answer",
            partId: "tool",
            callId: "call",
            tool: "Bash",
            toolType: "bash",
            status: "completed",
            output: "Old output",
          },
        ],
      },
    ],
    initial.messages,
  );
  expect(refreshed.messages).toBe(live.messages);
});

test("a delayed history read does not restore an answered background question", () => {
  const request = {
    requestId: "question-1",
    blocking: false,
    questions: [
      {
        header: "Scope",
        question: "Which files?",
        options: [{ label: "Frontend", description: "Only UI" }],
      },
    ],
  };
  const initial = createAgentSessionFixture({
    livePresence: "absent",
    pendingQuestions: [request],
  });
  const live = { ...initial, pendingQuestions: [] };
  const refreshed = applyLoadedSessionHistory(
    live,
    [
      {
        messageId: "question-1",
        role: "assistant",
        text: "Which files?",
        parts: [],
        timestamp: "2026-10-05T08:00:00.000Z",
        questionRequest: request,
      },
    ],
    initial.messages,
    initial.pendingQuestions,
  );
  expect(refreshed.pendingQuestions).toEqual([]);
});

test("a delayed history read does not restore any part of a retracted response", () => {
  const initial = createAgentSessionFixture({
    messages: [
      {
        id: "text:answer:text",
        role: "assistant",
        content: "Draft",
        timestamp: "2026-10-05T08:00:00.000Z",
        meta: { kind: "assistant", sourceMessageId: "answer", partId: "text", isFinal: false },
      },
    ],
  });
  const live = { ...initial, messages: createSessionMessagesState(initial.externalSessionId, []) };
  const refreshed = applyLoadedSessionHistory(
    live,
    [
      {
        messageId: "answer",
        role: "assistant",
        text: "Draft",
        timestamp: "2026-10-05T08:00:00.000Z",
        parts: [
          {
            kind: "tool",
            messageId: "answer",
            partId: "tool",
            callId: "call",
            tool: "Bash",
            toolType: "bash",
            status: "completed",
            output: "Old output",
          },
        ],
      },
    ],
    initial.messages,
  );
  expect(refreshed.messages.items).toEqual([]);
});

describe("agent-orchestrator/support/session-history-chat-messages", () => {
  test("hides a question source row and keeps normal assistant text", () => {
    const pendingQuestion = {
      requestId: "question-1",
      blocking: false,
      questions: [
        {
          header: "Environment",
          question: "Which environment?",
          options: [
            { label: "Staging", description: "Staging" },
            { label: "Production", description: "Production" },
          ],
        },
      ],
    };
    const messages = historyToChatMessages(
      [
        {
          role: "assistant",
          messageId: "question-1",
          timestamp: "2026-09-19T10:00:00.000Z",
          text: "Which environment?",
          parts: [],
          questionRequest: pendingQuestion,
        },
        {
          role: "assistant",
          messageId: "question-2",
          timestamp: "2026-09-19T10:01:00.000Z",
          text: "Readable fallback question",
          parts: [],
        },
      ],
      { role: "build" },
    );

    expect(messages).toMatchObject([
      { id: "question-2", role: "assistant", content: "Readable fallback question" },
    ]);
  });

  test("maps empty history to empty chat messages", () => {
    const messages = historyToChatMessages([], {
      role: "build",
    });
    expect(messages).toEqual([]);
  });

  test("preserves approximate timestamp metadata on hydrated tool messages", () => {
    const messages = historyToChatMessages(
      [
        {
          messageId: "hydrated-tool",
          role: "assistant",
          timestamp: "2026-07-10T20:33:01.000Z",
          timestampIsApproximate: true,
          text: "",
          parts: [
            {
              kind: "tool",
              messageId: "hydrated-tool",
              partId: "hydrated-tool-part",
              callId: "hydrated-tool-call",
              tool: "search",
              toolType: "search",
              status: "completed",
            },
          ],
        },
      ],
      { role: "build" },
    );

    expect(messages).toEqual([
      expect.objectContaining({
        id: "tool:hydrated-tool:hydrated-tool-call",
        timestampIsApproximate: true,
      }),
    ]);
  });

  test("keeps a final assistant message without content so the turn stays terminal", () => {
    const messages = historyToChatMessages(
      [
        {
          messageId: "tool-only-turn",
          role: "assistant",
          timestamp: "2026-09-11T12:00:00.000Z",
          text: "",
          parts: [
            {
              kind: "tool",
              messageId: "tool-only-turn",
              partId: "p-tool",
              callId: "c-tool",
              tool: "bash",
              toolType: "bash",
              status: "completed",
            },
            {
              kind: "step",
              messageId: "tool-only-turn",
              partId: "p-step-finish",
              phase: "finish",
              reason: "stop",
            },
          ],
        },
      ],
      { role: "build" },
    );

    const assistantMessage = messages.find((message) => message.role === "assistant");
    expect(assistantMessage).toMatchObject({
      content: "",
      meta: expect.objectContaining({ kind: "assistant", isFinal: true }),
    });
    expect(messages.some((message) => message.role === "tool")).toBe(true);
  });

  test("maps the computer use action from hydrated tool parts", () => {
    const computerUse = {
      action: "Click the button",
      code: "await tab.click()",
      images: [{ mimeType: "image/png", dataBase64: "AAAA" }],
    };
    const messages = historyToChatMessages(
      [
        {
          messageId: "cua-history",
          role: "assistant",
          timestamp: "2026-09-11T12:00:00.000Z",
          text: "",
          parts: [
            {
              kind: "tool",
              messageId: "cua-history",
              partId: "cua-part",
              callId: "cua-call",
              tool: "cua_repl.js",
              toolType: "computer_use",
              status: "completed",
              computerUse,
            },
          ],
        },
      ],
      { role: "build" },
    );

    expect(messages).toEqual([
      expect.objectContaining({
        id: "tool:cua-history:cua-call",
        meta: expect.objectContaining({
          kind: "tool",
          toolType: "computer_use",
          computerUse,
        }),
      }),
    ]);
  });

  test("maps compacted session history notices to chat notice messages", () => {
    const messages = historyToChatMessages(
      [
        {
          messageId: "compact-1",
          role: "system",
          timestamp: "2026-05-18T21:00:00.000Z",
          text: "## Summary",
          notice: {
            tone: "info",
            reason: "session_compacted",
            title: "Compacted",
            summary: "## Summary",
          },
          parts: [],
        },
      ],
      {
        role: "build",
      },
    );

    expect(messages).toEqual([
      {
        id: "compact-1",
        role: "system",
        content: "## Summary",
        timestamp: "2026-05-18T21:00:00.000Z",
        meta: {
          kind: "session_notice",
          tone: "info",
          reason: "session_compacted",
          title: "Compacted",
          summary: "## Summary",
        },
      },
    ]);
  });

  test("maps hydrated session errors to chat notice messages", () => {
    const messages = historyToChatMessages(
      [
        {
          messageId: "result-error-1",
          role: "system",
          timestamp: "2026-06-26T11:03:16.287Z",
          text: "Permission denied for Bash.",
          notice: {
            tone: "error",
            reason: "session_error",
            title: "Error",
          },
          parts: [],
        },
      ],
      { role: "build" },
    );

    expect(messages).toEqual([
      {
        id: "result-error-1",
        role: "system",
        content: "Permission denied for Bash.",
        timestamp: "2026-06-26T11:03:16.287Z",
        meta: {
          kind: "session_notice",
          tone: "error",
          reason: "session_error",
          title: "Error",
        },
      },
    ]);
  });

  test("maps fork boundaries to transient transcript notice metadata", () => {
    const messages = historyToChatMessages(
      [
        {
          messageId: "fork-boundary-1",
          role: "system",
          timestamp: "2026-07-10T10:00:00.000Z",
          text: "Session forked here",
          notice: {
            tone: "info",
            reason: "session_forked",
            title: "Session forked here",
            parentExternalSessionId: "parent-thread",
          },
          parts: [],
        },
      ],
      { role: null },
    );

    expect(messages).toEqual([
      {
        id: "fork-boundary-1",
        role: "system",
        content: "Session forked here",
        timestamp: "2026-07-10T10:00:00.000Z",
        meta: {
          kind: "session_notice",
          tone: "info",
          reason: "session_forked",
          title: "Session forked here",
          parentExternalSessionId: "parent-thread",
        },
      },
    ]);
  });

  test("maps history parts into chat timeline entries", () => {
    const messages = historyToChatMessages(
      [
        {
          messageId: "m-user",
          role: "user",
          state: "read",
          timestamp: "2026-02-22T08:00:00.000Z",
          text: "Please implement this",
          displayParts: [
            {
              kind: "text",
              text: "Please implement this",
            },
          ],
          model: {
            providerId: "openai",
            modelId: "gpt-5",
            profileId: "Ares",
            variant: "high",
          },
          parts: [
            {
              kind: "text",
              messageId: "m-user",
              partId: "p-user",
              text: "Please implement this",
              synthetic: false,
              completed: true,
            },
          ],
        },
        {
          messageId: "m-assistant",
          role: "assistant",
          timestamp: "2026-02-22T08:00:02.000Z",
          text: "Done",
          totalTokens: 123,
          contextWindow: 1_000,
          model: {
            providerId: "anthropic",
            modelId: "claude-3-7-sonnet",
            profileId: "Hephaestus",
            variant: "max",
          },
          parts: [
            {
              kind: "reasoning",
              messageId: "m-assistant",
              partId: "p-thinking",
              text: "Thinking",
              completed: true,
            },
            {
              kind: "tool",
              messageId: "m-assistant",
              partId: "p-tool",
              callId: "call-1",
              tool: "todowrite",
              toolType: "generic" as const,
              status: "completed",
              input: { key: "value" },
              output: '{"ok":true}',
              startedAtMs: 100,
              endedAtMs: 200,
            },
            {
              kind: "subagent",
              messageId: "m-assistant",
              partId: "p-subtask",
              correlationKey: "spawn:m-assistant:build:Implement:Did work",
              status: "completed",
              agent: "build",
              prompt: "Implement",
              description: "Did work",
              externalSessionId: "session-child-1",
              startedAtMs: 300,
              endedAtMs: 450,
            },
            {
              kind: "step",
              messageId: "m-assistant",
              partId: "p-step-finish",
              phase: "finish",
              reason: "stop",
            },
          ],
        },
      ],
      {
        role: "build",
      },
    );

    const thinking = messages.find((entry) => entry.role === "thinking");
    const tool = messages.find((entry) => entry.role === "tool");
    expect(thinking?.id).toBe("thinking:m-assistant:p-thinking");
    expect(tool?.id).toBe("tool:m-assistant:call-1");
    expect(
      messages.some(
        (entry) => entry.role === "system" && entry.content.includes("Subagent (build)"),
      ),
    ).toBe(true);

    const subagent = messages.find(
      (entry) => entry.role === "system" && entry.meta?.kind === "subagent",
    );
    if (subagent?.meta?.kind !== "subagent") {
      throw new Error("Expected subagent message with subagent meta");
    }
    expect(subagent.meta.status).toBe("completed");
    expect(subagent.meta.externalSessionId).toBe("session-child-1");
    expect(subagent.meta.correlationKey).toBe("spawn:m-assistant:build:Implement:Did work");

    const assistant = messages.find(
      (entry) => entry.role === "assistant" && entry.content === "Done",
    );
    if (assistant?.meta?.kind !== "assistant") {
      throw new Error("Expected assistant message with assistant meta");
    }
    expect(assistant.meta.agentRole).toBe("build");
    expect(assistant.meta.isFinal).toBe(true);
    expect(assistant.meta.totalTokens).toBe(123);
    expect(assistant.meta.contextWindow).toBe(1_000);
    expect(assistant.meta.providerId).toBe("anthropic");
    expect(assistant.meta.modelId).toBe("claude-3-7-sonnet");
    expect(assistant.meta.profileId).toBe("Hephaestus");
    expect(assistant.meta.variant).toBe("max");

    const user = messages.find((entry) => entry.role === "user");
    if (user?.meta?.kind !== "user") {
      throw new Error("Expected user message with user meta");
    }
    expect(user.meta.providerId).toBe("openai");
    expect(user.meta.modelId).toBe("gpt-5");
    expect(user.meta.profileId).toBe("Ares");
    expect(user.meta.variant).toBe("high");
    expect(user.meta.state).toBe("read");
    expect(user.meta.parts).toEqual([
      {
        kind: "text",
        text: "Please implement this",
      },
    ]);
  });

  test("preserves assistant text ordering around hydrated tools", () => {
    const firstTextPart = {
      kind: "text",
      messageId: "m-assistant",
      partId: "p-text-1",
      text: "I will inspect the task.",
      completed: true,
    } satisfies AgentSessionHistoryMessage["parts"][number];
    const toolPart = {
      kind: "tool",
      messageId: "m-assistant",
      partId: "p-tool",
      callId: "call-1",
      tool: "read",
      toolType: "read",
      status: "completed",
    } satisfies AgentSessionHistoryMessage["parts"][number];
    const secondTextPart = {
      kind: "text",
      messageId: "m-assistant",
      partId: "p-text-2",
      text: "The task is ready.",
      completed: true,
    } satisfies AgentSessionHistoryMessage["parts"][number];
    const project = (parts: AgentSessionHistoryMessage["parts"]): readonly AgentChatMessage[] =>
      historyToChatMessages(
        [
          {
            messageId: "m-assistant",
            role: "assistant",
            timestamp: "2026-02-22T08:00:02.000Z",
            text: "I will inspect the task.\nThe task is ready.",
            parts,
          },
        ],
        { role: "build" },
      );

    expect(
      project([firstTextPart, toolPart, secondTextPart]).map(({ content, id, role }) => ({
        content,
        id,
        role,
      })),
    ).toEqual([
      {
        id: "text:m-assistant:p-text-1",
        role: "assistant",
        content: "I will inspect the task.",
      },
      {
        id: "tool:m-assistant:call-1",
        role: "tool",
        content: "Tool read completed",
      },
      {
        id: "text:m-assistant:p-text-2",
        role: "assistant",
        content: "The task is ready.",
      },
    ]);
  });

  test("uses part ids for history-loaded tool messages without call ids", () => {
    const messages = historyToChatMessages(
      [
        {
          messageId: "m-assistant",
          role: "assistant",
          timestamp: "2026-02-22T08:00:02.000Z",
          text: "",
          parts: [
            {
              kind: "tool",
              messageId: "m-assistant",
              partId: "p-tool",
              callId: "",
              tool: "bash",
              toolType: "generic" as const,
              status: "completed",
            },
          ],
        },
      ],
      {
        role: "build",
      },
    );

    expect(messages.find((entry) => entry.role === "tool")?.id).toBe("tool:m-assistant:p-tool");
  });

  test("preserves only explicit history model metadata when it is partial", () => {
    const messages = historyToChatMessages(
      [
        {
          messageId: "m-assistant",
          role: "assistant",
          timestamp: "2026-02-22T08:00:02.000Z",
          text: "Done",
          model: {
            providerId: "anthropic",
            modelId: "claude-3-7-sonnet",
          },
          parts: [],
        },
      ],
      {
        role: "build",
      },
    );

    const assistant = messages.find((entry) => entry.role === "assistant");
    if (assistant?.meta?.kind !== "assistant") {
      throw new Error("Expected assistant message with assistant meta");
    }
    expect(assistant.meta.isFinal).toBe(false);
    expect(assistant.meta.providerId).toBe("anthropic");
    expect(assistant.meta.modelId).toBe("claude-3-7-sonnet");
    expect(assistant.meta.profileId).toBeUndefined();
    expect(assistant.meta.variant).toBeUndefined();
    expect(assistant.meta.totalTokens).toBeUndefined();
    expect(assistant.meta.durationMs).toBeUndefined();
  });

  test("does not invent history-loaded assistant model metadata from the selected session model", () => {
    const messages = historyToChatMessages(
      [
        {
          messageId: "m-assistant",
          role: "assistant",
          timestamp: "2026-02-22T08:00:02.000Z",
          text: "Done",
          parts: [],
        },
      ],
      {
        role: "build",
      },
    );

    const assistant = messages.find((entry) => entry.role === "assistant");
    if (assistant?.meta?.kind !== "assistant") {
      throw new Error("Expected assistant message with assistant meta");
    }
    expect(assistant.meta.isFinal).toBe(false);
    expect(assistant.meta.providerId).toBeUndefined();
    expect(assistant.meta.modelId).toBeUndefined();
    expect(assistant.meta.profileId).toBeUndefined();
    expect(assistant.meta.variant).toBeUndefined();
  });

  test("keeps intermediate assistant history text non-final until a step-finish exists", () => {
    const messages = historyToChatMessages(
      [
        {
          messageId: "m-user",
          role: "user",
          state: "read",
          timestamp: "2026-02-22T08:00:00.000Z",
          text: "Please implement this",
          displayParts: [
            {
              kind: "text",
              text: "Please implement this",
            },
          ],
          parts: [
            {
              kind: "text",
              messageId: "m-user",
              partId: "p-user",
              text: "Please implement this",
              synthetic: false,
              completed: true,
            },
          ],
        },
        {
          messageId: "m-assistant",
          role: "assistant",
          timestamp: "2026-02-22T08:00:02.000Z",
          text: "Let me inspect the current code.",
          totalTokens: 321,
          model: {
            providerId: "openai",
            modelId: "gpt-5.3-codex",
            profileId: "Hephaestus",
            variant: "high",
          },
          parts: [
            {
              kind: "tool",
              messageId: "m-assistant",
              partId: "p-tool",
              callId: "call-1",
              tool: "read",
              toolType: "generic" as const,
              status: "completed",
              startedAtMs: 100,
              endedAtMs: 200,
            },
            {
              kind: "step",
              messageId: "m-assistant",
              partId: "p-step-finish",
              phase: "finish",
              reason: "tool-calls",
            },
          ],
        },
      ],
      {
        role: "build",
      },
    );

    const assistant = messages.find(
      (entry) => entry.role === "assistant" && entry.content === "Let me inspect the current code.",
    );
    if (assistant?.meta?.kind !== "assistant") {
      throw new Error("Expected assistant message with assistant meta");
    }
    const user = messages.find((entry) => entry.role === "user");
    if (user?.meta?.kind !== "user") {
      throw new Error("Expected user message with user meta");
    }

    expect(user.meta.state).toBe("read");
    expect(assistant.meta.isFinal).toBe(false);
    expect(assistant.meta.totalTokens).toBeUndefined();
    expect(assistant.meta.durationMs).toBeUndefined();
  });

  test("marks only stop step-finish assistant history text as final", () => {
    const messages = historyToChatMessages(
      [
        {
          messageId: "m-assistant-final",
          role: "assistant",
          timestamp: "2026-02-22T08:00:02.000Z",
          text: "Final answer",
          totalTokens: 999,
          model: {
            providerId: "openai",
            modelId: "gpt-5.3-codex",
            profileId: "Hephaestus",
            variant: "high",
          },
          parts: [
            {
              kind: "step",
              messageId: "m-assistant-final",
              partId: "p-step-finish",
              phase: "finish",
              reason: "stop",
            },
          ],
        },
      ],
      {
        role: "build",
      },
    );

    const assistant = sessionMessageAt(historyOwner(messages), 0);
    if (assistant?.meta?.kind !== "assistant") {
      throw new Error("Expected assistant message with assistant meta");
    }

    expect(assistant.meta.isFinal).toBe(true);
    expect(assistant.meta.totalTokens).toBe(999);
  });

  test("uses assistant-owned activity timing for final history turns without a user anchor", () => {
    const startedAtMs = Date.parse("2026-02-22T08:00:01.000Z");
    const completedAt = "2026-02-22T08:00:28.000Z";
    const messages = historyToChatMessages(
      [
        {
          messageId: "m-assistant-final",
          role: "assistant",
          timestamp: completedAt,
          text: "Reviewed the changes",
          parts: [
            {
              kind: "subagent",
              messageId: "m-assistant-final",
              partId: "p-subagent",
              correlationKey: "spawn:m-assistant-final:build:review",
              status: "completed",
              agent: "build",
              prompt: "review changes",
              description: "review changes [commit|branch|pr]",
              startedAtMs,
              endedAtMs: Date.parse(completedAt),
            },
            {
              kind: "step",
              messageId: "m-assistant-final",
              partId: "p-step-finish",
              phase: "finish",
              reason: "stop",
            },
          ],
        },
      ],
      {
        role: "build",
      },
    );

    const assistant = findSessionMessageForTest(
      historyOwner(messages),
      (message) => message.id === "m-assistant-final",
    );
    if (assistant?.meta?.kind !== "assistant") {
      throw new Error("Expected assistant message with assistant meta");
    }

    expect(assistant.meta.isFinal).toBe(true);
    expect(assistant.meta.durationMs).toBe(27_000);
  });

  test("uses earlier same-turn tool rows when the final assistant message has no timed parts", () => {
    const startedAt = Date.parse("2026-02-22T08:00:01.000Z");
    const toolCompletedAt = "2026-02-22T08:00:27.000Z";
    const finalCompletedAt = "2026-02-22T08:00:28.000Z";
    const messages = historyToChatMessages(
      [
        {
          messageId: "m-tool",
          role: "assistant",
          timestamp: toolCompletedAt,
          text: "",
          parts: [
            {
              kind: "tool",
              messageId: "m-tool",
              partId: "p-tool",
              callId: "call-1",
              tool: "bash",
              toolType: "generic" as const,
              status: "completed",
              input: { command: "pwd" },
              output: "/tmp/repo",
              startedAtMs: startedAt,
              endedAtMs: Date.parse(toolCompletedAt),
            },
          ],
        },
        {
          messageId: "m-assistant-final",
          role: "assistant",
          timestamp: finalCompletedAt,
          text: "Reviewed the changes",
          parts: [
            {
              kind: "step",
              messageId: "m-assistant-final",
              partId: "p-step-finish",
              phase: "finish",
              reason: "stop",
            },
          ],
        },
      ],
      {
        role: "build",
      },
    );

    const assistant = messages.find(
      (entry) => entry.role === "assistant" && entry.content === "Reviewed the changes",
    );
    if (assistant?.meta?.kind !== "assistant") {
      throw new Error("Expected assistant message with assistant meta");
    }

    expect(assistant.meta.isFinal).toBe(true);
    expect(assistant.meta.durationMs).toBe(27_000);
  });

  test("starts a resumed turn duration at its latest user message", () => {
    const messages = historyToChatMessages(
      [
        {
          messageId: "user-1",
          role: "user",
          state: "read",
          timestamp: "2026-02-22T08:00:00.000Z",
          text: "Start the build",
          displayParts: [{ kind: "text", text: "Start the build" }],
          parts: [],
        },
        {
          messageId: "assistant-1",
          role: "assistant",
          timestamp: "2026-02-22T08:01:00.000Z",
          text: "Initial work complete",
          parts: [
            {
              kind: "step",
              messageId: "assistant-1",
              partId: "assistant-1-finish",
              phase: "finish",
              reason: "stop",
            },
          ],
        },
        {
          messageId: "old-background-tool",
          role: "assistant",
          timestamp: "2026-02-22T11:00:00.000Z",
          text: "",
          parts: [
            {
              kind: "tool",
              messageId: "old-background-tool",
              partId: "old-background-tool-part",
              callId: "old-background-tool-call",
              tool: "read",
              toolType: "read",
              status: "completed",
              startedAtMs: Date.parse("2026-02-22T10:59:58.000Z"),
              endedAtMs: Date.parse("2026-02-22T11:00:00.000Z"),
            },
          ],
        },
        {
          messageId: "user-2",
          role: "user",
          state: "read",
          timestamp: "2026-02-22T11:59:15.000Z",
          text: "Please finish the build",
          displayParts: [{ kind: "text", text: "Please finish the build" }],
          parts: [],
        },
        {
          messageId: "assistant-2",
          role: "assistant",
          timestamp: "2026-02-22T12:00:01.000Z",
          text: "Build complete",
          parts: [
            {
              kind: "step",
              messageId: "assistant-2",
              partId: "assistant-2-finish",
              phase: "finish",
              reason: "stop",
            },
          ],
        },
      ],
      { role: "build" },
    );

    const assistant = messages.find((message) => message.id === "assistant-2");
    if (assistant?.meta?.kind !== "assistant") {
      throw new Error("Expected final assistant message with assistant meta");
    }
    expect(assistant.meta.durationMs).toBe(46_000);
  });

  test.each([false, true])(
    "hydrates a completed turn with its duration and model footer (structured text: %s)",
    (structuredText) => {
      const session = applyLoadedSessionHistory(
        createAgentSessionFixture({
          runtimeKind: "claude",
          livePresence: "absent",
          historyLoadState: "not_requested",
          messages: [],
          selectedModel: { providerId: "anthropic", modelId: "claude-opus-4-6", variant: "low" },
        }),
        [
          {
            messageId: "user-1",
            role: "user",
            state: "read",
            timestamp: "2026-02-22T08:00:00.000Z",
            text: "Write the spec",
            displayParts: [{ kind: "text", text: "Write the spec" }],
            parts: [],
          },
          {
            messageId: "agent-final",
            role: "assistant",
            timestamp: "2026-02-22T08:00:30.000Z",
            text: "Persisted the canonical spec.",
            model: { providerId: "anthropic", modelId: "claude-sonnet-4-6", variant: "high" },
            parts: [
              ...(structuredText
                ? [
                    {
                      kind: "text" as const,
                      messageId: "agent-final",
                      partId: "agent-final-text",
                      text: "Persisted the canonical spec.",
                      completed: true,
                    },
                  ]
                : []),
              {
                kind: "step",
                messageId: "agent-final",
                partId: "agent-final-finish",
                phase: "finish",
                reason: "stop",
              },
            ],
          },
        ],
      );

      const assistant = session.messages.items.at(-1);
      if (assistant?.meta?.kind !== "assistant") {
        throw new Error("Expected assistant message with assistant meta");
      }

      const shouldShowResume = canResumeInterruptedTurn({
        activityState: "idle",
        messages: session.messages.items,
        runtimeDescriptor: CLAUDE_RUNTIME_DESCRIPTOR,
      });
      expect(shouldShowResume).toBe(false);
      expect(getAssistantFooterData(assistant, session.runtimeKind).infoParts).toEqual([
        "anthropic/claude-sonnet-4-6",
        "high",
      ]);
      const transcript = buildAgentChatTranscriptModel(
        { ...session, activityState: "idle" },
        { showThinkingMessages: false },
      );
      expect(transcript.rows.filter((row) => row.kind === "turn_duration")).toEqual([
        expect.objectContaining({ durationMs: 30_000 }),
      ]);
    },
  );

  test.each([0, 12_345])(
    "uses native duration %s without reading prior tool timestamps",
    (durationMs) => {
      const history: AgentSessionHistoryMessage[] = [
        {
          messageId: "codex-tools",
          role: "assistant",
          timestamp: "2026-02-22T08:00:20.000Z",
          text: "",
          parts: Array.from({ length: 8 }, (_, index) => ({
            kind: "tool",
            messageId: "codex-tools",
            partId: `tool-${index}`,
            callId: `call-${index}`,
            tool: "read",
            toolType: "read",
            status: "completed",
            startedAtMs: 1_000,
          })),
        },
        {
          messageId: "codex-agent-final",
          role: "assistant",
          timestamp: "2026-02-22T08:00:30.000Z",
          text: "Done.",
          durationMs,
          parts: [
            {
              kind: "step",
              messageId: "codex-agent-final",
              partId: "codex-agent-final-finish",
              phase: "finish",
              reason: "stop",
            },
          ],
        },
      ];
      const parseTimestamp = spyOn(Date, "parse");
      let messages: readonly AgentChatMessage[];
      let timestampReads: number;
      try {
        messages = historyToChatMessages(history, { role: "spec" });
        timestampReads = parseTimestamp.mock.calls.length;
      } finally {
        parseTimestamp.mockRestore();
      }
      const assistant = messages.find((message) => message.id === "codex-agent-final");
      if (assistant?.meta?.kind !== "assistant") {
        throw new Error("Expected assistant message with assistant meta");
      }

      expect(assistant.meta.isFinal).toBe(true);
      expect(assistant.meta.durationMs).toBe(durationMs);
      expect(timestampReads).toBeLessThanOrEqual(history.length);
    },
  );

  test("loads Codex command and file-change history parts as visible tool messages", () => {
    const messages = historyToChatMessages(
      [
        {
          messageId: "codex-user-1",
          role: "user",
          state: "read",
          timestamp: "2026-02-22T08:00:00.000Z",
          text: "Inspect and patch",
          displayParts: [{ kind: "text", text: "Inspect and patch" }],
          parts: [],
        },
        {
          messageId: "codex-command-1",
          role: "assistant",
          timestamp: "2026-02-22T08:00:10.000Z",
          text: "",
          parts: [
            {
              kind: "tool",
              messageId: "codex-command-1",
              partId: "codex-command-1",
              callId: "codex-command-1",
              tool: "read",
              toolType: "generic" as const,
              title: "cat src/app.ts",
              status: "completed",
              input: { path: "/repo/src/app.ts" },
              output: "const app = true;",
            },
          ],
        },
        {
          messageId: "codex-file-change-1",
          role: "assistant",
          timestamp: "2026-02-22T08:00:20.000Z",
          text: "",
          parts: [
            {
              kind: "tool",
              messageId: "codex-file-change-1",
              partId: "codex-file-change-1",
              callId: "codex-file-change-1",
              tool: "apply_patch",
              toolType: "generic" as const,
              title: "File changes",
              status: "completed",
              output: "--- a/src/app.ts\n+++ b/src/app.ts\n@@\n-old\n+new",
            },
          ],
        },
      ],
      {
        role: "build",
      },
    );

    expect(messages).toContainEqual(
      expect.objectContaining({
        role: "tool",
        meta: expect.objectContaining({ kind: "tool", tool: "read", title: "cat src/app.ts" }),
      }),
    );
    expect(messages).toContainEqual(
      expect.objectContaining({
        role: "tool",
        meta: expect.objectContaining({ kind: "tool", tool: "apply_patch", title: "File changes" }),
      }),
    );
  });

  test("does not mark visible history-loaded assistant text final from a later metadata-only message", () => {
    const messages = historyToChatMessages(
      [
        {
          messageId: "codex-user-1",
          role: "user",
          state: "read",
          timestamp: "2026-02-22T08:00:00.000Z",
          text: "Write the spec",
          displayParts: [{ kind: "text", text: "Write the spec" }],
          parts: [],
        },
        {
          messageId: "codex-agent-visible",
          role: "assistant",
          timestamp: "2026-02-22T08:00:30.000Z",
          text: "Persisted the canonical spec.",
          parts: [],
        },
        {
          messageId: "codex-agent-terminal-only",
          role: "assistant",
          timestamp: "2026-02-22T08:00:30.000Z",
          text: "",
          parts: [
            {
              kind: "step",
              messageId: "codex-agent-terminal-only",
              partId: "codex-agent-terminal-only-finish",
              phase: "finish",
              reason: "stop",
            },
          ],
        },
      ],
      {
        role: "spec",
      },
    );

    const assistant = messages.find(
      (entry) => entry.role === "assistant" && entry.content === "Persisted the canonical spec.",
    );
    if (assistant?.meta?.kind !== "assistant") {
      throw new Error("Expected visible assistant message with assistant meta");
    }

    expect(assistant.meta.isFinal).toBe(false);
    expect(assistant.meta.durationMs).toBeUndefined();
  });

  test("does not reuse a previous-turn user anchor for a later assistant completion", () => {
    const messages = historyToChatMessages(
      [
        {
          messageId: "m-user-1",
          role: "user",
          state: "read",
          timestamp: "2026-02-22T08:00:00.000Z",
          text: "Run the review",
          displayParts: [],
          parts: [],
        },
        {
          messageId: "m-assistant-1",
          role: "assistant",
          timestamp: "2026-02-22T08:00:10.000Z",
          text: "First review complete",
          parts: [
            {
              kind: "step",
              messageId: "m-assistant-1",
              partId: "p-step-finish-1",
              phase: "finish",
              reason: "stop",
            },
          ],
        },
        {
          messageId: "m-assistant-2",
          role: "assistant",
          timestamp: "2026-02-22T08:00:20.000Z",
          text: "Second review complete",
          parts: [
            {
              kind: "step",
              messageId: "m-assistant-2",
              partId: "p-step-finish-2",
              phase: "finish",
              reason: "stop",
            },
          ],
        },
      ],
      {
        role: "build",
      },
    );

    const firstAssistant = sessionMessageAt(historyOwner(messages), 1);
    const secondAssistant = sessionMessageAt(historyOwner(messages), 2);
    if (firstAssistant?.meta?.kind !== "assistant") {
      throw new Error("Expected first assistant message with assistant meta");
    }
    if (secondAssistant?.meta?.kind !== "assistant") {
      throw new Error("Expected second assistant message with assistant meta");
    }

    expect(firstAssistant.meta.durationMs).toBe(10_000);
    expect(secondAssistant.meta.durationMs).toBeUndefined();
  });
});
