import { describe, expect, test } from "bun:test";
import { buildMessage, buildSession } from "../../test-support/agent-chat-transcript-fixtures";
import type { AgentChatMessage } from "../../types/agent-orchestrator";
import { createSessionMessagesState } from "../agent-orchestrator/support/messages";
import { buildPendingUserMessage } from "../agent-orchestrator/support/pending-user-message";
import type { AgentChatTranscriptSession } from "./agent-chat-transcript.types";
import {
  buildTranscriptModelInChunks,
  MAX_SYNC_PREPEND_MESSAGES,
  updateTranscriptModelAtOnce,
} from "./agent-chat-transcript-model-build";
import {
  type AgentChatTranscriptModel,
  createAgentChatTranscriptModelBuilder,
} from "./agent-chat-transcript-model";
import type { TranscriptModelCacheEntry } from "./agent-chat-transcript-model-cache";

const SESSION_ID = "build-session";

const message = (role: AgentChatMessage["role"], id: string, content = id): AgentChatMessage =>
  role === "assistant"
    ? buildMessage(role, content, { id })
    : { id, role, content, timestamp: "2026-10-24T10:00:00.000Z" };

// The session fixture clones its messages, so the messages state keeps the objects here.
const transcript = (items: AgentChatMessage[], version: number): AgentChatTranscriptSession => ({
  ...buildSession({ externalSessionId: SESSION_ID }),
  messages: createSessionMessagesState(SESSION_ID, items, version),
});

const fullModel = (
  session: AgentChatTranscriptSession,
  showThinkingMessages: boolean,
): AgentChatTranscriptModel =>
  createAgentChatTranscriptModelBuilder(session, { showThinkingMessages }).complete();

const cached = (
  session: AgentChatTranscriptSession,
  showThinkingMessages: boolean,
): TranscriptModelCacheEntry => ({
  ...fullModel(session, showThinkingMessages),
  session,
  baseline: null,
  lifetime: null,
  showThinkingMessages,
});

// Rows keep their keys and message objects, so a view renders the same either way.
const renderedRows = (model: AgentChatTranscriptModel) => ({
  rows: model.rows.map((row) =>
    row.kind === "message"
      ? { key: row.key, message: row.message }
      : row.kind === "turn_duration"
        ? { key: row.key, durationMs: row.durationMs }
        : { key: row.key, label: row.label },
  ),
  turnAnchors: model.turnAnchors,
  userMessageAnchors: model.userMessageAnchors.map(({ rowKey, rowIndex }) => ({
    rowKey,
    rowIndex,
  })),
  activeStreamingAssistantMessageId: model.activeStreamingAssistantMessageId,
});

const base = [
  message("user", "user-1"),
  message("assistant", "assistant-1"),
  message("tool", "tool-1"),
  message("thinking", "thinking-1"),
  message("assistant", "assistant-2"),
  message("tool", "tool-2"),
];

const replaceAt = (items: AgentChatMessage[], index: number): AgentChatMessage[] =>
  items.map((item, itemIndex) =>
    itemIndex === index ? { ...item, content: `${item.content} changed` } : item,
  );

test("a transcript build publishes the complete model across timer slices", async () => {
  const session = transcript(base, 1);
  const done = Promise.withResolvers<AgentChatTranscriptModel>();
  const stop = buildTranscriptModelInChunks({
    session,
    showThinkingMessages: true,
    previous: null,
    onComplete: (model) => done.resolve(model),
  });
  try {
    const published = await done.promise;
    expect(renderedRows(published)).toEqual(renderedRows(fullModel(session, true)));
  } finally {
    stop();
  }
});

describe("updateTranscriptModelAtOnce", () => {
  test("keeps the row of a sent message when the host gives the message its own ID", () => {
    const sent = buildPendingUserMessage({
      submissionId: "send-1",
      parts: [{ kind: "text", text: "Next" }],
      model: null,
      isSteer: false,
    });
    const previous = cached(transcript([...base, sent], 1), true);
    const next = transcript(
      [...base, { ...sent, id: "native" }, message("assistant", "answer")],
      2,
    );
    const model = updateTranscriptModelAtOnce({
      session: next,
      showThinkingMessages: true,
      previous,
    });
    expect(model).not.toBeNull();
    expect(renderedRows(model!)).toEqual(renderedRows(fullModel(next, true)));
    expect(model!.rows.map(({ key }) => key)).toContain(previous.rows.at(-1)!.key);
  });

  test("keeps the row of a streamed answer when its finished part takes another ID", () => {
    const streamed = buildMessage("assistant", "Run", {
      id: "response",
      meta: { kind: "assistant", isFinal: false },
    });
    const finished = buildMessage("assistant", "Run the tests.", {
      id: "text:response:part",
      meta: { kind: "assistant", isFinal: false, partId: "part", sourceMessageId: "response" },
    });
    const previous = cached(transcript([...base, streamed], 1), true);
    for (const later of [[], [message("tool", "tool-3")]]) {
      const next = transcript([...base, finished, ...later], 2);
      const model = updateTranscriptModelAtOnce({
        session: next,
        showThinkingMessages: true,
        previous,
      });
      expect(model).not.toBeNull();
      expect(renderedRows(model!)).toEqual(renderedRows(fullModel(next, true)));
      expect(model!.rows[previous.rows.length - 1]?.key).toBe(previous.rows.at(-1)!.key);
    }
  });

  test.each([
    ["a tool call at the end changes", replaceAt(base, 5)],
    [
      "a tool call changes and text follows it",
      [...replaceAt(base, 2), message("assistant", "new")],
    ],
    [
      "a user message changes and the answer starts",
      [...replaceAt(base, 0), message("assistant", "answer")],
    ],
    ["shown thinking changes", replaceAt(base, 3)],
    ["messages arrive", [...base, message("user", "user-2"), message("assistant", "assistant-3")]],
  ])("matches a full build when %s", (_label: string, nextItems: AgentChatMessage[]) => {
    for (const showThinkingMessages of [true, false]) {
      if (!showThinkingMessages && nextItems[3] !== base[3]) continue;
      const previous = cached(transcript(base, 1), showThinkingMessages);
      const next = transcript(nextItems, 2);
      const model = updateTranscriptModelAtOnce({ session: next, showThinkingMessages, previous });
      expect(model).not.toBeNull();
      expect(renderedRows(model!)).toEqual(renderedRows(fullModel(next, showThinkingMessages)));
    }
  });

  test.each([
    ["receives more text", "Partial answer", false],
    ["finishes with a duration", "Complete answer", true],
    ["clears its text", "", false],
  ])("matches a full build when the streaming answer %s", (_label, content, isFinal) => {
    const assistant = (text: string, complete: boolean) =>
      buildMessage("assistant", text, {
        id: "live-answer",
        meta: { kind: "assistant", isFinal: complete, durationMs: 650 },
      });
    const prefix = base.slice(0, -1);
    const previous = cached(transcript([...prefix, assistant("Partial", false)], 1), true);
    const next = transcript([...prefix, assistant(content, isFinal)], 2);
    const model = updateTranscriptModelAtOnce({
      session: next,
      showThinkingMessages: true,
      previous,
    });
    expect(model).toEqual(fullModel(next, true));
  });

  test.each([
    ["hidden thinking changes", replaceAt(base, 3), false],
    [
      "a changed message takes another id",
      base.map((item, index) => (index === 5 ? message("tool", "tool-3") : item)),
      true,
    ],
    [
      "more messages change than an update at once allows",
      [
        ...replaceAt(base, 0),
        ...Array.from({ length: 100 }, (_, index) => message("assistant", `extra-${index}`)),
      ],
      true,
    ],
  ])(
    "needs a full build when %s",
    (_label: string, nextItems: AgentChatMessage[], showThinkingMessages: boolean) => {
      const previous = cached(transcript(base, 1), showThinkingMessages);
      const next = transcript(nextItems, 2);
      expect(
        updateTranscriptModelAtOnce({ session: next, showThinkingMessages, previous }),
      ).toBeNull();
    },
  );

  test("needs a full build when the cut would lose the system prompt row", () => {
    // The system prompt row moves before the first user row, after the first assistant row.
    const items = [
      message("system", "history:system-prompt:1", "System prompt"),
      message("assistant", "assistant-1"),
      message("user", "user-1"),
    ];
    const previous = cached(transcript(items, 1), true);
    expect(
      previous.rows.map((row) => (row.kind === "message" ? row.message.id : row.kind)),
    ).toEqual(["turn_duration", "assistant-1", "history:system-prompt:1", "user-1"]);
    const next = transcript(replaceAt(items, 1), 2);

    expect(
      updateTranscriptModelAtOnce({ session: next, showThinkingMessages: true, previous }),
    ).toBeNull();
  });

  test("keeps the previous transcript model when hidden thinking messages append or stream at the tail", () => {
    const initial = [message("user", "user-1"), message("assistant", "assistant-1")];
    const previous = cached(transcript(initial, 1), false);

    const withThinking = transcript([...initial, message("thinking", "thinking-tail", "a")], 2);
    const appendedModel = updateTranscriptModelAtOnce({
      session: withThinking,
      showThinkingMessages: false,
      previous,
    });
    expect(appendedModel).toBe(previous);

    const cachedWithThinking = cached(withThinking, false);
    const streamedThinking = transcript(
      [...initial, message("thinking", "thinking-tail", "ab")],
      3,
    );
    const streamedModel = updateTranscriptModelAtOnce({
      session: streamedThinking,
      showThinkingMessages: false,
      previous: cachedWithThinking,
    });
    expect(streamedModel).toBe(cachedWithThinking);

    const withFollowingAssistant = transcript(
      [
        ...initial,
        message("thinking", "thinking-tail", "abc"),
        message("assistant", "assistant-2", "Answer"),
      ],
      4,
    );
    const followedModel = updateTranscriptModelAtOnce({
      session: withFollowingAssistant,
      showThinkingMessages: false,
      previous: cachedWithThinking,
    });
    expect(followedModel).not.toBeNull();
    expect(renderedRows(followedModel!)).toEqual(
      renderedRows(fullModel(withFollowingAssistant, false)),
    );
  });

  test("prepends earlier history pages synchronously while preserving tail row references", () => {
    const earlier = [
      message("user", "earlier-user-1"),
      message("thinking", "earlier-thinking-1"),
      message("assistant", "earlier-assistant-1"),
      message("tool", "earlier-tool-1"),
      buildMessage("assistant", "Earlier text", {
        id: "earlier-assistant-2",
        meta: { kind: "assistant", isFinal: false },
      }),
    ];
    for (const showThinkingMessages of [true, false]) {
      const previous = cached(transcript(base, 1), showThinkingMessages);
      const next = transcript([...earlier, ...base], 2);
      const model = updateTranscriptModelAtOnce({ session: next, showThinkingMessages, previous });
      expect(model).not.toBeNull();
      expect(renderedRows(model!)).toEqual(renderedRows(fullModel(next, showThinkingMessages)));
      const tailOffset = model!.rows.length - previous.rows.length;
      expect(tailOffset).toBeGreaterThan(0);
      for (let index = 0; index < previous.rows.length; index += 1) {
        expect(model!.rows[tailOffset + index]).toBe(previous.rows[index]);
      }
    }
  });

  test("keeps leading system prompt placed before the earliest user message on prepend", () => {
    const systemPrompt = message("system", "history:system-prompt:1", "System prompt");
    const initial = [systemPrompt, message("assistant", "assistant-1"), message("user", "user-1")];
    const previous = cached(transcript(initial, 1), true);
    const earlier = [
      message("assistant", "earlier-assistant-0"),
      message("user", "earlier-user-0"),
    ];
    const next = transcript([systemPrompt, ...earlier, ...initial.slice(1)], 2);
    const model = updateTranscriptModelAtOnce({
      session: next,
      showThinkingMessages: true,
      previous,
    });
    expect(model).not.toBeNull();
    expect(renderedRows(model!)).toEqual(renderedRows(fullModel(next, true)));
  });

  test("falls back to full build when prepended messages collide with tail ids or exceed limit", () => {
    const previous = cached(transcript(base, 1), true);
    const colliding = transcript([message("tool", "tool-2", "duplicate"), ...base], 2);
    expect(
      updateTranscriptModelAtOnce({ session: colliding, showThinkingMessages: true, previous }),
    ).toBeNull();

    const tooMany = Array.from({ length: MAX_SYNC_PREPEND_MESSAGES + 1 }, (_, index) =>
      message("assistant", `older-${index}`),
    );
    const oversized = transcript([...tooMany, ...base], 2);
    expect(
      updateTranscriptModelAtOnce({ session: oversized, showThinkingMessages: true, previous }),
    ).toBeNull();
  });
});
