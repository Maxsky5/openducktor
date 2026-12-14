import { describe, expect, test } from "bun:test";
import { inlineCodeLines, inlineCodeRuns } from "./inline-code-layout";
import { parseMarkdownDocument } from "./markdown-document";

const layout = (markdown: string, lines: string[], pad: string) => {
  const { blocks, definitions } = parseMarkdownDocument(markdown, null);
  const paragraph = blocks[0]?.node;
  if (paragraph?.type !== "paragraph") throw new Error("Expected a paragraph.");
  const runs = inlineCodeRuns(paragraph.children, definitions, pad);
  return inlineCodeLines(
    lines.map((text) => ({ text })),
    runs,
  ).map(({ parts }) => parts);
};

describe("inline code backgrounds", () => {
  test("rounds only the outside ends of wrapped code and resumes after it", () => {
    const pad = "\u202f";
    const lines = layout(
      "Run `bun test --watch` then `exit`.",
      [`Run ${pad}bun `, "test --wa", `tch${pad} then ${pad}exit${pad}.`],
      pad,
    );
    expect(
      lines.map((parts) =>
        parts
          .filter((part) => part.font === "code")
          .map(({ text, first, last }) => ({ text, first, last })),
      ),
    ).toEqual([
      [{ text: "bun ", first: true, last: false }],
      [{ text: "test --wa", first: false, last: false }],
      [
        { text: "tch", first: false, last: true },
        { text: "exit", first: true, last: true },
      ],
    ]);
  });

  test("uses the width of strong and linked text without painting linked code", () => {
    const pad = "\u2007";
    const lines = layout(
      "**Open** [`file.ts`][file] and `file.ts`.\n\n[file]: /path",
      [`Open file.ts and ${pad}file.ts${pad}.`],
      pad,
    );
    expect(lines[0]?.map(({ text, font }) => [text, font])).toEqual([
      ["Open", "strong"],
      [" ", "body"],
      ["file.ts", "linkCode"],
      [" and ", "body"],
      ["file.ts", "code"],
    ]);
  });

  test("does not paint an earlier layout while the paragraph is changing", () => {
    const pad = "\u202f";
    expect(layout("Use `new`.", [`Use ${pad}old${pad}.`], pad)).toEqual([]);
  });
});
