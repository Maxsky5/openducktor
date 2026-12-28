import { describe, expect, test } from "bun:test";
import {
  codexTurnItemsFromThreadRead,
  timestampFromCodexTurn,
  toHistoryMessage,
} from "./codex-app-server-transcript";
import { projectCodexCanonicalEvents } from "./codex-canonical-projector";
import { createCodexEventMapperPipeline } from "./codex-event-mapper-pipeline";
import { codexTurnFixture, codexUserMessageItemFixture } from "./test-fixtures/codex-protocol";

describe("Codex App Server transcript parsing", () => {
  test.each([
    ["codex-user-1797247337087-1", "codex-user-1797247337087-1"],
    ["odt-handoff-one", "odt-handoff-one"],
    ["other-client", "native"],
    [null, "native"],
  ] as const)(
    "joins only an OpenDucktor client ID to saved acceptance for %s",
    (clientId, expected) => {
      const item = codexUserMessageItemFixture({
        id: "native",
        clientId,
        content: [{ type: "text", text: "hello", text_elements: [] }],
      });
      expect(toHistoryMessage(item)?.messageId).toBe(expected);
    },
  );

  test("a partial answer never takes the final message timing", () => {
    const partial = {
      type: "agentMessage",
      id: "partial",
      text: "Working",
      phase: "partial_answer",
      memoryCitation: null,
    } as const;
    const final = { ...partial, id: "answer", text: "Done", phase: "final_answer" } as const;
    const items = codexTurnItemsFromThreadRead({
      thread: {
        turns: [
          codexTurnFixture({ id: "one", status: "completed", items: [partial] }),
          codexTurnFixture({ id: "two", status: "completed", items: [final, partial] }),
        ],
      },
    });
    expect(items.filter((item) => item.isFinalAgentMessage).map((item) => item.item.id)).toEqual([
      "answer",
    ]);
  });
  test("a blank answer ends a completed turn that has no visible answer", () => {
    const blank = {
      type: "agentMessage",
      id: "blank",
      text: "",
      phase: "final_answer",
      memoryCitation: null,
    } as const;
    const items = codexTurnItemsFromThreadRead({
      thread: { turns: [codexTurnFixture({ id: "resumed", status: "completed", items: [blank] })] },
    });
    expect(items.filter((item) => item.isFinalAgentMessage).map((item) => item.item.id)).toEqual([
      "blank",
    ]);
  });
  test("shows the requested sleep duration in history", () => {
    const message = toHistoryMessage({
      type: "sleep",
      id: "wait",
      durationMs: 2000,
      startedAtMs: 1000,
      completedAtMs: 1500,
    });
    expect(message?.parts).toMatchObject([
      {
        kind: "tool",
        status: "completed",
        input: { durationMs: 2000 },
        startedAtMs: 1000,
        endedAtMs: 1500,
      },
    ]);
  });
  test("ignores malformed turn timestamps instead of throwing", () => {
    expect(
      timestampFromCodexTurn({ completedAt: Number.NaN, startedAt: null }, "completedAt"),
    ).toBeNull();
    expect(
      timestampFromCodexTurn({ completedAt: Number.MAX_VALUE, startedAt: null }, "completedAt"),
    ).toBeNull();
  });

  test("does not derive tool timing from generic message timestamps", () => {
    const timestamp = "2026-05-07T00:00:10.000Z";
    const message = toHistoryMessage(
      {
        id: "tool-1",
        type: "mcpToolCall",
        server: "openducktor",
        tool: "odt_read_task",
        status: "completed",
        arguments: { taskId: "task-1" },
        result: { content: [{ type: "text", text: "ok" }] },
        durationMs: 8,
      },
      undefined,
      timestamp,
    );

    expect(message?.parts).toEqual([
      expect.objectContaining({
        kind: "tool",
      }),
    ]);
    expect(message?.parts[0]).not.toEqual(
      expect.objectContaining({ startedAtMs: expect.any(Number) }),
    );
    expect(message?.parts[0]).not.toEqual(
      expect.objectContaining({ endedAtMs: expect.any(Number) }),
    );
  });

  test("keeps the images of an MCP tool result, such as a browser screenshot", () => {
    const message = toHistoryMessage({
      id: "tool-1",
      type: "mcpToolCall",
      server: "openducktor",
      tool: "odt_browser_screenshot",
      status: "completed",
      arguments: { tabId: "tab-1" },
      result: {
        content: [
          { type: "text", text: "Screenshot of the visible page." },
          { type: "image", mimeType: "image/png", data: "iVBORw0KGgo=" },
        ],
      },
    });

    expect(message?.parts[0]).toMatchObject({
      output: "Screenshot of the visible page.",
      resultContent: [
        { kind: "text", text: "Screenshot of the visible page." },
        {
          kind: "file",
          file: { downloadUri: "data:image/png;base64,iVBORw0KGgo=", mime: "image/png" },
        },
      ],
    });
  });

  test("derives tool timing from Codex duration and explicit completion timestamp", () => {
    const completedAtMs = Date.parse("2026-05-07T00:00:10.000Z");
    const message = toHistoryMessage({
      id: "tool-1",
      type: "mcpToolCall",
      server: "openducktor",
      tool: "odt_read_task",
      status: "completed",
      arguments: { taskId: "task-1" },
      result: { content: [{ type: "text", text: "ok" }] },
      durationMs: 8,
      completedAtMs,
    });

    expect(message?.parts).toEqual([
      expect.objectContaining({
        kind: "tool",
        startedAtMs: completedAtMs - 8,
        endedAtMs: completedAtMs,
      }),
    ]);
  });

  test("does not invent model metadata that thread reads do not provide", () => {
    const items = codexTurnItemsFromThreadRead({
      thread: {
        turns: [
          codexTurnFixture({
            id: "turn-1",
            status: "completed",
            items: [
              {
                id: "message-1",
                type: "agentMessage",
                phase: "final_answer",
                text: "Done",
                memoryCitation: null,
              },
            ],
          }),
        ],
      },
    });

    expect(items).toHaveLength(1);
    expect(items[0]?.model).toBeUndefined();
  });

  test("hydrates thread-read tool duration through the canonical event mapper path", () => {
    const completedAtMs = Date.parse("2026-05-20T10:00:02.000Z");
    const [threadItem] = codexTurnItemsFromThreadRead({
      thread: {
        turns: [
          {
            id: "turn-1",
            status: "completed",
            completedAt: 1_779_270_030,
            items: [
              {
                id: "tool-1",
                type: "mcpToolCall",
                server: "openducktor",
                tool: "odt_read_task",
                status: "completed",
                arguments: { taskId: "task-1" },
                result: { content: [{ type: "text", text: "ok" }] },
                durationMs: 8,
                completedAtMs,
              },
            ],
          },
        ],
      },
    });
    if (!threadItem) {
      throw new Error("Expected Codex thread item");
    }

    const events = projectCodexCanonicalEvents(
      createCodexEventMapperPipeline().runThreadItem(
        { item: threadItem.item, index: 0, timestamp: threadItem.timestamp ?? undefined },
        { source: "thread_read", threadId: "thread-1" },
      ),
    );

    const tool = events.find((event) => event.type === "assistant_part")?.part;
    expect(tool).toEqual(
      expect.objectContaining({
        kind: "tool",
        startedAtMs: completedAtMs - 8,
        endedAtMs: completedAtMs,
      }),
    );
  });
});
