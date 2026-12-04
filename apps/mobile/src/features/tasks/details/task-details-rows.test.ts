import { describe, expect, test } from "bun:test";
import { parseMarkdownDocument } from "@/rich-content/markdown/markdown-document";
import { buildDocumentRows } from "../documents/document-rows";
import { buildTaskDetailsRows, type DetailsSectionKey } from "./task-details-rows";

const renderDescriptionRows = (source: string) => {
  const { blocks, definitions } = parseMarkdownDocument(source, null);
  return buildDocumentRows([
    {
      key: "description",
      title: "Description",
      empty: "No description yet.",
      updatedAt: null,
      exists: true,
      isLoading: false,
      error: null,
      blocks,
      definitions,
      imageContext: null,
      badge: null,
    },
  ]);
};

const descriptionRows = renderDescriptionRows("First line.\n\n- one\n- two");

const kinds = (
  options: Partial<{
    summaryInList: boolean;
    collapsed: ReadonlySet<DetailsSectionKey>;
    combineSingleParagraph: boolean;
  }> = {},
) =>
  buildTaskDetailsRows({
    summaryInList: true,
    descriptionRows,
    collapsed: new Set(),
    ...options,
  }).map((row) => row.kind);

describe("buildTaskDetailsRows", () => {
  test("ends with the metadata, after the description, sessions, and work views", () => {
    expect(kinds({ combineSingleParagraph: true })).toEqual([
      "summary",
      "notices",
      "doc_header",
      "doc_block",
      "doc_block",
      "sessions",
      "work",
      "metadata",
    ]);
  });

  test("shows the summary only in the list", () => {
    expect(kinds({ summaryInList: false })).toEqual([
      "notices",
      "doc_header",
      "doc_block",
      "doc_block",
      "sessions",
      "work",
      "metadata",
    ]);
  });

  test("keeps only the header of a closed description", () => {
    expect(kinds({ collapsed: new Set(["description", "sessions"]) })).toEqual([
      "summary",
      "notices",
      "doc_header",
      "sessions",
      "work",
      "metadata",
    ]);
  });

  test("keeps the description anchor and paragraph through collapse", () => {
    const rows = renderDescriptionRows("Keep the **first paragraph**.");
    const [header, paragraph] = rows;
    for (const collapsed of [
      new Set<DetailsSectionKey>(),
      new Set<DetailsSectionKey>(["description"]),
    ]) {
      const details = buildTaskDetailsRows({
        summaryInList: true,
        descriptionRows: rows,
        collapsed,
        combineSingleParagraph: true,
      });
      expect(details.slice(2, 4)).toMatchObject([
        { kind: "description_card", key: "description:header", header, paragraph },
        { kind: "sessions" },
      ]);
    }
  });

  test("hides every chunk on collapse and restores the description in order when opened", () => {
    const first = { start: 0, text: "# Start\n\nFirst paragraph.\n\n" };
    const last = { start: first.text.length, text: "Last paragraph.\n" };
    const rows = buildDocumentRows([
      {
        key: "description",
        title: "Description",
        empty: "No description yet.",
        updatedAt: null,
        exists: true,
        isLoading: false,
        error: null,
        chunks: [first, last],
        revision: "task:description",
        imageContext: null,
        badge: null,
      },
    ]);
    const collapsed = buildTaskDetailsRows({
      summaryInList: true,
      descriptionRows: rows,
      collapsed: new Set(["description"]),
    });
    expect(collapsed.map((row) => row.kind)).toEqual([
      "summary",
      "notices",
      "doc_header",
      "sessions",
      "work",
      "metadata",
    ]);
    const expanded = buildTaskDetailsRows({
      summaryInList: true,
      descriptionRows: rows,
      collapsed: new Set(),
    });
    expect(expanded.slice(2, 6)).toMatchObject([
      { kind: "doc_header", title: "Description" },
      { kind: "doc_chunk", chunk: first, first: true, last: false },
      { kind: "doc_chunk", chunk: last, first: false, last: true },
      { kind: "sessions" },
    ]);
  });
});
