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
