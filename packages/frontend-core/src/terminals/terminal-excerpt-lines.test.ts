import { describe, expect, test } from "bun:test";
import { terminalExcerptLines } from "./terminal-excerpt-lines";

const excerpt = (text: string, lastRow: number) => ({
  terminalName: "Build",
  firstRow: 1,
  lastRow,
  text,
});

describe("terminalExcerptLines", () => {
  test("gives one line per selected row without the line break that xterm appends", () => {
    expect(terminalExcerptLines(excerpt("one\r\n\r\ntwo\r\n", 3)).map((line) => line.text)).toEqual(
      ["one", "", "two"],
    );
  });

  test("colors only the changed lines of a diff", () => {
    const lines = terminalExcerptLines(excerpt("@@ -1 +1 @@\n-old\n+new\n same", 4));
    expect(lines.map((line) => line.color !== null)).toEqual([true, true, true, false]);
    expect(terminalExcerptLines(excerpt("-old\n+new", 2)).map((line) => line.color)).toEqual([
      null,
      null,
    ]);
  });
});
