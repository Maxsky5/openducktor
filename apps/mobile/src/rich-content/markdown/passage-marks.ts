/**
 * The marks of a cited passage in a document that a list shows in rows: the blocks of one parse,
 * or the chunks of a long text. This module has no React Native import, so tests run it under Bun.
 */
import {
  type ChatCitationSelector,
  resolveCitationSelector,
} from "@openducktor/frontend-core/citations/chat-citations";
import {
  type CitationRange,
  type DocumentCitationMarks,
  documentCitationMarks,
  documentCitationText,
  locatePassage,
} from "./citation-text";
import type { MarkdownChunkRow } from "./markdown-chunks";
import { readMarkdownChunk, readMarkdownDocument } from "./markdown-document";

/** The marks of a cited passage in a document, and the row where it starts. */
export type DocumentPassageMarks =
  | { kind: "ready"; marks: DocumentCitationMarks; startRow: number }
  | {
      kind: "chunked";
      /** The range of the passage in the citation text of each chunk row, by row index. */
      ranges: ReadonlyMap<number, CitationRange>;
      startRow: number;
    };

/** A document that a list shows: one parse, or the chunk rows of a long text. */
export type PassageDocument =
  | { kind: "ready" }
  | { kind: "chunked"; rows: readonly MarkdownChunkRow[]; revision: string };

/**
 * The marks of the passage that `selector` finds in a document, or null when the document does
 * not have it. A ready document parses as one text; a long one parses each chunk on its own.
 */
export const documentPassageMarks = (
  document: PassageDocument,
  source: { markdown: string; revision: string },
  selector: ChatCitationSelector,
): DocumentPassageMarks | null => {
  if (document.kind === "ready") {
    const parsed = readMarkdownDocument(source.markdown, source.revision);
    const range = resolveCitationSelector(documentCitationText(parsed).text, selector);
    const marks = range === null ? null : documentCitationMarks(parsed, range);
    return marks === null ? null : { kind: "ready", marks, startRow: marks.start.blockIndex };
  }
  const located = locatePassage(
    document.rows.map((row, index) => ({
      key: index,
      text: documentCitationText(
        readMarkdownChunk(row.chunk, document.revision, row.hasFollowingBlocks),
      ).text,
    })),
    selector,
  );
  return located === null
    ? null
    : { kind: "chunked", ranges: located.ranges, startRow: located.startKey };
};
