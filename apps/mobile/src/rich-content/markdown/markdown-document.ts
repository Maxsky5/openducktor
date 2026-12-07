/**
 * Parses Markdown into top-level blocks with `mdast-util-from-markdown`, GFM, and math.
 *
 * Streamed text grows at its end. When the new text starts with the old text, the parse keeps
 * the blocks before the last block and parses only the rest. It also parses the block before the
 * last block when new text can join them: no blank line separates them, or that block is a list
 * that a new item can continue. A block whose start and text stay the same keeps its object, so
 * memoized rows skip a render.
 *
 * Link and footnote definitions change references in other blocks, so a text with a definition
 * always parses in full.
 */
import type { Code, Nodes, Paragraph, RootContent } from "mdast";
import { fromMarkdown, type Options } from "mdast-util-from-markdown";
import { gfmFromMarkdown } from "mdast-util-gfm";
import { mathFromMarkdown } from "mdast-util-math";
import { gfm } from "micromark-extension-gfm";
import { math } from "micromark-extension-math";
import { contentHash, createHostContentCache } from "../lru-cache";
import {
  type MarkdownChunk,
  splitMarkdownChunks,
  VIEWPORT_MARKDOWN_CHUNK_SIZE,
} from "./markdown-chunks";

/**
 * `math` and `diagram` blocks render in the isolated page view: `math` blocks show math, and
 * `diagram` blocks show a Mermaid diagram, which needs the larger diagram page.
 */
type MarkdownBlockRoute = "native" | "math" | "diagram";

export type MarkdownBlock = {
  /** The offset where the block starts. It is unique in one text and stays the same while text streams. */
  readonly key: string;
  readonly start: number;
  /** The block text, without the blank lines around it. */
  readonly source: string;
  readonly node: RootContent;
  readonly route: MarkdownBlockRoute;
  /**
   * True while the block ends the streamed text in a fenced code or math block without its
   * closing fence, also one inside a list or a quote. The fence text still grows, so it shows as
   * plain code until the fence closes, and the block stays native.
   */
  readonly streaming: boolean;
  /** True when the block defines a link or footnote target. */
  readonly definesTargets: boolean;
};

export type MarkdownDefinition = { readonly url: string; readonly title: string | null };

/** Link and image reference targets by their normalized identifier. */
export type MarkdownDefinitions = ReadonlyMap<string, MarkdownDefinition>;

export type MarkdownDocument = {
  readonly markdown: string;
  readonly blocks: readonly MarkdownBlock[];
  readonly definitions: MarkdownDefinitions;
};

const PARSE_OPTIONS: Options = {
  extensions: [gfm(), math()],
  mdastExtensions: [gfmFromMarkdown(), mathFromMarkdown()],
};

const NO_DEFINITIONS: MarkdownDefinitions = new Map();
const BLANK_LINE = /(?:\r\n|\n|\r(?!\n))[ \t]*[\r\n]/;
const TRAILING_BLANK_LINE = /(?:\r\n|\n|\r(?!\n))[ \t]*(?:\r\n|[\r\n])$/;
const LETTER_START = /^[A-Za-z]/;
const OPENING_FENCE = /^ {0,3}(`{3,}|~{3,}|\${2,})/;
// Quote markers and list indentation can come before a fence line in a container.
const CONTAINER_PREFIX = /^[\s>]*/;

export const parseMarkdownDocument = (
  markdown: string,
  previous: MarkdownDocument | null,
): MarkdownDocument => {
  if (previous?.markdown === markdown) return previous;
  const tailIndex = previous === null ? null : reusableTailIndex(previous, markdown);
  if (previous === null || tailIndex === null) return fullDocument(markdown);

  const tailStart = previous.blocks[tailIndex]?.start ?? 0;
  const tail = parseBlocks(markdown, tailStart);
  if (tail.some((block) => block.definesTargets)) return fullDocument(markdown);
  const blocks = previous.blocks.slice(0, tailIndex);
  for (const [index, block] of tail.entries()) {
    const old = previous.blocks[tailIndex + index];
    const unchanged =
      old !== undefined &&
      old.start === block.start &&
      old.source === block.source &&
      old.route === block.route &&
      old.streaming === block.streaming;
    blocks.push(unchanged ? old : block);
  }
  return { markdown, blocks, definitions: previous.definitions };
};

/** The index of the first previous block to parse again, or `null` for a full parse. */
const reusableTailIndex = (previous: MarkdownDocument, markdown: string): number | null => {
  const { blocks } = previous;
  const last = blocks.at(-1);
  if (last === undefined || !markdown.startsWith(previous.markdown)) return null;
  if (blocks.some((block) => block.definesTargets)) return null;
  const lastIndex = blocks.length - 1;
  const before = blocks[lastIndex - 1];
  if (before === undefined) return lastIndex;
  const gap = previous.markdown.slice(before.start + before.source.length, last.start);
  if (!BLANK_LINE.test(gap)) return lastIndex - 1;
  // An unindented letter after a blank line cannot start or continue a list item.
  const startsProse = last.node.type === "paragraph" && LETTER_START.test(last.source);
  return before.node.type === "list" && !startsProse ? lastIndex - 1 : lastIndex;
};

const fullDocument = (markdown: string, hasFollowingBlocks = false): MarkdownDocument => {
  const blocks = parseBlocks(markdown, 0, hasFollowingBlocks);
  return { markdown, blocks, definitions: readDefinitions(blocks) };
};

const MIN_PLAIN_PARAGRAPH_LENGTH = 2000;
// GFM can turn a bare www. address into a link.
const MARKUP_OR_OTHER_TEXT = /[^A-Za-z0-9 .,!?;'"()-]|www\./i;

/** Long single-line prose can use the same node that the parser makes. */
const plainParagraph = (text: string): Paragraph | null => {
  if (!LETTER_START.test(text) || MARKUP_OR_OTHER_TEXT.test(text)) {
    return null;
  }
  const value = text.trimEnd();
  const start = { line: 1, column: 1, offset: 0 };
  const endAt = (offset: number) => ({ line: 1, column: offset + 1, offset });
  // The paragraph's source includes trailing spaces. Its text child ends before them.
  return {
    type: "paragraph",
    position: { start, end: endAt(text.length) },
    children: [{ type: "text", value, position: { start, end: endAt(value.length) } }],
  };
};

const MIN_SIMPLE_CODE_FENCE_LENGTH = 2000;
const SIMPLE_FENCE = /^(`{3,}|~{3,})([\w.+#-]*)\n/;
const POSSIBLE_CLOSING_FENCE = /(?:^|\n) {0,3}(`{3,}|~{3,})[ \t]*(?=\n|$)/;

/** Restore source positions after parsing a document suffix. */
const offsetSourcePositions = (node: Nodes, offset: number, lines: number): void => {
  if (node.position) {
    const start = { ...node.position.start };
    const end = { ...node.position.end };
    for (const point of [start, end]) {
      point.line += lines;
      if (point.offset !== undefined) point.offset += offset;
    }
    node.position = { start, end };
  }
  if ("children" in node)
    for (const child of node.children) offsetSourcePositions(child, offset, lines);
};

/** An unindented code fence with a simple info string keeps its body as literal text. */
const simpleCodeFence = (text: string): RootContent[] | null => {
  if (text.length < MIN_SIMPLE_CODE_FENCE_LENGTH) return null;
  const opening = SIMPLE_FENCE.exec(text);
  if (opening === null) return null;
  const bodyStart = opening[0].length;
  const body = text.slice(bodyStart);
  if (body.includes("\0") || body.includes("\r")) return null;
  const closing = POSSIBLE_CLOSING_FENCE.exec(body);
  if (
    closing !== null &&
    (closing.index < MIN_SIMPLE_CODE_FENCE_LENGTH || !closing[1]!.startsWith(opening[1]!))
  ) {
    return null;
  }
  const end = closing === null ? text.length : bodyStart + closing.index + closing[0].length;
  const value =
    closing === null
      ? body.endsWith("\n")
        ? body.slice(0, -1)
        : body
      : body.slice(0, closing.index);

  let line = 2;
  let previousBreak = bodyStart - 1;
  for (
    let next = text.indexOf("\n", previousBreak + 1);
    next !== -1 && next < end;
    next = text.indexOf("\n", next + 1)
  ) {
    line += 1;
    previousBreak = next;
  }
  const code: Code = {
    type: "code",
    lang: opening[2] || null,
    meta: null,
    value,
    position: {
      start: { line: 1, column: 1, offset: 0 },
      end: { line, column: end - previousBreak, offset: end },
    },
  };
  if (end === text.length) return [code];

  // The suffix starts with the newline after the closing fence. Its columns are already correct.
  const suffix = fromMarkdown(text.slice(end), PARSE_OPTIONS).children;
  for (const node of suffix) offsetSourcePositions(node, end, line - 1);
  return [code, ...suffix];
};

/** Parse a suffix after a long, plain first paragraph that ends at a blank line. */
const plainParagraphBlocks = (text: string): RootContent[] | null => {
  if (text.length < MIN_PLAIN_PARAGRAPH_LENGTH) return null;
  const end = text.indexOf("\n");
  if (end === -1) {
    const paragraph = plainParagraph(text);
    return paragraph === null ? null : [paragraph];
  }
  if (end < MIN_PLAIN_PARAGRAPH_LENGTH || text[end + 1] !== "\n") return null;
  const paragraph = plainParagraph(text.slice(0, end));
  if (paragraph === null) return null;
  const suffix = fromMarkdown(text.slice(end), PARSE_OPTIONS).children;
  for (const node of suffix) offsetSourcePositions(node, end, 0);
  return [paragraph, ...suffix];
};

const parseBlocks = (
  markdown: string,
  tailStart: number,
  hasFollowingBlocks = false,
): MarkdownBlock[] => {
  const tail = markdown.slice(tailStart);
  const nodes =
    plainParagraphBlocks(tail) ??
    simpleCodeFence(tail) ??
    fromMarkdown(tail, PARSE_OPTIONS).children;
  return nodes.map((node, index) => {
    const position = node.position;
    if (position?.start.offset === undefined || position.end.offset === undefined) {
      throw new Error("The Markdown parser returned a block without a source position.");
    }
    let lineStart = position.start.offset;
    while (lineStart > 0 && tail[lineStart - 1] !== "\n" && tail[lineStart - 1] !== "\r") {
      lineStart -= 1;
    }
    const source = tail.slice(lineStart, position.end.offset);
    const facts = readBlockFacts(node);
    const streamingFence =
      !hasFollowingBlocks && index === nodes.length - 1 && endsInOpenFence(node, tail);
    const start = tailStart + lineStart;
    return {
      key: String(start),
      start,
      source,
      node,
      route: streamingFence ? "native" : facts.route,
      streaming: streamingFence,
      definesTargets: facts.definesTargets,
    };
  });
};

type BlockFacts = { route: MarkdownBlockRoute; definesTargets: boolean };

const readBlockFacts = (node: Nodes): BlockFacts => {
  const facts: BlockFacts = { route: "native", definesTargets: false };
  const visit = (current: Nodes): void => {
    if ((current.type === "math" || current.type === "inlineMath") && facts.route === "native") {
      facts.route = "math";
    }
    if (current.type === "code" && current.lang === "mermaid") facts.route = "diagram";
    if (current.type === "definition" || current.type === "footnoteDefinition") {
      facts.definesTargets = true;
    }
    if ("children" in current) for (const child of current.children) visit(child);
  };
  visit(node);
  return facts;
};

/** The last node in document order: the node itself, or the last descendant of its last child. */
export const lastDescendant = (node: Nodes): Nodes => {
  const child = "children" in node ? node.children.at(-1) : undefined;
  return child === undefined ? node : lastDescendant(child);
};

/**
 * True while the last block of a streamed text ends in a fenced code or math block without its
 * closing fence. The fence can be the block itself or the end of a list or quote. `text` is the
 * parsed text, which the node positions point into.
 */
const endsInOpenFence = (node: RootContent, text: string): boolean => {
  const fence = lastDescendant(node);
  if (fence.type !== "code" && fence.type !== "math") return false;
  const start = fence.position?.start.offset;
  const end = fence.position?.end.offset;
  if (start === undefined || end === undefined) {
    throw new Error("The Markdown parser returned a fence without a source position.");
  }
  const source = text.slice(start, end);
  const opening = OPENING_FENCE.exec(source)?.[1];
  if (opening === undefined) return false;
  const lastBreak = Math.max(source.lastIndexOf("\n"), source.lastIndexOf("\r"));
  if (lastBreak === -1) return true;
  const lastLine = source.slice(lastBreak + 1);
  const closing = (fence === node ? lastLine : lastLine.replace(CONTAINER_PREFIX, "")).trim();
  const fenceCharacter = opening.charAt(0);
  const closes =
    closing.startsWith(opening) && [...closing].every((character) => character === fenceCharacter);
  return !closes;
};

const readDefinitions = (blocks: readonly MarkdownBlock[]): MarkdownDefinitions => {
  if (!blocks.some((block) => block.definesTargets)) return NO_DEFINITIONS;
  const definitions = new Map<string, MarkdownDefinition>();
  const visit = (node: Nodes): void => {
    // The first definition of an identifier wins, as in CommonMark.
    if (node.type === "definition" && !definitions.has(node.identifier)) {
      definitions.set(node.identifier, { url: node.url, title: node.title ?? null });
    }
    if ("children" in node) for (const child of node.children) visit(child);
  };
  for (const block of blocks) if (block.definesTargets) visit(block.node);
  return definitions;
};

const MAX_CACHED_DOCUMENTS = 128;
const documents = createHostContentCache<string, MarkdownDocument>(MAX_CACHED_DOCUMENTS);
type CachedDefinitionChunk = {
  text: string;
  definitionSource: string;
  document: MarkdownDocument;
};
const definitionChunks = createHostContentCache<string, CachedDefinitionChunk>(
  MAX_CACHED_DOCUMENTS,
);

/**
 * Returns the parse of `markdown` from a bounded module cache. `revision` names the text source,
 * such as a message ID or a message ID with its text revision. The next text of the same
 * revision parses from the cached document, and a remounted view gets its parse back without
 * parsing again. Without a revision, the cache key is a hash of the text. A chunk before other
 * blocks reads its last block as part of the document, with no streaming fence.
 */
export const readMarkdownDocument = (
  markdown: string,
  revision: string | number | undefined,
  hasFollowingBlocks = false,
): MarkdownDocument => {
  const source = revision === undefined ? `text:${contentHash(markdown)}` : `revision:${revision}`;
  const key = hasFollowingBlocks ? `interior:${source}` : source;
  const cached = documents.get(key);
  if (cached?.markdown === markdown) return cached;
  const document = hasFollowingBlocks
    ? fullDocument(markdown, true)
    : parseMarkdownDocument(markdown, cached ?? null);
  documents.set(key, document);
  return document;
};

/** Share terminal link definitions when complete Markdown can split at its block boundaries. */
export const splitCompleteMarkdown = (
  markdown: string,
  revision: string,
): readonly MarkdownChunk[] => {
  const size = VIEWPORT_MARKDOWN_CHUNK_SIZE;
  if (markdown.length <= size) return [{ start: 0, text: markdown }];
  const marker = markdown.indexOf("]:");
  if (marker === -1) return splitMarkdownChunks(markdown, size).chunks;

  const definitionStart =
    Math.max(markdown.lastIndexOf("\n", marker), markdown.lastIndexOf("\r", marker)) + 1;
  const whole = [{ start: 0, text: markdown }];
  if (markdown[definitionStart] !== "[" || markdown.length - definitionStart > size) return whole;

  const body = markdown.slice(0, definitionStart);
  if (!TRAILING_BLANK_LINE.test(body)) return whole;
  const { chunks } = splitMarkdownChunks(body, size);
  if (chunks.length < 2) return whole;

  const last = chunks[chunks.length - 1]!;
  // Avoid parsing a large final block on the first draw.
  if (markdown.length - last.start > 2 * size) return whole;
  const lastChunk = { start: last.start, text: markdown.slice(last.start) };
  // Parse the suffix in place so code, container content, and footnotes keep their meaning.
  const suffixBlocks = readMarkdownChunk(lastChunk, revision, false).blocks.filter(
    (block) => block.start >= definitionStart - last.start,
  );
  if (
    suffixBlocks[0]?.start !== definitionStart - last.start ||
    suffixBlocks.some((block) => block.node.type !== "definition")
  ) {
    return whole;
  }
  const definitionSource = markdown.slice(definitionStart);
  return [...chunks.slice(0, -1).map((chunk) => ({ ...chunk, definitionSource })), lastChunk];
};

export const readMarkdownChunk = (
  chunk: MarkdownChunk,
  revision: string,
  hasFollowingBlocks: boolean,
): MarkdownDocument => {
  const key = `${revision}:${chunk.start}`;
  if (chunk.definitionSource === undefined) {
    return readMarkdownDocument(chunk.text, key, hasFollowingBlocks);
  }
  const cached = definitionChunks.get(key);
  if (cached && cached.text === chunk.text && cached.definitionSource === chunk.definitionSource) {
    return cached.document;
  }
  // The parser needs the definitions before it can recognize references in the visible text.
  const parsed = readMarkdownDocument(`${chunk.text}\n\n${chunk.definitionSource}`, key, true);
  const document: MarkdownDocument = {
    markdown: chunk.text,
    blocks: parsed.blocks.filter((block) => block.start < chunk.text.length),
    definitions: parsed.definitions,
  };
  definitionChunks.set(key, {
    text: chunk.text,
    definitionSource: chunk.definitionSource,
    document,
  });
  return document;
};
