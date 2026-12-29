import { describe, expect, test } from "bun:test";
import { parseMarkdownDocument } from "@/rich-content/markdown/markdown-document";
import { buildDocumentRows, type DocumentSource } from "./document-rows";

const source = (overrides: Partial<DocumentSource>): DocumentSource => {
  const document = parseMarkdownDocument("# Plan\n\nFirst step.\n\n- one\n- two", null);
  return {
    key: "plan",
    title: "Implementation Plan",
    empty: "No implementation plan yet.",
    exists: true,
    blocks: document.blocks,
    definitions: document.definitions,
    imageContext: null,
    ...overrides,
  };
};

describe("buildDocumentRows", () => {
  test("lists the blocks of a document after its header", () => {
    const rows = buildDocumentRows([source({})]);
    expect(rows.map((row) => row.kind)).toEqual([
      "doc_header",
      "doc_block",
      "doc_block",
      "doc_block",
    ]);
    expect(new Set(rows.map((row) => row.key)).size).toBe(rows.length);
  });

  test("marks the first and last block, so a surface can round its corners", () => {
    const positions = buildDocumentRows([source({})]).flatMap((row) =>
      row.kind === "doc_block" ? [[row.first, row.last]] : [],
    );
    expect(positions).toEqual([
      [true, false],
      [false, false],
      [false, true],
    ]);
  });

  test("shows one line for a document that does not exist or has no content", () => {
    for (const overrides of [{ exists: false }, { blocks: [] }]) {
      expect(buildDocumentRows([source(overrides)])[1]).toMatchObject({
        kind: "doc_state",
        message: "No implementation plan yet.",
      });
    }
  });
});
