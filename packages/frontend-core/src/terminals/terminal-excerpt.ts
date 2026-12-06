export type TerminalExcerpt = Readonly<{
  terminalName: string;
  firstRow: number;
  lastRow: number;
  text: string;
}>;

export type TerminalSelectionPosition = Readonly<{
  start: Readonly<{ x: number; y: number }>;
  end: Readonly<{ x: number; y: number }>;
}>;

export type TerminalSelectionMode = "linear" | "rectangular";

export type TerminalSelectionRows = Readonly<{
  firstRow: number;
  lastRow: number;
}>;

const isNonNegativeInteger = (value: number): boolean => Number.isSafeInteger(value) && value >= 0;
const isPositiveInteger = (value: number): boolean => Number.isSafeInteger(value) && value >= 1;

/**
 * Converts zero-based xterm buffer coordinates to inclusive one-based displayed rows.
 * Linear selections ending at column zero of a later row end on the previous displayed row;
 * rectangular selections include both endpoint rows.
 */
const resolveTerminalSelectionRows = (
  position: TerminalSelectionPosition,
  mode: TerminalSelectionMode,
): TerminalSelectionRows | null => {
  const { start, end } = position;
  if (
    !isNonNegativeInteger(start.x) ||
    !isNonNegativeInteger(start.y) ||
    !isNonNegativeInteger(end.x) ||
    !isNonNegativeInteger(end.y)
  ) {
    return null;
  }
  if (end.y < start.y) return null;
  if (start.y === end.y && start.x === end.x) return null;
  const firstRow = start.y + 1;
  let lastRow = end.y + 1;
  if (mode === "linear" && end.y > start.y && end.x === 0) {
    lastRow = end.y;
  }
  return { firstRow, lastRow };
};

export const isValidTerminalExcerpt = (excerpt: TerminalExcerpt): boolean =>
  excerpt.text.length > 0 &&
  isPositiveInteger(excerpt.firstRow) &&
  isPositiveInteger(excerpt.lastRow) &&
  excerpt.firstRow <= excerpt.lastRow;

/** Captures a frozen terminal excerpt from the exact xterm copy string and selection bounds. */
export const captureTerminalSelectionExcerpt = ({
  terminalName,
  text,
  position,
  mode,
}: {
  terminalName: string;
  text: string;
  position: TerminalSelectionPosition | undefined;
  mode: TerminalSelectionMode;
}): TerminalExcerpt | null => {
  if (text.length === 0 || !position) return null;
  const rows = resolveTerminalSelectionRows(position, mode);
  if (!rows) return null;
  return Object.freeze({
    terminalName,
    firstRow: rows.firstRow,
    lastRow: rows.lastRow,
    text,
  });
};

export const formatTerminalExcerptName = (terminalName: string): string =>
  terminalName.trim().length > 0 ? terminalName : "Terminal";

export const formatTerminalExcerptRowRange = (firstRow: number, lastRow: number): string =>
  firstRow === lastRow ? `line ${firstRow}` : `lines ${firstRow}-${lastRow}`;

export const formatTerminalExcerptSource = (
  excerpt: Pick<TerminalExcerpt, "terminalName" | "firstRow" | "lastRow">,
): string =>
  `${formatTerminalExcerptName(excerpt.terminalName)} (${formatTerminalExcerptRowRange(excerpt.firstRow, excerpt.lastRow)})`;

const longestRunOfChar = (value: string, charCode: number): number => {
  let longest = 0;
  let current = 0;
  for (let index = 0; index < value.length; index += 1) {
    if (value.charCodeAt(index) === charCode) {
      current += 1;
      if (current > longest) longest = current;
    } else {
      current = 0;
    }
  }
  return longest;
};

const BACKTICK_CHAR_CODE = 96;

/**
 * Formats one terminal excerpt as plain Markdown text for the agent. Separator newlines stay
 * outside the captured string, and the fence length exceeds any backtick run in the label or text.
 */
export const projectTerminalExcerptToText = (excerpt: TerminalExcerpt): string => {
  const source = formatTerminalExcerptSource(excerpt).replace(/[\r\n]+/g, " ");
  const fenceLength = Math.max(
    3,
    longestRunOfChar(source, BACKTICK_CHAR_CODE) + 1,
    longestRunOfChar(excerpt.text, BACKTICK_CHAR_CODE) + 1,
  );
  const fence = "`".repeat(fenceLength);
  return `Terminal output: ${source}\n${fence}\n${excerpt.text}\n${fence}`;
};

const TERMINAL_EXCERPT_OPEN = "<terminal_excerpt>";
const TERMINAL_EXCERPT_CLOSE = "</terminal_excerpt>";
const TERMINAL_EXCERPT_HEADER = /^Terminal output: (.+) \((?:line (\d+)|lines (\d+)-(\d+))\)$/;
const TERMINAL_EXCERPT_FENCE = /^`{3,}$/;

export type TerminalExcerptTextPart =
  | { kind: "text"; text: string }
  | { kind: "terminal_excerpt"; excerpt: TerminalExcerpt };

/**
 * Formats one terminal excerpt inline as a tagged block for sent user messages so desktop and
 * mobile transcripts can render it as an inline chip while the agent reads the Markdown block.
 */
export const formatTerminalExcerptMessage = (excerpt: TerminalExcerpt): string =>
  `${TERMINAL_EXCERPT_OPEN}\n${projectTerminalExcerptToText(excerpt)}\n${TERMINAL_EXCERPT_CLOSE}`;

const parseInlineExcerptAt = (
  text: string,
  bodyStart: number,
): { excerpt: TerminalExcerpt; end: number } | null => {
  const headerEnd = text.indexOf("\n", bodyStart);
  if (headerEnd < 0) return null;
  const headerMatch = TERMINAL_EXCERPT_HEADER.exec(text.slice(bodyStart, headerEnd));
  if (!headerMatch) return null;
  const terminalName = headerMatch[1] ?? "";
  const singleRow = headerMatch[2];
  const firstRow = Number(singleRow ?? headerMatch[3]);
  const lastRow = Number(singleRow ?? headerMatch[4]);

  const fenceStart = headerEnd + 1;
  const fenceEnd = text.indexOf("\n", fenceStart);
  if (fenceEnd < 0) return null;
  const fence = text.slice(fenceStart, fenceEnd);
  if (!TERMINAL_EXCERPT_FENCE.test(fence)) return null;

  const contentStart = fenceEnd + 1;
  const closeFence = `\n${fence}`;
  const closeFenceIndex = text.indexOf(closeFence, contentStart);
  if (closeFenceIndex < 0) return null;

  const closeTagStart = closeFenceIndex + closeFence.length;
  const closeSuffix = `\n${TERMINAL_EXCERPT_CLOSE}`;
  if (!text.startsWith(closeSuffix, closeTagStart)) return null;

  const excerpt: TerminalExcerpt = {
    terminalName,
    firstRow,
    lastRow,
    text: text.slice(contentStart, closeFenceIndex),
  };
  if (!isValidTerminalExcerpt(excerpt)) return null;

  return { excerpt, end: closeTagStart + closeSuffix.length };
};

/**
 * Splits a message string into ordered plain-text runs and inline `<terminal_excerpt>` blocks.
 * Fence-aware parsing ensures closing tags inside captured terminal output stay literal text.
 */
export const splitTextWithTerminalExcerpts = (text: string): TerminalExcerptTextPart[] => {
  const openPrefix = `${TERMINAL_EXCERPT_OPEN}\n`;
  if (!text.includes(openPrefix)) {
    return text.length > 0 ? [{ kind: "text", text }] : [];
  }

  const parts: TerminalExcerptTextPart[] = [];
  let cursor = 0;
  let searchFrom = 0;

  while (searchFrom < text.length) {
    const openIndex = text.indexOf(openPrefix, searchFrom);
    if (openIndex < 0) break;

    const parsed = parseInlineExcerptAt(text, openIndex + openPrefix.length);
    if (!parsed) {
      searchFrom = openIndex + 1;
      continue;
    }

    if (openIndex > cursor) {
      parts.push({ kind: "text", text: text.slice(cursor, openIndex) });
    }
    parts.push({ kind: "terminal_excerpt", excerpt: parsed.excerpt });
    cursor = parsed.end;
    searchFrom = parsed.end;
  }

  if (cursor < text.length) {
    parts.push({ kind: "text", text: text.slice(cursor) });
  }
  return parts;
};
