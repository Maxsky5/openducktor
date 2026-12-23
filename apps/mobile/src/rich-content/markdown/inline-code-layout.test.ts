import { describe, expect, test } from "bun:test";
import {
  codeMeasurements,
  edgeSpacing,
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
    const source = paragraph(`[Review](${session}) \`${session}\` \`config\``, { chips: false });
    expect(source.text).toBe(`Review ${session} config`);
    expect(source.runs[0]?.format.link).toBe(session);
    expect(source.runs[2]?.format.link).toBe(session);
    expect(isInlineCode(source.runs[2]?.format)).toBe(false);
  });

  test("turns standalone single-line inline-code session links into chips and keeps multiline, escaped, mixed, or linked code", () => {
    const source = paragraph(
      `Check \`${session}\`, \`see ${session}\`, \`\n${session}\n\`, \\\`${session}\\\`, \\\`see ${session}\\\`, [\`${session}\`](https://example.com), and [\\\`${session}\\\`](https://example.com).`,
    );
    expect(source.text).toBe(
      `Check \ufffc, see ${session}, ${session}, \`${session}\`, \`see ${session}\`, ${session}, and \`${session}\`.`,
    );
    expect(source.runs.filter((run) => run.chip)).toEqual([
      expect.objectContaining({
        text: "\ufffc",
        chip: {
          address: { workspaceId: "demo", kind: "workspace", workspaceSessionId: "review" },
          title: null,
        },
      }),
    ]);
    expect(source.runs.filter((run) => isInlineCode(run.format)).map((run) => run.text)).toEqual([
      `see ${session}`,
      session,
    ]);
    expect(
      source.runs.filter((run) => run.format.link === "https://example.com").map((run) => run.text),
    ).toEqual([session, `\`${session}\``]);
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
    const source = paragraph("`x`, then a(`y`) and more", { android: true });
    const [first, second] = layout(source, "x, then ", "a(y) and ", "more");
    expect(first?.map((part) => part.text)).toEqual(["x"]);
    expect(second?.map((part) => [part.text, part.extraInsets])).toEqual([
      ["a(", 1],
      ["y", 0],
    ]);
    expect(source.codeEnd).toBe("x, then a(y".length);
  });

  test("the space next to Android punctuation gives its extra spacing back", () => {
    const source = paragraph("`x`, then (`y`)", { android: true });
    const between = source.runs[1];
    if (!between) throw new Error("Expected the text between the code spans.");
    const parts = edgeSpacing(between.text, 1, between.text.length - 1, between);
    expect(parts.map((part) => [part.text, part.insets])).toEqual([
      [",", 2],
      [" ", -1],
      ["then", 0],
      [" ", -1],
      ["(", 2],
    ]);
    expect(layout(source, "x, then (y)")[0]?.map((part) => part.extraInsets)).toEqual([0, 0, 0]);
  });

  test("one space between punctuation and code takes both insets", () => {
    const between = paragraph("`x`, `y`", { android: true }).runs[1];
    if (!between) throw new Error("Expected the text between the code spans.");
    expect(edgeSpacing(between.text, 1, 1, between)).toEqual([
      { start: 0, text: ",", insets: 2 },
      { start: 1, text: " ", insets: 0 },
    ]);
  });

  test("reserves both edges of a chip between adjacent code spans", () => {
    const source = paragraph(`\`first\`[id](${session})\`last\``, { android: true });
    expect(source.text).toBe("first\ufffclast");
    expect(source.runs[1]).toMatchObject({ start: 5, before: 1, after: 1, chip: { title: "id" } });
  });

  test("keeps the whole Android link label on the pressable text next to code", () => {
    for (const label of ["A", "Docs"]) {
      const link = `[${label}](https://example.com)`;
      const source = paragraph(`${link}\`run\`${link}`, { android: true });
      expect(source.text).toBe(`${label}run${label}`);
      expect(source.runs.map(({ text, before, after }) => [text, before, after])).toEqual([
        [label, 0, 0],
        ["run", 1, 1],
        [label, 0, 0],
      ]);
    }
  });

  test("counts the two adjacent iOS code edges once across emphasis and strong text", () => {
    const source = paragraph("`a`*`b`***`c`** and `end`");
    const parts = layout(source, source.text)[0] ?? [];
    expect(parts.map(({ text }) => text)).toEqual(["a", "b", "c", " and ", "end"]);
    expect(parts.map(({ extraInsets }) => extraInsets)).toEqual([0, 0, 0, 0, 0]);
    expect(source.runs.slice(0, 2).map((run) => run.after)).toEqual([2, 2]);
  });

  test("lays out code and its preceding visual text in RTL order without changing copy text", () => {
    for (const android of [true, false]) {
      const source = paragraph("ابدأ `npm` ثم `git status` الآن.", { android });
      expect(source.text).toBe("ابدأ npm ثم git status الآن.");
      const parts = layout(source, source.text)[0] ?? [];
      expect(parts.map(({ text }) => text)).toEqual([" الآن.", "git status", " ثم ", "npm"]);
    }
  });

  test("keeps paragraph direction across a soft wrap and excludes the hanging space", () => {
    const source = paragraph("שימוש `npm install --save` ואז `git`");
    const [first, second] = layout(source, "שימוש npm install ", "--save ואז git");
    expect(first?.map(({ text, first, last }) => [text, first, last])).toEqual([
      ["npm install", true, false],
    ]);
    expect(second?.map(({ text }) => text)).toEqual(["git", " ואז ", "--save"]);
  });

  test("rounds only the two outside edges of code that changes direction", () => {
    for (const text of ["abc אבג", "אבג abc", "abc אבג def"]) {
      const source = paragraph(`Use \`${text}\`.`);
      const code =
        layout(source, source.text)[0]?.filter(({ run }) => isInlineCode(run.format)) ?? [];
      expect(code).toHaveLength(1);
      expect(code[0]).toMatchObject({ text, first: true, last: true });
    }
  });

  test("measures each character only once when a number crosses a bidi boundary", () => {
    const source = paragraph("`xא1`1 and `ok`");
    const parts = layout(source, source.text)[0] ?? [];
    expect(parts.map((part) => part.text)).toEqual(["x1", "1", "א", " and ", "ok"]);
  });

  test("keeps the same measured lines as text streams below the last code box", () => {
    const line = { text: "Use id ", x: 0, y: 0, width: 48, height: 24 };
    const suffix = { ...line, y: 24, text: "then" };
    const previous = codeMeasurements([], [line, suffix], 6);
    expect(previous).toEqual([line]);
    const append = [{ ...line }, { ...suffix, text: "then continue" }];
    expect(codeMeasurements(previous, append, 6)).toBe(previous);
    expect(codeMeasurements(previous, append, 12)).toEqual(append);
    const resized = { ...line, width: 60 };
    expect(codeMeasurements(previous, [resized, suffix], 6)).toEqual([resized]);
    expect(codeMeasurements(previous, [{ ...line, text: "Use db " }], 6)).not.toBe(previous);
  });

  test("keeps completed lines and drops obsolete native positions after a streaming update", () => {
    const source = paragraph("Use `same` then `new`.");
    const parts = layout(source, "Use same ", "then old.");
    expect(parts).toHaveLength(1);
    expect(parts[0]?.at(-1)?.text).toBe("same");
  });
});
