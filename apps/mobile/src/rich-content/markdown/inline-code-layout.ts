import {
  findSessionLinks,
  formatSessionLink,
  parseSessionLink,
  type SessionAddress,
  sessionLinkLabel,
} from "@openducktor/contracts";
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
  chip: { address: SessionAddress; title: string | null } | undefined;
};

export type InlineParagraph = {
  runs: InlineRun[];
  text: string;
  /** End of the last background in native text, or zero when there is no inline code. */
  codeEnd: number;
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
          let cursor = 0;
          for (const link of findSessionLinks(node.value)) {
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
        case "inlineCode":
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
  if (codeEnd) reserveInsets(runs, android);
  return { runs, text, codeEnd };
}

export const isInlineCode = (format: InlineFormat | undefined): boolean =>
  format?.code === true && format.link === undefined;

// iOS puts kerning after each glyph. Android divides it between both sides, so place
// the gap on surrounding prose. A space can absorb the whole inset. Punctuation needs
// one inset on each side to keep its ink clear of the code.
function reserveInsets(runs: InlineRun[], android: boolean): void {
  for (const [i, run] of runs.entries()) {
    if (!isInlineCode(run.format)) continue;
    const prev = runs[i - 1];
    const next = runs[i + 1];
    if (prev && !prev.text.endsWith("\n")) prev.after++;
    if (next && !next.text.startsWith("\n")) {
      if (android) next.before++;
      else run.after++;
    }
  }
  if (!android) return;
  for (const run of runs) {
    if (run.chip || (run.text.length === 1 && run.before && run.after)) continue;
    if (run.before && !run.text.startsWith(" ")) run.before = 2;
    if (run.after && !run.text.endsWith(" ")) run.after = 2;
  }
}

type LinePart = {
  run: InlineRun;
  text: string;
  first: boolean;
  last: boolean;
  extraInsets: number;
};

/** Native line offsets and JS string offsets both count UTF-16 code units. */
export function inlineCodeLines<T extends { text: string }>(
  lines: readonly T[],
  paragraph: InlineParagraph,
) {
  const { runs, text, codeEnd } = paragraph;
  const result: { line: T; parts: LinePart[] }[] = [];
  let offset = 0;
  let index = 0;
  for (const line of lines) {
    // The last measured line can still belong to the previous streaming update.
    if (offset >= codeEnd || !text.startsWith(line.text, offset)) break;
    const end = Math.min(offset + line.text.length, codeEnd);
    const parts: LinePart[] = [];
    let throughCode = 0;
    while (offset < end) {
      const run = runs[index];
      if (!run) break;
      const limit = run.start + run.text.length;
      const next = Math.min(end, limit);
      const first = offset === run.start;
      const last = next === limit;
      parts.push({
        run,
        text: text.slice(offset, next),
        first,
        last,
        // The code box already occupies one inset at each end.
        extraInsets: (first && run.before === 2 ? 1 : 0) + (last && run.after === 2 ? 1 : 0),
      });
      if (isInlineCode(run.format)) throughCode = parts.length;
      if (next === limit) index++;
      offset = next;
    }
    if (throughCode) {
      parts.length = throughCode;
      result.push({ line, parts });
    }
  }
  return result;
}
