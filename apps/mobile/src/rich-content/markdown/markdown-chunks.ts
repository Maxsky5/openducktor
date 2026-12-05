/**
 * Splits a long Markdown text into chunks at blank lines between top-level blocks, so a list can
 * show a long message as several rows and parse only the rows that it renders. Each chunk parses
 * to the same blocks as its part of the whole text:
 *
 * - A chunk starts only on a complete line that follows a blank line, outside fenced code and
 *   math, and that cannot continue the block before the blank line: indented content, a list
 *   item, a quote, a table row, or raw HTML.
 * - The stream splitter keeps text with link or footnote definitions whole because a definition
 *   can change references in other blocks. It also keeps raw HTML that can hold blank lines whole.
 */
export type MarkdownChunk = {
  /** The offset of the chunk in the whole text. */
  readonly start: number;
  readonly text: string;
  /** The link definitions at the end of complete Markdown, for its earlier chunks. */
  readonly definitionSource?: string;
};

/** Keep a list row small enough to parse and mount during a screen transition. */
export const VIEWPORT_MARKDOWN_CHUNK_SIZE = 1024;

export type MarkdownChunkRow = {
  chunk: MarkdownChunk;
  previous: MarkdownChunk | undefined;
  hasFollowingBlocks: boolean;
};

export const markdownChunkRows = (chunks: readonly MarkdownChunk[]): MarkdownChunkRow[] =>
  chunks.map((chunk, index) => ({
    chunk,
    previous: chunks[index - 1],
    hasFollowingBlocks: index < chunks.length - 1,
  }));

/** The chunks of a text, kept to split the next text of a stream from its last chunk. */
export type MarkdownChunks = {
  readonly markdown: string;
  readonly chunks: readonly MarkdownChunk[];
};

const FENCE = /^ {0,3}(`{3,}|~{3,}|\${2,})/;
const CLOSING_FENCE = /^ {0,3}(`{3,}|~{3,}|\${2,})[ \t]*$/;
const RAW_HTML_BLOCK = /^ {0,3}<(?:script|pre|style|textarea|!--|\?|![A-Za-z]|!\[CDATA\[)/im;
const CONTINUES_BLOCK = /^(?:[ \t]|[-+*](?:[ \t]|$)|\d{1,9}[.)](?:[ \t]|$)|[>|<])/;

// Definitions can start inside a list or quote. A parser also strips a BOM at the start of a chunk.
const lineKeepsWhole = (line: string): boolean =>
  line.includes("]:") || line.includes("\uFEFF") || RAW_HTML_BLOCK.test(line);

const keepsWholeOutsideFences = (markdown: string, from: number): boolean => {
  let fence: string | null = null;
  let lineStart = from;
  while (lineStart <= markdown.length) {
    const lineFeed = markdown.indexOf("\n", lineStart);
    const carriageReturn = markdown.indexOf("\r", lineStart);
    const hasBreak = lineFeed !== -1 || carriageReturn !== -1;
    const endsAtCarriageReturn =
      carriageReturn !== -1 && (lineFeed === -1 || carriageReturn < lineFeed);
    const lineEnd = hasBreak ? (endsAtCarriageReturn ? carriageReturn : lineFeed) : markdown.length;
    const line = markdown.slice(lineStart, lineEnd);
    if (fence !== null) {
      if (closesFence(line, fence)) fence = null;
    } else {
      if (lineKeepsWhole(line)) return true;
      fence = FENCE.exec(line)?.[1] ?? null;
    }
    if (!hasBreak) break;
    const isCrLf = endsAtCarriageReturn && lineFeed === lineEnd + 1;
    lineStart = lineEnd + (isCrLf ? 2 : 1);
  }
  return false;
};

const closesFence = (line: string, fence: string): boolean => {
  const closing = CLOSING_FENCE.exec(line)?.[1];
  return closing !== undefined && closing[0] === fence[0] && closing.length >= fence.length;
};

/** The chunks of `markdown` from `from`, where a chunk starts outside any fence. */
const splitFrom = (markdown: string, from: number, size: number): MarkdownChunk[] => {
  const chunks: MarkdownChunk[] = [];
  let chunkStart = from;
  let fence: string | null = null;
  let afterBlank = false;
  let lineStart = from;
  let lineFeed = markdown.indexOf("\n", from);
  let carriageReturn = markdown.indexOf("\r", from);
  // The last line can still grow while text streams, so no chunk starts on it.
  while (lineFeed !== -1 || carriageReturn !== -1) {
    const endsAtCarriageReturn =
      carriageReturn !== -1 && (lineFeed === -1 || carriageReturn < lineFeed);
    const lineEnd = endsAtCarriageReturn ? carriageReturn : lineFeed;
    const isCrLf = endsAtCarriageReturn && lineFeed === lineEnd + 1;
    const line = markdown.slice(lineStart, lineEnd);
    if (fence !== null) {
      if (closesFence(line, fence)) fence = null;
    } else if (!/[^ \t]/.test(line)) {
      afterBlank = true;
    } else {
      if (afterBlank && lineStart - chunkStart >= size && !CONTINUES_BLOCK.test(line)) {
        // Check the whole document at its first split. A suffix has already been checked.
        if (chunkStart === 0 && keepsWholeOutsideFences(markdown, 0)) break;
        chunks.push({ start: chunkStart, text: markdown.slice(chunkStart, lineStart) });
        chunkStart = lineStart;
      }
      afterBlank = false;
      fence = FENCE.exec(line)?.[1] ?? null;
    }
    lineStart = lineEnd + (isCrLf ? 2 : 1);
    if (endsAtCarriageReturn) carriageReturn = markdown.indexOf("\r", lineStart);
    if (!endsAtCarriageReturn || isCrLf) lineFeed = markdown.indexOf("\n", lineStart);
  }
  chunks.push({ start: chunkStart, text: markdown.slice(chunkStart) });
  return chunks;
};

/**
 * The chunks of `markdown`, each at least `size` characters long except the last one. Pass the
 * chunks of the text before it while it streams: a text that grows at its end keeps the earlier
 * chunks and splits again only from its last chunk.
 */
export const splitMarkdownChunks = (
  markdown: string,
  size: number,
  previous: MarkdownChunks | null = null,
): MarkdownChunks => {
  if (previous?.markdown === markdown) return previous;
  const kept = previous !== null && markdown.startsWith(previous.markdown) ? previous.chunks : null;
  const last = kept?.at(-1);
  if (kept === null || last === undefined || kept.length === 1) {
    return { markdown, chunks: splitFrom(markdown, 0, size) };
  }
  // The earlier chunks have no definitions, so only the text from the last chunk can add one.
  if (keepsWholeOutsideFences(markdown, last.start)) {
    return { markdown, chunks: [{ start: 0, text: markdown }] };
  }
  return { markdown, chunks: [...kept.slice(0, -1), ...splitFrom(markdown, last.start, size)] };
};
