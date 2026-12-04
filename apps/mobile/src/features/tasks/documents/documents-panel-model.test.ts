import { describe, expect, test } from "bun:test";
import { readMarkdownChunk } from "@/rich-content/markdown/markdown-document";
import {
  documentPanelState,
  documentCopyText,
  documentMenuItems,
  formatDocumentUpdatedAt,
  type WorkflowDocumentSource,
} from "./documents-panel-model";

const MARKDOWN = "# Plan\n\nFirst step.\n\n- one\n- two";

const source = (overrides: Partial<WorkflowDocumentSource>): WorkflowDocumentSource => {
  return {
    key: "plan",
    title: "Implementation Plan",
    empty: "No implementation plan yet.",
    updatedAt: "2026-10-01T10:00:00.000Z",
    exists: true,
    isLoading: false,
    error: null,
    markdown: MARKDOWN,
    revision: "task:plan",
    badge: null,
    ...overrides,
  };
};

describe("documentPanelState", () => {
  test("lists the blocks with the desktop prose margins between them", () => {
    const state = documentPanelState(source({}));
    if (state.kind !== "ready") throw new Error("The document must be ready.");
    // The first block has no space above it; a paragraph after a heading 1 keeps its margin.
    expect(state.rows.map((row) => row.gap)).toEqual([0, 30, 8]);
    expect(state.markdown).toBe(MARKDOWN);
  });

  test("shows the loading, error, and empty states before any block", () => {
    expect(documentPanelState(source({ markdown: null }))).toEqual({ kind: "loading" });
    expect(documentPanelState(source({ error: "Host read failed." }))).toEqual({
      kind: "error",
      message: "Host read failed.",
    });
    expect(documentPanelState(source({ exists: false }))).toEqual({ kind: "empty" });
    expect(documentPanelState(source({ markdown: "" }))).toEqual({ kind: "empty" });
  });

  test("shows and copies a long plan with a reference definition at the end", async () => {
    const original = globalThis.requestAnimationFrame;
    globalThis.requestAnimationFrame = (run) => {
      queueMicrotask(() => run(Date.now()));
      return 1;
    };
    try {
      const blocks = [
        "# Plan",
        ...Array.from({ length: 32 }, (_, index) => `Step ${index}: read [the runbook][guide].`),
        "- Last item\r\n- Keep the line ending",
        "[guide]: https://example.com/runbook",
      ];
      const document = documentPanelState(
        source({ markdown: `\r\n${blocks.join("\r\n\r\n\r\n")}\r\n` }),
      );
      expect(document.kind).toBe("chunked");
      if (document.kind !== "chunked") throw new Error("The document must have chunks.");
      const { chunk, hasFollowingBlocks } = document.rows[0]!;
      const first = readMarkdownChunk(chunk, document.revision, hasFollowingBlocks);
      const paragraph = first.blocks.find((block) => block.node.type === "paragraph")?.node;
      expect(paragraph).toMatchObject({
        children: [
          expect.anything(),
          { type: "linkReference", identifier: "guide" },
          expect.anything(),
        ],
      });
      expect(first.definitions.get("guide")?.url).toBe("https://example.com/runbook");
      expect(await documentCopyText(document, new AbortController().signal)).toBe(
        blocks.join("\n\n"),
      );
    } finally {
      if (original) globalThis.requestAnimationFrame = original;
      else Reflect.deleteProperty(globalThis, "requestAnimationFrame");
    }
  });
});

describe("formatDocumentUpdatedAt", () => {
  test("formats a date as the desktop panel and has no text for a missing date", () => {
    expect(formatDocumentUpdatedAt("2026-09-19T16:59:00")).toBe("Sep 19, 04:59 PM");
    expect(formatDocumentUpdatedAt("2026-01-02T00:05:00")).toBe("Jan 02, 12:05 AM");
    expect(formatDocumentUpdatedAt(null)).toBeNull();
    expect(formatDocumentUpdatedAt("not a date")).toBeNull();
  });
});

test("the document menu retains declared numeric artifact order and selection", () => {
  const sources = new Map(
    ["10", "2"].map((key) => [key, source({ key, title: `Document ${key}` })]),
  );
  expect(documentMenuItems(sources, "2").map(({ id, checked }) => ({ id, checked }))).toEqual([
    { id: "10", checked: false },
    { id: "2", checked: true },
  ]);
});
