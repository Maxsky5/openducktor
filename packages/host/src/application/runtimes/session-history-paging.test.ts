import { describe, expect, test } from "bun:test";
import {
  REMOTE_MAX_REPLY_BYTES,
  type AgentSessionHistoryMessage,
  type AgentSessionHistoryPage,
} from "@openducktor/contracts";
import { sliceSessionHistoryPageResult } from "./session-history-paging";

const sliceSessionHistoryPage = (
  ...args: Parameters<typeof sliceSessionHistoryPageResult>
): AgentSessionHistoryPage => {
  const result = sliceSessionHistoryPageResult(...args);
  if (result.kind !== "page") {
    throw new Error("Expected a paged history result.");
  }
  return result.page;
};

const makeMessages = (count: number, bodySize = 64): AgentSessionHistoryMessage[] =>
  Array.from({ length: count }, (_, index): AgentSessionHistoryMessage => {
    const timestamp = `2026-12-20T08:${String(Math.floor(index / 60)).padStart(2, "0")}:${String(index % 60).padStart(2, "0")}.000Z`;
    const text = `m${index}:${"x".repeat(bodySize)}`;
    if (index % 2 === 0) {
      return {
        messageId: `msg-${index}`,
        role: "user",
        timestamp,
        text,
        displayParts: [],
        state: "read",
        parts: [],
      };
    }
    return {
      messageId: `msg-${index}`,
      role: "assistant",
      timestamp,
      text,
      parts: [],
    };
  });

describe("sliceSessionHistoryPage", () => {
  test("walks an entire history backwards without overlap or gaps under count and byte budgets", () => {
    const full = makeMessages(25, 2000);
    const collected: string[] = [];
    let cursor: string | undefined;
    let pages = 0;

    while (true) {
      const page = sliceSessionHistoryPage(full, {
        beforeMessageId: cursor,
        limit: 10,
        maxBytes: 12 * 1024,
      });
      expect(page.totalMessages).toBe(25);
      expect(page.messages.length).toBeGreaterThanOrEqual(1);
      expect(page.messages.length).toBeLessThanOrEqual(10);
      collected.unshift(...page.messages.map((message) => message.messageId));
      pages += 1;
      if (!page.hasEarlier) {
        expect(page.nextBeforeMessageId).toBeUndefined();
        break;
      }
      expect(page.nextBeforeMessageId).toBe(page.messages[0]?.messageId);
      cursor = page.nextBeforeMessageId;
    }

    expect(pages).toBeGreaterThan(3);
    expect(collected).toEqual(full.map((message) => message.messageId));
  });

  test("projects full-history pendingQuestions on tail reads only", () => {
    const history: AgentSessionHistoryMessage[] = [
      {
        messageId: "msg-0",
        role: "assistant",
        timestamp: "2026-12-20T08:00:00.000Z",
        text: "",
        parts: [],
        questionRequest: {
          requestId: "q-early",
          blocking: false,
          questions: [{ question: "Approve deploy?", header: "Deploy", options: [] }],
        },
      },
      ...makeMessages(5).map((message, index) => ({
        ...message,
        messageId: `later-${index}`,
        role: "assistant" as const,
      })),
    ];

    const tail = sliceSessionHistoryPage(history, { limit: 2, maxBytes: 256 * 1024 });
    expect(tail.messages.map((message) => message.messageId)).toEqual(["later-3", "later-4"]);
    expect(tail.hasEarlier).toBe(true);
    expect(tail.pendingQuestions?.map((request) => request.requestId)).toEqual(["q-early"]);

    const earlier = sliceSessionHistoryPage(history, {
      beforeMessageId: tail.nextBeforeMessageId,
      limit: 2,
      maxBytes: 256 * 1024,
    });
    expect(earlier.pendingQuestions).toBeUndefined();
  });

  test("bounds a single oversized message so every page stays safely below REMOTE_MAX_REPLY_BYTES", () => {
    const giant: AgentSessionHistoryMessage = {
      messageId: "giant-1",
      role: "user",
      timestamp: "2026-12-20T08:00:00.000Z",
      text: "A".repeat(40 * 1024 * 1024),
      displayParts: [],
      state: "read",
      parts: [],
    };
    const page = sliceSessionHistoryPage([giant], { limit: 60, maxBytes: 384 * 1024 });
    expect(page.messages).toHaveLength(1);
    expect(page.hasEarlier).toBe(false);
    const serializedBytes = Buffer.byteLength(JSON.stringify(page), "utf8");
    expect(serializedBytes).toBeLessThan(REMOTE_MAX_REPLY_BYTES);
    expect(serializedBytes).toBeLessThan(2 * 1024 * 1024);
  });

  test("snaps page boundaries to clean user turn starts so multi-tool turns are not split", () => {
    const turn = (turnIndex: number, toolCount: number): AgentSessionHistoryMessage[] => [
      {
        messageId: `u-${turnIndex}`,
        role: "user",
        timestamp: `2026-12-20T08:${String(turnIndex).padStart(2, "0")}:00.000Z`,
        text: `Prompt ${turnIndex}`,
        displayParts: [],
        state: "read",
        parts: [],
      },
      ...Array.from({ length: toolCount }, (_, toolIndex): AgentSessionHistoryMessage => ({
        messageId: `a-${turnIndex}-t-${toolIndex}`,
        role: "assistant",
        timestamp: `2026-12-20T08:${String(turnIndex).padStart(2, "0")}:${String(toolIndex + 1).padStart(2, "0")}.000Z`,
        text: "",
        parts: [
          {
            kind: "tool",
            messageId: `a-${turnIndex}-t-${toolIndex}`,
            partId: `p-${turnIndex}-${toolIndex}`,
            callId: `p-${turnIndex}-${toolIndex}`,
            tool: "read",
            toolType: "read",
            status: "completed",
            input: { file_path: `src/file-${toolIndex}.ts` },
            output: "file contents",
          },
        ],
      })),
    ];

    // Turn 1: 6 messages, Turn 2: 6 messages -> 12 messages total.
    // A limit of 8 would cut mid-Turn-1 (at a-1-t-3); turn snapping aligns cleanly to u-2.
    const history = [...turn(1, 5), ...turn(2, 5)];
    const page1 = sliceSessionHistoryPage(history, { limit: 8, maxBytes: 1024 * 1024 });
    expect(page1.messages[0]?.messageId).toBe("u-2");
    expect(page1.messages).toHaveLength(6);
    expect(page1.hasEarlier).toBe(true);
    expect(page1.nextBeforeMessageId).toBe("u-2");

    const page2 = sliceSessionHistoryPage(history, {
      beforeMessageId: page1.nextBeforeMessageId,
      limit: 8,
      maxBytes: 1024 * 1024,
    });
    expect(page2.messages[0]?.messageId).toBe("u-1");
    expect(page2.messages).toHaveLength(6);
    expect(page2.hasEarlier).toBe(false);
  });

  test("avoids duplicate messageId cursors (Codex subagent updates) without skipping intermediate rows", () => {
    const history: AgentSessionHistoryMessage[] = [
      {
        messageId: "u-1",
        role: "user",
        timestamp: "2026-12-20T08:00:00.000Z",
        text: "Run subagent",
        displayParts: [],
        state: "read",
        parts: [],
      },
      {
        messageId: "codex-subagent:shared",
        role: "assistant",
        timestamp: "2026-12-20T08:00:01.000Z",
        text: "",
        parts: [
          {
            kind: "subagent",
            messageId: "codex-subagent:shared",
            partId: "codex-subagent:shared",
            correlationKey: "codex-subagent:shared",
            status: "running",
          },
        ],
      },
      {
        messageId: "middle-1",
        role: "assistant",
        timestamp: "2026-12-20T08:00:02.000Z",
        text: "Intermediate work that must never be skipped",
        parts: [],
      },
      {
        messageId: "codex-subagent:shared",
        role: "assistant",
        timestamp: "2026-12-20T08:00:03.000Z",
        text: "",
        parts: [
          {
            kind: "subagent",
            messageId: "codex-subagent:shared",
            partId: "codex-subagent:shared",
            correlationKey: "codex-subagent:shared",
            status: "completed",
          },
        ],
      },
      {
        messageId: "final-1",
        role: "assistant",
        timestamp: "2026-12-20T08:00:04.000Z",
        text: "Done",
        parts: [],
      },
    ];

    const collected: string[] = [];
    let cursor: string | undefined;
    for (let step = 0; step < 10; step += 1) {
      const page = sliceSessionHistoryPage(history, {
        beforeMessageId: cursor,
        limit: 2,
        maxBytes: 1024 * 1024,
      });
      collected.unshift(...page.messages.map((message) => message.messageId));
      if (!page.hasEarlier) break;
      cursor = page.nextBeforeMessageId;
    }

    expect(collected).toContain("middle-1");
    expect(collected).toEqual(history.map((message) => message.messageId));
  });

  test("preserves exact duplicate-ID page boundaries when prefix expansion hits the byte cap", () => {
    const oversizedText = "x".repeat(5 * 1024 * 1024);
    const history: AgentSessionHistoryMessage[] = [
      {
        messageId: "u-1",
        role: "user",
        timestamp: "2026-12-20T08:00:00.000Z",
        text: "Run subagent",
        displayParts: [],
        state: "read",
        parts: [],
      },
      {
        messageId: "codex-subagent:shared",
        role: "assistant",
        timestamp: "2026-12-20T08:00:01.000Z",
        text: "",
        parts: [
          {
            kind: "subagent",
            messageId: "codex-subagent:shared",
            partId: "codex-subagent:shared-start",
            correlationKey: "codex-subagent:shared",
            status: "running",
          },
        ],
      },
      {
        messageId: "giant-middle",
        role: "assistant",
        timestamp: "2026-12-20T08:00:02.000Z",
        text: oversizedText,
        parts: [],
      },
      {
        messageId: "codex-subagent:shared",
        role: "assistant",
        timestamp: "2026-12-20T08:00:03.000Z",
        text: "",
        parts: [
          {
            kind: "subagent",
            messageId: "codex-subagent:shared",
            partId: "codex-subagent:shared-end",
            correlationKey: "codex-subagent:shared",
            status: "completed",
          },
        ],
      },
    ];

    const collected: AgentSessionHistoryMessage[] = [];
    let cursor: string | undefined;
    for (let step = 0; step < 10; step += 1) {
      const result = sliceSessionHistoryPageResult(history, {
        beforeMessageId: cursor,
      });
      expect(result.kind).toBe("page");
      if (result.kind !== "page") break;
      expect(Buffer.byteLength(JSON.stringify(result.page), "utf8")).toBeLessThanOrEqual(
        4 * 1024 * 1024,
      );
      collected.unshift(...result.page.messages);
      if (!result.page.hasEarlier) break;
      expect(result.page.nextBeforeMessageId).toBeDefined();
      cursor = result.page.nextBeforeMessageId;
    }

    expect(collected.map((message) => message.messageId)).toEqual([
      "u-1",
      "codex-subagent:shared",
      "giant-middle",
      "codex-subagent:shared",
    ]);
    expect(collected[1]?.parts[0]).toMatchObject({ kind: "subagent", status: "running" });
    expect(collected[3]?.parts[0]).toMatchObject({ kind: "subagent", status: "completed" });
  });

  test("keeps duplicate-ID prefix expansion within requested limit and bounds extreme subagent/multi-part messages", () => {
    const dupHistory: AgentSessionHistoryMessage[] = [
      {
        messageId: "dup",
        role: "assistant",
        timestamp: "2026-12-20T08:00:00.000Z",
        text: "first",
        parts: [],
      },
      {
        messageId: "dup",
        role: "assistant",
        timestamp: "2026-12-20T08:00:01.000Z",
        text: "second",
        parts: [],
      },
    ];
    const limitedPage = sliceSessionHistoryPage(dupHistory, { limit: 1 });
    expect(limitedPage.messages).toHaveLength(1);
    expect(limitedPage.hasEarlier).toBe(true);
    const earlierLimitedPage = sliceSessionHistoryPage(dupHistory, {
      limit: 1,
      beforeMessageId: limitedPage.nextBeforeMessageId,
    });
    expect(earlierLimitedPage.messages.map((message) => message.text)).toEqual(["first"]);
    expect(earlierLimitedPage.hasEarlier).toBe(false);

    const giantSubagent: AgentSessionHistoryMessage = {
      messageId: "giant-subagent",
      role: "assistant",
      timestamp: "2026-12-20T08:00:02.000Z",
      text: "",
      parts: [
        {
          kind: "subagent",
          messageId: "giant-subagent",
          partId: "sub-1",
          correlationKey: "part:sub-1",
          status: "completed",
          prompt: "p".repeat(6 * 1024 * 1024),
        },
      ],
    };
    const manyTextParts: AgentSessionHistoryMessage = {
      messageId: "many-text-parts",
      role: "assistant",
      timestamp: "2026-12-20T08:00:03.000Z",
      text: "",
      parts: Array.from({ length: 120 }, (_, index) => ({
        kind: "text" as const,
        messageId: "many-text-parts",
        partId: `t-${index}`,
        text: "a".repeat(80 * 1024),
        completed: true,
      })),
    };
    for (const extreme of [giantSubagent, manyTextParts]) {
      const page = sliceSessionHistoryPage([extreme]);
      expect(Buffer.byteLength(JSON.stringify(page), "utf8")).toBeLessThanOrEqual(4 * 1024 * 1024);
    }
  });

  test("distinguishes missing cursor from start-of-history and bounds oversized tool-heavy messages", () => {
    const history = makeMessages(3);
    expect(sliceSessionHistoryPageResult(history, { beforeMessageId: "gone-id" })).toEqual({
      kind: "cursor_not_found",
    });
    expect(sliceSessionHistoryPageResult(history, { beforeMessageId: "msg-0" })).toEqual({
      kind: "page",
      page: { messages: [], hasEarlier: false, totalMessages: 3 },
    });

    const giantToolMessage: AgentSessionHistoryMessage = {
      messageId: "giant-tools",
      role: "assistant",
      timestamp: "2026-12-20T08:00:00.000Z",
      text: "",
      parts: Array.from({ length: 80 }, (_, index) => ({
        kind: "tool" as const,
        messageId: "giant-tools",
        partId: `p-${index}`,
        callId: `p-${index}`,
        tool: "odt_read_session",
        toolType: "workflow" as const,
        status: "completed" as const,
        output: JSON.stringify({
          session: { link: "chat:c-1", title: "Big" },
          messages: [{ text: "x".repeat(90_000) }],
        }),
      })),
    };
    const page = sliceSessionHistoryPage([giantToolMessage], { limit: 500, maxBytes: 512 * 1024 });
    expect(page.messages).toHaveLength(1);
    expect(Buffer.byteLength(JSON.stringify(page), "utf8")).toBeLessThan(4 * 1024 * 1024);
  });
});
