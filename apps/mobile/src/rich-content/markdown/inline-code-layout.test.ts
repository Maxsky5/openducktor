import { describe, expect, test } from "bun:test";
import {
  inlineCodeLines,
  inlineParagraph,
  isInlineCode,
  type InlineParagraph,
} from "./inline-code-layout";
import { parseMarkdownDocument } from "./markdown-document";

const session = "openducktor://session?workspace=demo&kind=workspace&session=review";

function paragraph(markdown: string, { chips = true, android = false, quoted = false } = {}) {
  const { blocks, definitions } = parseMarkdownDocument(markdown, null);
  const node = blocks[0]?.node;
  if (node?.type !== "paragraph") throw new Error("Expected a paragraph.");
  return inlineParagraph(
    node.children,
    definitions,
    { chips, android },
    quoted ? "“" : null,
    quoted ? "”" : null,
  );
}

function layout(source: InlineParagraph, ...lines: string[]) {
  return inlineCodeLines(
    lines.map((text) => ({ text })),
    source,
  ).map(({ parts }) => parts);
}

describe("inline code backgrounds", () => {
  test("keeps the measured session attachments separate from identically named code", () => {
    const source = paragraph(`[id](${session}) \`id\` [id](${session}) \`id\`.`);
    const native = "\ufffc id \ufffc id.";
    expect(source.text).toBe(native);
    const parts = layout(source, native)[0] ?? [];
    expect(
      parts.filter((part) => part.run.chip).map(({ run }) => [run.start, run.chip?.title]),
    ).toEqual([
      [0, "id"],
      [5, "id"],
    ]);
    expect(
      parts.filter((part) => isInlineCode(part.run.format)).map(({ run }) => run.start),
    ).toEqual([2, 7]);
  });

  test("keeps the native offsets of bare links, hard breaks and surrogate pairs", () => {
    const source = paragraph(`Go ${session}  \n📎 \`file.ts\``);
    expect(source.text).toBe("Go \ufffc\n📎 file.ts");
    const parts = layout(source, "Go \ufffc\n", "📎 file.ts");
    expect(parts).toHaveLength(1);
    expect(parts[0]?.at(-1)?.run.start).toBe(8);
  });

  test("uses a text link when a view cannot show session chips", () => {
    const source = paragraph(`[Review](${session}) \`config\``, { chips: false });
    expect(source.text).toBe("Review config");
    expect(source.runs[0]?.format.link).toBe(session);
  });

  test("rounds only the outside ends of wrapped code and resumes after it", () => {
    const source = paragraph("Run `bun test --watch` then `exit`.");
    const parts = layout(source, "Run bun ", "test --wa", "tch then exit.");
    expect(
      parts.map((line) =>
        line
          .filter((part) => isInlineCode(part.run.format))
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

  test("shares nested styles and excludes linked code from the background", () => {
    const source = paragraph("**Open *this*** [`file.ts`][file] and `file.ts`.\n\n[file]: /path", {
      quoted: true,
    });
    expect(source.text).toBe("“Open this file.ts and file.ts.”");
    expect(source.runs.find((run) => run.text === "this")?.format).toEqual({
      bold: true,
      italic: true,
    });
    expect(
      source.runs.filter((run) => run.text === "file.ts").map((run) => isInlineCode(run.format)),
    ).toEqual([false, true]);
    expect(paragraph("[`file.ts`](/path)").codeEnd).toBe(0);
  });

  test("reserves spacing on punctuation without adding characters to selectable text", () => {
    const markdown = "`foo`:`bar` and `✓`.";
    const android = paragraph(markdown, { android: true });
    const ios = paragraph(markdown);
    expect(ios.text).toBe("foo:bar and ✓.");
    expect(android.text).toBe(ios.text);
    expect(android.runs.find((run) => run.text === ":")).toMatchObject({ before: 1, after: 1 });
    expect(ios.runs.find((run) => run.text === "foo")).toMatchObject({ after: 1 });
  });

  test("counts extra Android spacing only on the line that contains the punctuation", () => {
    const source = paragraph("`x`, then (`y`) and more", { android: true });
    const [first, second] = layout(source, "x, then ", "(y) and ", "more");
    expect(first?.map((part) => part.text)).toEqual(["x"]);
    expect(second?.map((part) => [part.text, part.extraInsets])).toEqual([
      ["(", 1],
      ["y", 0],
    ]);
    expect(source.codeEnd).toBe("x, then (y".length);
  });

  test("reserves both edges of a chip between adjacent code spans", () => {
    const source = paragraph(`\`first\`[id](${session})\`last\``, { android: true });
    expect(source.text).toBe("first\ufffclast");
    expect(source.runs[1]).toMatchObject({ start: 5, before: 1, after: 1, chip: { title: "id" } });
  });

  test("keeps completed lines and drops obsolete native positions after a streaming update", () => {
    const source = paragraph("Use `same` then `new`.");
    const parts = layout(source, "Use same ", "then old.");
    expect(parts).toHaveLength(1);
    expect(parts[0]?.at(-1)?.text).toBe("same");
  });
});
