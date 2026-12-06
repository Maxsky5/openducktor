import { describe, expect, test } from "bun:test";
import { markdownChunkRows, VIEWPORT_MARKDOWN_CHUNK_SIZE } from "./markdown-chunks";
import { splitCompleteMarkdown } from "./markdown-document";
import { documentPassageMarks } from "./passage-marks";

describe("documentPassageMarks", () => {
  const markdown = ["# Plan", "", "First paragraph.", "", "Second paragraph with the change."].join(
    "\n",
  );

  test("marks the blocks of a passage in a document of one parse", () => {
    const marks = documentPassageMarks(
      { kind: "ready" },
      { markdown, revision: "plan:1" },
      { quote: "with the change", occurrence: 0 },
    );
    expect(marks?.kind).toBe("ready");
    expect(marks?.startRow).toBe(2);
    expect(marks?.kind === "ready" ? [...marks.marks.blocks.keys()] : []).toEqual([2]);
  });

  test("gives no marks when the document does not have the passage", () => {
    expect(
      documentPassageMarks(
        { kind: "ready" },
        { markdown, revision: "plan:1" },
        { quote: "a removed sentence", occurrence: 0 },
      ),
    ).toBeNull();
  });

  test("marks the chunk rows of a passage in a long document", () => {
    const paragraph = (index: number): string => `Paragraph ${index} ${"text ".repeat(40)}`;
    const long = Array.from({ length: 30 }, (_, index) => paragraph(index)).join("\n\n");
    expect(long.length).toBeGreaterThan(VIEWPORT_MARKDOWN_CHUNK_SIZE * 2);
    const rows = markdownChunkRows(splitCompleteMarkdown(long, "file:long.md"));
    const marks = documentPassageMarks(
      { kind: "chunked", rows, revision: "file:long.md" },
      { markdown: long, revision: "long.md" },
      { quote: "Paragraph 25", occurrence: 0 },
    );
    expect(marks?.kind).toBe("chunked");
    const startRow = marks?.startRow ?? -1;
    expect(rows[startRow]?.chunk.text).toContain("Paragraph 25");
    expect(marks?.kind === "chunked" ? [...marks.ranges.keys()] : []).toEqual([startRow]);
  });
});
