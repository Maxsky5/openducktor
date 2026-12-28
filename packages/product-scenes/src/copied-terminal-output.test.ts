import { describe, expect, test } from "bun:test";
import { ADD_TO_CHAT } from "./replicas/studio/TerminalOutput";
import { excerptRows } from "./replicas/transcript/ExcerptChip";
import { EXCERPT, OUTPUT, TERMINAL } from "./scenes/terminal-output/sample";
import { importProduct, readProductWords } from "./test-support/product-source";

type Excerpt = { terminalName: string; firstRow: number; lastRow: number; text: string };

// SAFETY: terminal-excerpt.ts exports these functions, and a missing export fails the test.
const {
  captureTerminalSelectionExcerpt,
  formatTerminalExcerptName,
  formatTerminalExcerptRowRange,
} = await importProduct<{
  captureTerminalSelectionExcerpt: (selection: {
    terminalName: string;
    text: string;
    position: { start: { x: number; y: number }; end: { x: number; y: number } };
    mode: "linear";
  }) => Excerpt | null;
  formatTerminalExcerptName: (name: string) => string;
  formatTerminalExcerptRowRange: (first: number, last: number) => string;
}>("packages/frontend-core/src/terminals/terminal-excerpt.ts");
const viewport = await readProductWords([
  "packages/frontend/src/features/terminals/terminal-viewport.tsx",
]);

const textOf = (row: number): string => (OUTPUT[row - 1] ?? []).map(({ text }) => text).join("");

describe("the copied terminal output", () => {
  test("the action of a selection has the label of the app", () => {
    expect(viewport).toContain(`${ADD_TO_CHAT} </Button>`);
  });

  test("the chip shows the rows that the app captures from the selection", () => {
    const rows = Array.from({ length: EXCERPT.last - EXCERPT.first + 1 }, (_, index) =>
      textOf(EXCERPT.first + index),
    );
    const excerpt = captureTerminalSelectionExcerpt({
      terminalName: TERMINAL,
      text: rows.join("\n"),
      position: {
        start: { x: 0, y: EXCERPT.first - 1 },
        end: { x: rows.at(-1)?.length ?? 0, y: EXCERPT.last - 1 },
      },
      mode: "linear",
    });
    if (!excerpt) throw new Error("The app captures no excerpt from the selection.");
    expect(EXCERPT).toEqual({
      terminal: formatTerminalExcerptName(excerpt.terminalName),
      first: excerpt.firstRow,
      last: excerpt.lastRow,
    });
    expect(excerptRows(EXCERPT)).toBe(
      formatTerminalExcerptRowRange(excerpt.firstRow, excerpt.lastRow),
    );
    expect(excerptRows({ ...EXCERPT, last: EXCERPT.first })).toBe(
      formatTerminalExcerptRowRange(excerpt.firstRow, excerpt.firstRow),
    );
  });
});
