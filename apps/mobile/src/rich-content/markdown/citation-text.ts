/**
 * The citation text of Markdown: the text that a reader sees, without the marks that the view adds,
 * such as list bullets, numbers, checkboxes, quote marks, copy buttons, and code language labels.
 * The Cite page shows this text, a citation selector points into it, and the highlight of a cited
 * passage maps a range of it back to the Markdown nodes that show it.
 *
 * Top-level blocks join with a blank line, the blocks in a quote or a list item with a line break,
 * and table cells with a tab. Citation selectors ignore whitespace, so these breaks do not need
 * to match the desktop text.
 */
import type { Nodes, RootContent } from "mdast";
import {
  type ChatCitationSelector,
  resolveCitationSelector,
} from "@openducktor/frontend-core/citations/chat-citations";
import {
  type BlockCitationText,
  CITATION_BLOCK_BREAK,
  readBlockCitationText,
} from "@openducktor/frontend-core/citations/markdown-citations";
import type { MarkdownDocument } from "./markdown-document";

/** A range of a citation text, from `start` to `end`, without `end`. */
export type CitationRange = { readonly start: number; readonly end: number };

/** The citation text of a parsed text, and where the text of each block starts in it. */
export type DocumentCitationText = {
  readonly text: string;
  /** The start of each block of the document in `text`, in block order. */
  readonly blockStarts: readonly number[];
};

const blockTexts = new WeakMap<RootContent, BlockCitationText>();

/** The citation text of one top-level block. A parsed block never changes, so it reads once. */
const blockCitationText = (block: RootContent): BlockCitationText => {
  let known = blockTexts.get(block);
  if (known === undefined) {
    known = readBlockCitationText(block);
    blockTexts.set(block, known);
  }
  return known;
};

const documentTexts = new WeakMap<MarkdownDocument, DocumentCitationText>();

/**
 * The citation text of a parsed text. A block without text, such as a rule, adds no break, and
 * its start is the end of the text before it.
 */
export const documentCitationText = (document: MarkdownDocument): DocumentCitationText => {
  const known = documentTexts.get(document);
  if (known !== undefined) return known;
  let text = "";
  const blockStarts: number[] = [];
  for (const block of document.blocks) {
    const blockText = blockCitationText(block.node).text;
    if (blockText.length > 0 && text.length > 0) text += CITATION_BLOCK_BREAK;
    blockStarts.push(text.length);
    text += blockText;
  }
  const result = { text, blockStarts };
  documentTexts.set(document, result);
  return result;
};

/** The citation texts of the parts of a long text, joined as one text. */
export const joinCitationTexts = (texts: readonly string[]): string =>
  texts.join(CITATION_BLOCK_BREAK);

/**
 * A cited passage in a text that shows as parts: the range in each part that holds a piece of the
 * passage, in the coordinates of that part, by part key, and the key of the part where it starts.
 */
export type LocatedPassage<Key> = {
  readonly ranges: ReadonlyMap<Key, CitationRange>;
  readonly startKey: Key;
};

/**
 * Finds the passage of `selector` in the joined citation texts of the parts of a long text, such
 * as the chunks of a document or the parts of a long reply. Null when the text does not have it.
 */
export const locatePassage = <Key>(
  parts: readonly { readonly key: Key; readonly text: string }[],
  selector: ChatCitationSelector,
): LocatedPassage<Key> | null => {
  const range = resolveCitationSelector(
    joinCitationTexts(parts.map((part) => part.text)),
    selector,
  );
  if (range === null) return null;
  const ranges = new Map<Key, CitationRange>();
  let start = 0;
  for (const part of parts) {
    const from = Math.max(range.start, start);
    const to = Math.min(range.end, start + part.text.length);
    if (from < to) ranges.set(part.key, { start: from - start, end: to - start });
    start += part.text.length + CITATION_BLOCK_BREAK.length;
  }
  // The parts keep their order, so the first part with a range holds the start of the passage.
  const first = ranges.keys().next();
  return first.done ? null : { ranges, startKey: first.value };
};

/**
 * The highlighted part of the value of each node of a document that `range` covers, by node.
 * Code, math, and HTML blocks are in it as whole nodes too, so their view can mark them.
 */
const citationHighlights = (
  document: MarkdownDocument,
  range: CitationRange,
): ReadonlyMap<Nodes, CitationRange> => {
  const highlights = new Map<Nodes, CitationRange>();
  const { blockStarts } = documentCitationText(document);
  for (const [index, block] of document.blocks.entries()) {
    const blockStart = blockStarts[index] ?? 0;
    const { leaves } = blockCitationText(block.node);
    for (const leaf of leaves) {
      const from = Math.max(range.start, blockStart + leaf.start);
      const to = Math.min(range.end, blockStart + leaf.end);
      if (from < to) {
        highlights.set(leaf.node, {
          start: from - blockStart - leaf.start,
          end: to - blockStart - leaf.start,
        });
      }
    }
  }
  return highlights;
};

/** The blocks of a document that hold a highlighted node, by block index. */
const highlightedBlocks = (
  document: MarkdownDocument,
  highlights: ReadonlyMap<Nodes, CitationRange>,
): ReadonlySet<number> => {
  const blocks = new Set<number>();
  for (const [index, block] of document.blocks.entries()) {
    if (blockCitationText(block.node).leaves.some((leaf) => highlights.has(leaf.node))) {
      blocks.add(index);
    }
  }
  return blocks;
};

/** A text cut at a highlighted range: the text before it, the range, and the text after it. */
export const splitHighlightedText = (
  value: string,
  range: CitationRange,
): readonly [before: string, marked: string, after: string] => [
  value.slice(0, range.start),
  value.slice(range.start, range.end),
  value.slice(range.end),
];

/**
 * Where a cited passage starts: the first marked node, and the offset of the passage start in its
 * value. `inText` is true when a native paragraph or heading shows the node, so its text view can
 * find the line of the passage. Code, math, HTML, tables, and blocks that the isolated page draws
 * show the whole block instead.
 */
export type CitationMarkStart = {
  readonly blockIndex: number;
  readonly node: Nodes;
  readonly offset: number;
  readonly inText: boolean;
};

const TEXT_BLOCK_TYPES: ReadonlySet<string> = new Set(["paragraph", "heading"]);

/** True when `target` is in `node`, and a paragraph or a heading on the way holds it. */
const isInTextBlock = (node: Nodes, target: Nodes, inText: boolean): boolean | null => {
  const here = inText || TEXT_BLOCK_TYPES.has(node.type);
  if (node === target) return here;
  if (!("children" in node)) return null;
  for (const child of node.children) {
    const found = isInTextBlock(child, target, here);
    if (found !== null) return found;
  }
  return null;
};

const citationMarkStart = (
  document: MarkdownDocument,
  highlights: ReadonlyMap<Nodes, CitationRange>,
): CitationMarkStart | null => {
  for (const [blockIndex, block] of document.blocks.entries()) {
    for (const leaf of blockCitationText(block.node).leaves) {
      const range = highlights.get(leaf.node);
      if (range === undefined) continue;
      // A block that the isolated page draws, such as prose with math, has no native text view.
      const inText =
        block.route === "native" && (isInTextBlock(block.node, leaf.node, false) ?? false);
      return { blockIndex, node: leaf.node, offset: range.start, inText };
    }
  }
  return null;
};

/** A line of a laid-out text view, as `onTextLayout` gives it. */
export type TextLine = { readonly text: string; readonly y: number; readonly height: number };

/** The line of a text view that shows the character at `offset`, or the last line. */
export const lineAt = (lines: readonly TextLine[], offset: number): TextLine | null => {
  let end = 0;
  for (const line of lines) {
    end += line.text.length;
    if (offset < end) return line;
  }
  return lines.at(-1) ?? null;
};

/** Math that the isolated page draws as a picture, so its value is not in the page text. */
const PICTURE_TYPES: ReadonlySet<string> = new Set(["inlineMath", "math"]);

/** A part of a cited passage, as a range of the citation text of one block without math. */
type BlockPassage = { readonly text: string; readonly start: number; readonly end: number };

/**
 * The part of a cited passage in one block that the isolated page draws. The text is the citation
 * text of the block without math, which the page draws as pictures, and the page lines it up with
 * the text that it draws. Null when the block holds no part of the passage, or only math.
 */
const isolatedBlockPassage = (
  block: RootContent,
  highlights: ReadonlyMap<Nodes, CitationRange>,
): BlockPassage | null => {
  const { text, leaves } = blockCitationText(block);
  let pageText = "";
  let cursor = 0;
  let start: number | null = null;
  let end = 0;
  for (const leaf of leaves) {
    pageText += text.slice(cursor, leaf.start);
    cursor = leaf.end;
    if (PICTURE_TYPES.has(leaf.node.type)) continue;
    const range = highlights.get(leaf.node);
    if (range !== undefined) {
      start ??= pageText.length + range.start;
      end = pageText.length + range.end;
    }
    pageText += text.slice(leaf.start, leaf.end);
  }
  pageText += text.slice(cursor);
  if (start === null || pageText.slice(start, end).trim().length === 0) return null;
  return { text: pageText, start, end };
};

/** The part of a cited passage that the math page of a block marks. */
export type BlockPageMark = {
  readonly passage: BlockPassage;
  /** True for the block where the passage starts: it reports the place of the passage. */
  readonly reveals: boolean;
};

/** The marks of a cited passage in one block of a parsed text. */
export type BlockCitationMarks = {
  /** The marked part of the value of each node of the passage. */
  readonly highlights: ReadonlyMap<Nodes, CitationRange>;
  /** The start of the passage when a text view of this block shows it, or null. */
  readonly markStart: CitationMarkStart | null;
  /** The part of the passage that the math page of this block marks, or null. */
  readonly pageMark: BlockPageMark | null;
  /**
   * True for the block where the passage starts when no text view or math page of the block
   * reports the line of the start, such as a code block. The list brings the whole block into view.
   */
  readonly revealsBlock: boolean;
};

/** The marks of a cited passage in a parsed text. */
export type DocumentCitationMarks = {
  /** Where the passage starts. */
  readonly start: CitationMarkStart;
  /** The marks of each block that holds a part of the passage, by block index. */
  readonly blocks: ReadonlyMap<number, BlockCitationMarks>;
};

/**
 * The marks of the passage at `range` of the citation text of `document`, or null when the range
 * covers no text. Each block keeps its marks object, so a memoized block view renders again only
 * when its own marks change.
 */
export const documentCitationMarks = (
  document: MarkdownDocument,
  range: CitationRange,
): DocumentCitationMarks | null => {
  const highlights = citationHighlights(document, range);
  const start = citationMarkStart(document, highlights);
  if (start === null) return null;
  const blocks = new Map<number, BlockCitationMarks>();
  for (const index of highlightedBlocks(document, highlights)) {
    const block = document.blocks[index];
    // The math page finds and marks its part of the passage in the text that it draws.
    const passage = block?.route === "math" ? isolatedBlockPassage(block.node, highlights) : null;
    const starts = index === start.blockIndex;
    blocks.set(index, {
      highlights,
      markStart: starts && start.inText ? start : null,
      pageMark: passage === null ? null : { passage, reveals: starts },
      revealsBlock: starts && !start.inText && passage === null,
    });
  }
  return { start, blocks };
};

/** The marks of the block at `index`, or null for a block without a part of the passage. */
export const blockCitationMarks = (
  marks: DocumentCitationMarks | null,
  index: number,
): BlockCitationMarks | null => marks?.blocks.get(index) ?? null;
