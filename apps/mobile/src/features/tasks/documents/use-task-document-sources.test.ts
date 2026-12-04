import "@openducktor/frontend-core/test-support/dom-environment";
import { expect, test } from "bun:test";
import { createTaskCardFixture } from "@openducktor/frontend-core/test-support/shared-test-fixtures";
import { renderHook } from "@testing-library/react";
import { readMarkdownChunk } from "@/rich-content/markdown/markdown-document";
import { buildDocumentRows } from "./document-rows";
import { useTaskDescriptionSource } from "./use-task-document-sources";

test("resolves terminal reference links one description row at a time", () => {
  const url = "https://example.com/runbook";
  const paragraphs = Array.from(
    { length: 70 },
    (_, index) => `Step ${index}. Keep [the runbook][guide] ready for review.`,
  );
  const description = [...paragraphs, `[guide]: ${url}`].join("\n\n");
  const task = createTaskCardFixture({ description });
  const { result, unmount } = renderHook(() =>
    useTaskDescriptionSource(task, "workspace", "/repo"),
  );

  const rows = buildDocumentRows([result.current]);
  unmount();
  const first = rows[1];
  const last = rows.at(-1);
  expect(first?.kind).toBe("doc_chunk");
  expect(last?.kind).toBe("doc_chunk");
  for (const row of [first, last]) {
    if (row?.kind !== "doc_chunk") throw new Error("Expected a description chunk.");
    const { blocks, definitions } = readMarkdownChunk(row.chunk, row.revision, !row.last);
    expect(blocks[0]?.node).toMatchObject({
      type: "paragraph",
      children: expect.arrayContaining([
        expect.objectContaining({ type: "linkReference", identifier: "guide" }),
      ]),
    });
    expect(definitions.get("guide")?.url).toBe(url);
  }
});
