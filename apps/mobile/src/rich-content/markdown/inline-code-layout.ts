import {
  formatSessionLink,
  parseSessionLink,
  type SessionAddress,
  sessionLinkLabel,
} from "@openducktor/contracts";
import {
  findBareSessionLinks,
  parseInlineCodeSessionLink,
} from "@openducktor/frontend-core/sessions/messages/session-links";
import bidiFactory, { type EmbeddingLevels } from "bidi-js";
import type { PhrasingContent } from "mdast";
import type { MarkdownDefinitions } from "./markdown-document";
import { plainText } from "./markdown-layout";

export type InlineFormat = {
  bold?: boolean;
  italic?: boolean;
  strike?: boolean;
  link?: string;
  code?: boolean;
  footnote?: boolean;
};

export type InlineRun = {
  /** The UTF-16 offset in the native paragraph, including its inline views. */
  start: number;
  text: string;
  format: InlineFormat;
  /** Extra spacing on the first and last graphemes, in multiples of the code inset. */
  before: number;
  after: number;
  /** Space beyond the padding already painted by the adjacent code boxes. */
  extraBefore?: boolean;
  extraAfter?: boolean;
  /** The space next to the first or last grapheme gives one inset back, so words keep their gap. */
  lendsBefore?: boolean | undefined;
  lendsAfter?: boolean | undefined;
  chip: { address: SessionAddress; title: string | null } | undefined;
};

export type InlineParagraph = {
  runs: InlineRun[];
  text: string;
  /** End of the last background in native text, or zero when there is no inline code. */
  codeEnd: number;
  embedding: EmbeddingLevels | null;
};

/** The visible text and its background share one ordered list of styled runs. */
export function inlineParagraph(
  nodes: readonly PhrasingContent[],
  definitions: MarkdownDefinitions,
  { chips, android }: { chips: boolean; android: boolean },
  open?: string | null,
  close?: string | null,
): InlineParagraph {
  const runs: InlineRun[] = [];
  let text = "";
  let codeEnd = 0;

  function append(value: string, format: InlineFormat, chip?: InlineRun["chip"]): void {
    if (!value) return;
    runs.push({
      start: text.length,
      text: value,
      format,
      before: 0,
      after: 0,
      chip,
    });
    text += value;
    if (isInlineCode(format)) codeEnd = text.length;
  }

  function session(address: SessionAddress, title: string | null, format: InlineFormat): void {
    if (!chips) {
      const link = formatSessionLink(address);
      append(title ?? link, { ...format, link });
      return;
    }
    // React Native represents each inline view with one object replacement character.
    append("\ufffc", format, { address, title });
  }

  function visit(children: readonly PhrasingContent[], format: InlineFormat): void {
    for (const node of children) {
      switch (node.type) {
        case "text": {
          if (format.link !== undefined) {
            append(node.value, format);
            break;
          }
          let cursor = 0;
          for (const link of findBareSessionLinks(node.value)) {
            append(node.value.slice(cursor, link.start), format);
            session(link.address, link.label, format);
            cursor = link.end;
          }
          append(node.value.slice(cursor), format);
          break;
        }
        case "strong":
          visit(node.children, { ...format, bold: true });
          break;
        case "emphasis":
          visit(node.children, { ...format, italic: true });
          break;
        case "delete":
          visit(node.children, { ...format, strike: true });
          break;
        case "link":
        case "linkReference": {
          const url = node.type === "link" ? node.url : definitions.get(node.identifier)?.url;
          if (url === undefined) {
            visit(node.children, format);
            break;
          }
          const address = parseSessionLink(url);
          if (address) {
            session(address, sessionLinkLabel(plainText(node), url), format);
          } else {
            visit(node.children, { ...format, link: url });
          }
          break;
        }
        case "inlineCode": {
          const parsed = format.link === undefined ? parseInlineCodeSessionLink(node) : null;
          if (parsed) {
            session(parsed.address, null, format);
            break;
          }
          append(node.value, { ...format, code: true });
          break;
        }
        case "inlineMath":
          append(node.value, { ...format, code: true });
          break;
        case "break":
          append("\n", format);
          break;
        case "image":
        case "imageReference":
          append(`[${node.alt || "Image"}]`, format);
          break;
        case "footnoteReference":
          append(node.label ?? node.identifier, { ...format, footnote: true });
          break;
        case "html":
          append(node.value, format);
      }
    }
  }

  if (open) append(open, {});
  visit(nodes, {});
  if (close) append(close, {});
  const embedding = codeEnd && /\P{ASCII}/u.test(text) ? bidi.getEmbeddingLevels(text) : null;
  if (codeEnd) reserveInsets(runs, android, embedding);
  return { runs, text, codeEnd, embedding };
}

export const isInlineCode = (format: InlineFormat | undefined): boolean =>
  format?.code === true && format.link === undefined;

const bidi = bidiFactory();
const isRtl = (embedding: EmbeddingLevels | null, offset: number): boolean =>
  (embedding?.levels[offset] ?? 0) % 2 === 1;

// iOS puts kerning after each glyph. Android divides it between both sides, so place
// the gap on surrounding prose. A space can absorb the whole inset. Punctuation needs
// one inset on each side to keep its ink clear of the code. The space on its other side then
// gives the second inset back, so the gap to the next word stays the width of a space.
function reserveInsets(
  runs: InlineRun[],
  android: boolean,
  embedding: EmbeddingLevels | null,
): void {
  for (const [i, run] of runs.entries()) {
    if (!isInlineCode(run.format)) continue;
    const prev = runs[i - 1];
    const next = runs[i + 1];
    const endsRtl = isRtl(embedding, run.start + run.text.length - 1);
    // Splitting a link label creates a second Android accessibility target.
    if (prev && !prev.text.endsWith("\n")) {
      if (android && prev.format.link !== undefined) run.before++;
      else if (!android && isRtl(embedding, run.start - 1) && !endsRtl) run.after++;
      else prev.after++;
    }
    if (next && !next.text.startsWith("\n")) {
      // When the next glyph is on the left, kerning the end of a Latin command
      // would put the gap on its right.
      if ((android || endsRtl || isRtl(embedding, next.start)) && next.format.link === undefined)
        next.before++;
      else run.after++;
    }
  }
  if (!android) return;
  for (const run of runs) {
    if (isInlineCode(run.format)) {
      // Android trims half the spacing from the first glyph at the edge of a line.
      if (run.start === 0 && run.text.length === 1 && run.after) run.after++;
      continue;
    }
    if (run.chip || (run.text.length === 1 && run.before && run.after)) continue;
    if (run.before && !run.text.startsWith(" ") && !isRtl(embedding, run.start)) {
      run.before++;
      if (run.text[1] === " ") run.lendsBefore = true;
      else run.extraBefore = true;
    }
    if (run.after && !run.text.endsWith(" ")) {
      run.after++;
      if (run.text.at(-2) === " ") run.lendsAfter = true;
      else run.extraAfter = true;
    }
  }
}

type SpacedPart = { start: number; text: string; insets: number };

/**
 * Splits a run at its spaced edges. `first` is the end of its first grapheme, and `last` is the
 * start of its last one. Each part has its letter spacing in multiples of the code inset.
 */
export function edgeSpacing(
  text: string,
  first: number,
  last: number,
  {
    before,
    after,
    lendsBefore = false,
    lendsAfter = false,
  }: Pick<InlineRun, "before" | "after" | "lendsBefore" | "lendsAfter">,
): SpacedPart[] {
  const edges = [
    { from: 0, to: first, insets: before },
    { from: first, to: first + 1, insets: lendsBefore ? -1 : 0 },
    { from: last - 1, to: last, insets: lendsAfter ? -1 : 0 },
    { from: last, to: text.length, insets: after },
  ].filter((edge) => edge.insets !== 0);
  const cuts = [
    ...new Set([0, text.length, ...edges.flatMap((edge) => [edge.from, edge.to])]),
  ].sort((a, b) => a - b);
  return cuts.slice(0, -1).map((start, index) => ({
    start,
    text: text.slice(start, cuts[index + 1]),
    insets: edges.reduce(
      (sum, edge) => (edge.from <= start && start < edge.to ? sum + edge.insets : sum),
      0,
    ),
  }));
}

type LinePart = {
  run: InlineRun;
  start: number;
  text: string;
  first: boolean;
  last: boolean;
  extraInsets: number;
};

type MeasuredLine = { text: string; x: number; y: number; width: number; height: number };

/** A streaming suffix can change native line metrics long after the last code box. */
export function codeMeasurements<T extends MeasuredLine>(
  previous: readonly T[],
  lines: readonly T[],
  codeEnd: number,
): readonly T[] {
  let length = 0;
  let count = 0;
  let changed = false;
  for (const line of lines) {
    if (length >= codeEnd) break;
    const old = previous[count];
    changed ||=
      old?.text !== line.text ||
      old.x !== line.x ||
      old.y !== line.y ||
      old.width !== line.width ||
      old.height !== line.height;
    length += line.text.length;
    count++;
  }
  return changed || count !== previous.length ? lines.slice(0, count) : previous;
}

function linePart(run: InlineRun, start: number, end: number, rtl = false): LinePart {
  const first = start === run.start;
  const last = end === run.start + run.text.length;
  return {
    run,
    start,
    text: run.text.slice(start - run.start, end - run.start),
    first: rtl ? last : first,
    last: rtl ? first : last,
    extraInsets: (first && run.extraBefore ? 1 : 0) + (last && run.extraAfter ? 1 : 0),
  };
}

// Native layout gives logical text per line. Only the background needs visual order.
// Resolve direction over the paragraph so a soft wrap retains its surrounding context.
function visualParts(
  parts: LinePart[],
  text: string,
  start: number,
  embedding: EmbeddingLevels,
): LinePart[] {
  const level = embedding.paragraphs.find((p) => p.end >= start)?.level ?? 0;
  // Trailing whitespace hangs outside the measured line. In RTL it would push
  // the first visible glyph to the right and give it a separate background.
  const visible = text.trimEnd();
  const indices = bidi.getReorderedIndices(visible, {
    levels: embedding.levels.subarray(start, start + visible.length),
    paragraphs: [{ start: 0, end: visible.length - 1, level }],
  });
  const owners = Array.from<InlineRun>({ length: text.length });
  for (const part of parts) {
    const from = part.start - start;
    owners.fill(part.run, from, from + part.text.length);
  }
  // Measure each visually contiguous span once. A change of script inside a
  // single code box can otherwise give its two halves different font heights.
  const ranges: { run: InlineRun; from: number; to: number; visualStart: number }[] = [];
  for (const [position, index] of indices.entries()) {
    const run = owners[index];
    if (!run) continue;
    const last = ranges.at(-1);
    if (last?.run === run) {
      last.from = Math.min(last.from, index);
      last.to = Math.max(last.to, index);
    } else {
      ranges.push({ run, from: index, to: index, visualStart: position });
    }
  }
  return ranges.map(({ run, from, to, visualStart }, i) => {
    const range = linePart(run, start + from, start + to + 1, isRtl(embedding, start + from));
    const visualEnd = ranges[i + 1]?.visualStart ?? indices.length;
    // A bidi boundary can put part of this run on the other side of a neighbor.
    if (visualEnd - visualStart !== range.text.length) {
      range.text = indices
        .slice(visualStart, visualEnd)
        .sort((a, b) => a - b)
        .map((index) => visible.charAt(index))
        .join("");
    }
    return range;
  });
}

/** Native line offsets and JS string offsets both count UTF-16 code units. */
export function inlineCodeLines<T extends { text: string }>(
  lines: readonly T[],
  paragraph: InlineParagraph,
) {
  const { runs, text, codeEnd, embedding } = paragraph;
  const result: { line: T; parts: LinePart[] }[] = [];
  let offset = 0;
  let index = 0;
  for (const line of lines) {
    // The last measured line can still belong to the previous streaming update.
    if (offset >= codeEnd || !text.startsWith(line.text, offset)) break;
    const start = offset;
    const lineEnd = start + line.text.length;
    const reorder = embedding?.levels.subarray(start, lineEnd).some((level) => level % 2 === 1);
    const end = reorder ? lineEnd : Math.min(lineEnd, codeEnd);
    let parts: LinePart[] = [];
    while (offset < end) {
      const run = runs[index];
      if (!run) break;
      const limit = run.start + run.text.length;
      const next = Math.min(end, limit);
      parts.push(linePart(run, offset, next));
      if (next === limit) index++;
      offset = next;
    }
    if (embedding && reorder) {
      parts = visualParts(parts, line.text, start, embedding);
    }
    const lastCode = parts.findLastIndex((part) => isInlineCode(part.run.format));
    if (lastCode >= 0) {
      parts.length = lastCode + 1;
      result.push({ line, parts });
    }
  }
  return result;
}
