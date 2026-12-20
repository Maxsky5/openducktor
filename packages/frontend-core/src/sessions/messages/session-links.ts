/**
 * Session links in Markdown and plain text, read from the app's mdast tree so inline code,
 * fenced or indented code, link labels, link definitions, math, and raw HTML follow the same
 * CommonMark and GFM rules as the desktop and mobile renderers.
 */
import {
  mayHoldSessionLink,
  parseSessionLink,
  SESSION_LINK_PREFIX,
  type SessionAddress,
} from "@openducktor/contracts";
import type { InlineCode, Nodes, Root, RootContent } from "mdast";
import { fromMarkdown, type Options } from "mdast-util-from-markdown";
import { gfmFromMarkdown } from "mdast-util-gfm";
import { mathFromMarkdown } from "mdast-util-math";
import { gfm } from "micromark-extension-gfm";
import { math } from "micromark-extension-math";

/** One session link in a text. `start` and `end` cover the whole Markdown link, code span, or URL. */
export type SessionLinkMatch = {
  start: number;
  end: number;
  href: string;
  /** The label of a Markdown link, or null for an autolink, bare URL, or inline-code link. */
  label: string | null;
  address: SessionAddress;
};

type SourceRange = { start: number; end: number };

type ParsedBlock = {
  readonly start: number;
  readonly end: number;
  readonly type: RootContent["type"];
  readonly matches: readonly SessionLinkMatch[];
};

type CachedScan = {
  readonly text: string;
  readonly blocks: readonly ParsedBlock[];
  readonly matches: readonly SessionLinkMatch[];
};

// Strip GFM's post-parse autolink-literal transform because it splits text nodes without positions.
// Micromark's `gfm()` still tokenizes GFM autolinks with exact positions.
const GFM_FROM_MARKDOWN = gfmFromMarkdown().map((extension) => {
  if (extension.transforms === undefined) return extension;
  const copy = { ...extension };
  delete copy.transforms;
  return copy;
});

// Single-dollar spans like "$review ... $build" or "$5 ... $10" are prose, not math.
const SESSION_LINK_MARKDOWN_PARSE_OPTIONS: Options = {
  extensions: [gfm(), math({ singleDollarTextMath: false })],
  mdastExtensions: [GFM_FROM_MARKDOWN, mathFromMarkdown()],
};

// Match the bare-URL character rules and forbid control characters so an inline-code session link
// stays a single-line standalone URL and cannot close a Markdown `<...>` autolink early.
const UNSAFE_INLINE_CODE_LINK_CHAR = /[\s<>()[\]`"'\p{Cc}]/u;

/**
 * Reads a session link that makes up the whole single-line text of an inline code node, or returns
 * null for multiline code, code with other text, or unsafe URL delimiters.
 */
export const parseInlineCodeSessionLink = (
  node: InlineCode,
): { href: string; address: SessionAddress } | null => {
  if (node.position !== undefined && node.position.start.line !== node.position.end.line) {
    return null;
  }
  if (!mayHoldSessionLink(node.value) || /[\r\n]/.test(node.value)) return null;
  const href = node.value.trim();
  if (UNSAFE_INLINE_CODE_LINK_CHAR.test(href)) return null;
  const address = parseSessionLink(href);
  return address === null ? null : { href, address };
};

const BARE_URL_PATTERN = /[a-zA-Z][a-zA-Z\d+.-]{0,31}:\/\/[^\s<>()[\]`"']+/g;
const TRAILING_PUNCTUATION = /[.,;:!?]+$/;
const BARE_URL_PREFIX = /[\w:+./`-]/;

/**
 * True when `start` sits directly after an unmatched opening backtick run and horizontal space
 * (such as a streaming padded code span) or inside a literal backtick pair (such as an escaped
 * `\`see url\`` example that remains in an mdast text node).
 */
const insideBacktickContext = (text: string, start: number): boolean => {
  let beforeSpace = start - 1;
  while (beforeSpace >= 0 && (text[beforeSpace] === " " || text[beforeSpace] === "\t")) {
    beforeSpace -= 1;
  }
  if (beforeSpace >= 0 && text[beforeSpace] === "`") return true;

  let index = 0;
  while (index < start) {
    const open = text.indexOf("`", index);
    if (open < 0 || open >= start) return false;
    let runEnd = open + 1;
    while (runEnd < text.length && text[runEnd] === "`") runEnd += 1;
    const run = text.slice(open, runEnd);
    const close = text.indexOf(run, runEnd);
    if (close < 0) return false;
    if (start >= runEnd && start < close) return true;
    index = close + run.length;
  }
  return false;
};

/** Finds standalone bare session URLs in plain text that has already been parsed from Markdown. */
export const findBareSessionLinks = (text: string): SessionLinkMatch[] => {
  if (!mayHoldSessionLink(text)) return [];
  const hasBacktick = text.includes("`");
  const matches: SessionLinkMatch[] = [];
  for (const match of text.matchAll(BARE_URL_PATTERN)) {
    const raw = match[0];
    if (!raw.startsWith(SESSION_LINK_PREFIX)) continue;
    const start = match.index;
    const previous = start > 0 ? text[start - 1] : undefined;
    if (previous !== undefined && BARE_URL_PREFIX.test(previous)) continue;
    if (hasBacktick && insideBacktickContext(text, start)) continue;
    const href = raw.replace(TRAILING_PUNCTUATION, "");
    const address = parseSessionLink(href);
    if (address === null) continue;
    matches.push({ start, end: start + href.length, href, label: null, address });
  }
  return matches;
};

const nodeOffsets = (node: Nodes, offsetShift: number): SourceRange | null => {
  const start = node.position?.start.offset;
  const end = node.position?.end.offset;
  return start === undefined || end === undefined
    ? null
    : { start: start + offsetShift, end: end + offsetShift };
};

const plainText = (node: Nodes): string => {
  if (node.type === "html") return "";
  if ("value" in node) return node.value;
  if (node.type === "image" || node.type === "imageReference") return node.alt ?? "";
  if ("children" in node) return node.children.map(plainText).join("");
  return "";
};

const readDefinitions = (root: Root): Map<string, string> => {
  const definitions = new Map<string, string>();
  const visit = (node: Nodes): void => {
    // The first definition of an identifier wins, as in CommonMark.
    if (node.type === "definition" && !definitions.has(node.identifier)) {
      definitions.set(node.identifier, node.url);
      return;
    }
    if ("children" in node) {
      for (const child of node.children) visit(child);
    }
  };
  visit(root);
  return definitions;
};

const parseSliceBlocks = (fullText: string, baseOffset: number): ParsedBlock[] => {
  const slice = baseOffset === 0 ? fullText : fullText.slice(baseOffset);
  // Micromark drops a leading UTF-8 BOM at document start, shifting every offset left by 1.
  const offsetShift = baseOffset === 0 && fullText.charCodeAt(0) === 0xfeff ? 1 : baseOffset;
  const root = fromMarkdown(slice, SESSION_LINK_MARKDOWN_PARSE_OPTIONS);
  let definitions: Map<string, string> | null = null;
  const blocks: ParsedBlock[] = [];

  for (const block of root.children) {
    const blockRange = nodeOffsets(block, offsetShift);
    if (blockRange === null) continue;
    let lineStart = blockRange.start;
    while (
      lineStart > baseOffset &&
      fullText[lineStart - 1] !== "\n" &&
      fullText[lineStart - 1] !== "\r"
    ) {
      lineStart -= 1;
    }

    const blockMatches: SessionLinkMatch[] = [];
    const pushLink = (range: SourceRange, url: string, label: string | null): void => {
      const address = parseSessionLink(url);
      if (address === null) return;
      blockMatches.push({ ...range, href: url.trim(), label, address });
    };

    const visit = (node: Nodes): void => {
      switch (node.type) {
        case "code":
        case "definition":
        case "html":
        case "image":
        case "imageReference":
        case "inlineMath":
        case "math":
          return;
        case "link": {
          const range = nodeOffsets(node, offsetShift);
          if (range === null) return;
          const isAutolink = fullText[range.start] === "<" && fullText[range.end - 1] === ">";
          pushLink(range, node.url, isAutolink ? null : plainText(node));
          return;
        }
        case "linkReference": {
          definitions ??= readDefinitions(root);
          const url = definitions.get(node.identifier);
          if (url === undefined) break;
          const range = nodeOffsets(node, offsetShift);
          if (range !== null) pushLink(range, url, plainText(node));
          return;
        }
        case "inlineCode": {
          const range = nodeOffsets(node, offsetShift);
          if (range === null) return;
          const parsed = parseInlineCodeSessionLink(node);
          if (parsed !== null) {
            blockMatches.push({
              ...range,
              href: parsed.href,
              label: null,
              address: parsed.address,
            });
          }
          return;
        }
        case "text": {
          const range = nodeOffsets(node, offsetShift);
          if (range === null) return;
          // Scan the raw source slice so earlier escapes or entities keep exact offsets in `text`.
          for (const match of findBareSessionLinks(fullText.slice(range.start, range.end))) {
            blockMatches.push({
              ...match,
              start: range.start + match.start,
              end: range.start + match.end,
            });
          }
          return;
        }
        default:
          break;
      }
      if ("children" in node) {
        for (const child of node.children) visit(child);
      }
    };

    visit(block);
    blocks.push({ start: lineStart, end: blockRange.end, type: block.type, matches: blockMatches });
  }

  return blocks;
};

const BLANK_LINE = /(?:\r\n|\n|\r(?!\n))[ \t]*[\r\n]/;

/**
 * The first block index of a cached prefix that appended text can still change. A cut stays
 * independent of earlier blocks only after a blank line, not after a list, and not on an
 * interior BOM that `fromMarkdown` would strip as a document-start BOM.
 */
const reusableTailIndex = (previous: CachedScan, text: string): number => {
  const { blocks } = previous;
  let index = blocks.length - 1;
  if (index <= 0 || text.includes("]:")) return 0;
  while (index > 0) {
    const before = blocks[index - 1]!;
    const current = blocks[index]!;
    const gap = previous.text.slice(before.end, current.start);
    if (
      before.type !== "list" &&
      BLANK_LINE.test(gap) &&
      text.charCodeAt(current.start) !== 0xfeff
    ) {
      return index;
    }
    index -= 1;
  }
  return 0;
};

const MAX_CACHED_SCANS = 8;
const scanCache: CachedScan[] = [];

const storeScan = (entry: CachedScan, replaceIndex: number): void => {
  if (replaceIndex >= 0) scanCache.splice(replaceIndex, 1);
  else if (scanCache.length >= MAX_CACHED_SCANS) scanCache.shift();
  scanCache.push(entry);
};

/**
 * Finds the session links in a text: Markdown links, autolinks, bare URLs, and inline code spans
 * that hold only a single-line session URL. Links in fenced or indented code blocks, link
 * definitions, math blocks, raw HTML, and code spans with other text stay text, as do other URLs.
 */
export const findSessionLinks = (text: string): SessionLinkMatch[] => {
  if (!mayHoldSessionLink(text)) return [];

  for (let i = scanCache.length - 1; i >= 0; i -= 1) {
    const cached = scanCache[i]!;
    if (cached.text === text) {
      if (i !== scanCache.length - 1) storeScan(cached, i);
      return cached.matches.slice();
    }
  }

  let prefixIndex = -1;
  for (let i = scanCache.length - 1; i >= 0; i -= 1) {
    if (text.startsWith(scanCache[i]!.text)) {
      prefixIndex = i;
      break;
    }
  }

  let blocks: ParsedBlock[];
  if (prefixIndex >= 0) {
    const previous = scanCache[prefixIndex]!;
    const tailIndex = reusableTailIndex(previous, text);
    const tailStart = tailIndex > 0 ? (previous.blocks[tailIndex]?.start ?? 0) : 0;
    blocks =
      tailStart > 0
        ? [...previous.blocks.slice(0, tailIndex), ...parseSliceBlocks(text, tailStart)]
        : parseSliceBlocks(text, 0);
  } else {
    blocks = parseSliceBlocks(text, 0);
  }

  const matches = blocks.flatMap((block) => block.matches);
  storeScan({ text, blocks, matches }, prefixIndex);
  return matches.slice();
};
