import type { TerminalExcerpt } from "@openducktor/contracts";

export {
  formatTerminalExcerptName,
  formatTerminalExcerptRowRange,
  formatTerminalExcerptSource,
  type TerminalExcerpt,
} from "@openducktor/contracts";

export type TerminalSelectionPosition = Readonly<{
  start: Readonly<{ x: number; y: number }>;
  end: Readonly<{ x: number; y: number }>;
}>;

export type TerminalSelectionMode = "linear" | "rectangular";

const isPositiveInteger = (value: number): boolean => Number.isSafeInteger(value) && value >= 1;

export const isValidTerminalExcerpt = (excerpt: TerminalExcerpt): boolean =>
  excerpt.text.length > 0 &&
  isPositiveInteger(excerpt.firstRow) &&
  isPositiveInteger(excerpt.lastRow) &&
  excerpt.firstRow <= excerpt.lastRow;

/**
 * Captures a frozen terminal excerpt from the exact xterm copy string and selection bounds. It
 * converts zero-based xterm buffer coordinates to inclusive one-based displayed rows.
 */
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
  const { start, end } = position;
  // A linear selection that ends at column zero of a later row ends on the previous displayed row.
  const endsBeforeRow = mode === "linear" && end.y > start.y && end.x === 0;
  return Object.freeze({
    terminalName,
    firstRow: start.y + 1,
    lastRow: endsBeforeRow ? end.y : end.y + 1,
    text,
  });
};
