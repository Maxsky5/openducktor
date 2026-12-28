import {
  isPlainUnifiedDiff,
  parseTerminalLines,
  readDiffLineTone,
  terminalColorValue,
} from "../sessions/messages/terminal-text";
import type { TerminalExcerpt } from "./terminal-excerpt";

/** One line of an excerpt preview. A line of a diff has the color of its tone. */
export type TerminalExcerptLine = { text: string; color: string | null };

/**
 * Strips one trailing line break that xterm appends to full-line selections so the line gutter
 * matches `firstRow..lastRow` without adding an extra empty line beyond `lastRow`.
 */
const previewTextForLines = (excerpt: TerminalExcerpt): string => {
  const expectedLineCount = excerpt.lastRow - excerpt.firstRow + 1;
  const raw = excerpt.text.replace(/\r\n/g, "\n");
  if (!raw.endsWith("\n")) return raw;
  const withoutTrailingBreak = raw.slice(0, -1);
  return withoutTrailingBreak.split("\n").length === expectedLineCount ? withoutTrailingBreak : raw;
};

/** The preview lines of an excerpt. An excerpt is selected text, so it has no terminal styles. */
export const terminalExcerptLines = (excerpt: TerminalExcerpt): TerminalExcerptLine[] => {
  const previewText = previewTextForLines(excerpt);
  const isDiff = isPlainUnifiedDiff(previewText);
  return parseTerminalLines(previewText).map((segments) => {
    const text = segments.map((segment) => segment.text).join("");
    const tone = isDiff ? readDiffLineTone(text) : null;
    return { text, color: tone && terminalColorValue({ kind: "tone", tone, bright: false }) };
  });
};
