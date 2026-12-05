import { describe, expect, test } from "bun:test";
import { type MarkdownChunks, splitMarkdownChunks } from "./markdown-chunks";
import {
  type MarkdownBlock,
  readMarkdownChunk,
  readMarkdownDocument,
  splitCompleteMarkdown,
} from "./markdown-document";

/** The rendered input of each block. Positions differ between chunks. */
const renderedBlock = (block: MarkdownBlock): string =>
  JSON.stringify(
    { node: block.node, source: block.source, route: block.route, streaming: block.streaming },
    (key, value) => (key === "position" ? undefined : value),
  );

const blocksOf = (markdown: string, hasFollowingBlocks = false): string[] =>
  readMarkdownDocument(markdown, undefined, hasFollowingBlocks).blocks.map(renderedBlock);

const expectSameBlocks = (
  markdown: string,
  chunks: MarkdownChunks,
  wholeBlocks = blocksOf(markdown),
): void => {
  expect(chunks.chunks.map((chunk) => chunk.text).join("")).toBe(markdown);
  for (const chunk of chunks.chunks) {
    expect(markdown.slice(chunk.start, chunk.start + chunk.text.length)).toBe(chunk.text);
  }
  expect(
    chunks.chunks.flatMap((chunk, index) => blocksOf(chunk.text, index < chunks.chunks.length - 1)),
  ).toEqual(wholeBlocks);
};

const SNIPPETS = [
  "# Heading one",
  "## Heading two\n\nText under it.",
  "A plain paragraph with **bold**, `code`, and a [link](https://example.com).",
  "Setext heading\n==============",
  "- tight\n- list",
  "- loose\n\n- list\n\n  with a second paragraph",
  "1. one\n\n2. two\n\n3. three",
  "10. wide\n\n    indented continuation",
  "* star item\n\n+ plus item",
  "> quote line\n> second line",
  "> first quote\n\n> second quote",
  "```ts\nconst a = 1;\n\nconst b = 2;\n```",
  "~~~\nfence with ``` inside\n\nstill fence\n~~~",
  "```\nunclosed fence at the end",
  "$$\nx^2\n\ny^2\n$$",
  "    indented code\n\n    more indented code",
  "| a | b |\n| --- | --- |\n| 1 | 2 |",
  "---",
  "* * *",
  "<div>\nhtml block\n</div>",
  "Text with $inline$ math.",
  "- [ ] open task\n- [x] done task",
  "Line one\nline two of the same paragraph",
  "2",
  "#",
  "> ```mermaid\n> graph TD",
];

describe("splitMarkdownChunks", () => {
  test("keeps a short text whole", () => {
    const text = "One.\n\nTwo.\n";
    expect(splitMarkdownChunks(text, 100).chunks).toEqual([{ start: 0, text }]);
  });

  test("starts chunks at blank lines once a chunk reaches its size", () => {
    const text = "One.\n\nTwo.\n\nThree.\n\nFour.\n";
    expect(splitMarkdownChunks(text, 6).chunks.map((chunk) => chunk.text)).toEqual([
      "One.\n\n",
      "Two.\n\n",
      "Three.\n\n",
      "Four.\n",
    ]);
  });

  test.each([
    ["an indented line", "Intro.\n\n- item\n\n  continued\n", "  continued"],
    ["a list item", "Intro.\n\n1. one\n\n2. two\n", "2. two"],
    ["a quote", "Intro.\n\n> one\n\n> two\n", "> two"],
    ["a line in a fence", "Intro.\n\n```\na\n\nb\n```\n", "b\n"],
  ])("starts no chunk at %s", (_label: string, text: string, line: string) => {
    const chunks = splitMarkdownChunks(text, 1);
    expect(chunks.chunks.map((chunk) => chunk.start)).not.toContain(text.indexOf(line));
    expectSameBlocks(text, chunks);
  });

  test("keeps a text with a definition or raw HTML that can hold blank lines whole", () => {
    for (const text of [
      "Intro.\n\nSee [the docs][docs].\n\n[docs]: https://example.com\n",
      "Intro.\n\nA note[^1].\n\n[^1]: The note.\n",
      "Intro.\n\n<!-- a\n\nb -->\n\nAfter.\n",
      "Intro.\n\n<pre>\na\n\nb\n</pre>\n\nAfter.\n",
    ]) {
      expect(splitMarkdownChunks(text, 1).chunks).toEqual([{ start: 0, text }]);
    }
  });

  test("ignores bracket-colon inside fenced code blocks when streaming", () => {
    const before = "One.\n\nTwo.\n\n```python\nif active[i]";
    const initial = splitMarkdownChunks(before, 4);
    expect(initial.chunks.length).toBeGreaterThan(1);

    const after = `${before}:\n    pass\n\`\`\`\n\nThree.\n`;
    const streamed = splitMarkdownChunks(after, 4, initial);
    expect(streamed.chunks.slice(0, -2)).toEqual(initial.chunks.slice(0, -1));
    expectSameBlocks(after, streamed);
  });

  test("starts no chunk on the last line, which can still grow", () => {
    const text = "One.\n\nTwo.\n\n2";
    expect(splitMarkdownChunks(text, 1).chunks.at(-1)?.text).toBe("Two.\n\n2");
  });

  test.each([
    [
      "a reference defined in a quote",
      "Read [the guide][guide].\n\nMore text.\n\n> [guide]: /guide\n\nLast paragraph.\n",
    ],
    [
      "a byte-order mark before a fence",
      "\uFEFF```\n\nThis is code.\n\nMore code.\n```\n\nText.\n",
    ],
    ["a nonbreaking space in a paragraph", "One line.\n\u00A0\nStill the same paragraph.\n"],
  ])("preserves the full parse with %s", (_label, text) => {
    expectSameBlocks(text, splitMarkdownChunks(text, 5));
  });

  test("splits after a fence across mixed line endings", () => {
    const text = "```\r\n\r\nCode.\r\n\r\nMore code.\r\n```\r\rText.\n";
    const result = splitMarkdownChunks(text, 5);
    expect(result.chunks.map((chunk) => chunk.text)).toEqual([
      "```\r\n\r\nCode.\r\n\r\nMore code.\r\n```\r\r",
      "Text.\n",
    ]);
    expectSameBlocks(text, result);
  });

  // Each snippet stands next to every snippet, so every pair of neighbors meets at a chunk start.
  test.each(SNIPPETS.map((snippet) => [JSON.stringify(snippet), snippet]))(
    "parses each chunk to the same blocks as the whole text, around %s",
    (_label: string, snippet: string) => {
      const parts = [...SNIPPETS.flatMap((other) => [snippet, other]), snippet];
      const text = `${parts.join("\n\n")}\n`;
      const wholeBlocks = blocksOf(text);
      for (const size of [1, 40]) {
        expectSameBlocks(text, splitMarkdownChunks(text, size), wholeBlocks);
      }
    },
  );

  test("keeps the earlier chunks of a text that grows at its end", () => {
    const first = splitMarkdownChunks("One.\n\nTwo.\n\nThr", 6);
    const next = splitMarkdownChunks("One.\n\nTwo.\n\nThree.\n\nFour.\n", 6, first);
    expect(next.chunks[0]).toBe(first.chunks[0]);
    expect(next).toEqual(splitMarkdownChunks("One.\n\nTwo.\n\nThree.\n\nFour.\n", 6));
  });

  test("splits a streamed text as a full split would, at each step", () => {
    const parts = Array.from({ length: 40 }, (_, index) => SNIPPETS[index % SNIPPETS.length]);
    const breaks = ["\n", "\r\n", "\r"];
    let line = 0;
    const text = `${parts.join("\n\n")}\n`.replaceAll("\n", () => breaks[line++ % breaks.length]!);
    let chunks: MarkdownChunks | null = null;
    for (let end = 1; end <= text.length; end += 7) {
      chunks = splitMarkdownChunks(text.slice(0, end), 30, chunks);
      expect(chunks).toEqual(splitMarkdownChunks(text.slice(0, end), 30));
    }
  });
});

const REFERENCE_PARAGRAPHS =
  "Read [the guide][Guide], use [Guide] or [Guide][], and show ![the map][Map].\n\n".repeat(40);

describe("splitCompleteMarkdown", () => {
  test.each(["\n", "\r\n", "\r"])(
    "preserves references, block sources, and document offsets with %j line endings",
    (eol) => {
      const markdown = (
        REFERENCE_PARAGRAPHS +
        '[guide]: /guide "Guide title"\n[map]: </diagram>\n[Guide]: /ignored\n'
      ).replaceAll("\n", eol);
      const chunks = splitCompleteMarkdown(markdown, "reference-file");
      expect(chunks.length).toBeGreaterThan(1);
      expect(chunks.map((chunk) => chunk.text).join("")).toBe(markdown);
      const parsed = chunks.map((chunk, index) =>
        readMarkdownChunk(chunk, "reference-file", index < chunks.length - 1),
      );
      const whole = readMarkdownDocument(markdown, undefined);
      expect(parsed.flatMap((document) => document.blocks.map(renderedBlock))).toEqual(
        whole.blocks.map(renderedBlock),
      );
      expect(
        parsed.flatMap((document, index) =>
          document.blocks.map((block) => chunks[index]!.start + block.start),
        ),
      ).toEqual(whole.blocks.map((block) => block.start));
      for (const document of parsed) {
        expect(document.definitions.get("guide")).toEqual({ url: "/guide", title: "Guide title" });
        expect(document.definitions.get("map")).toEqual({ url: "/diagram", title: null });
      }
    },
  );

  test("resolves the new target after a file refresh changes only the definitions", () => {
    const firstTarget = (url: string) => {
      const chunks = splitCompleteMarkdown(`${REFERENCE_PARAGRAPHS}[guide]: ${url}\n`, "refresh");
      return readMarkdownChunk(chunks[0]!, "refresh", true).definitions.get("guide")?.url;
    };
    expect(firstTarget("/before")).toBe("/before");
    expect(firstTarget("/after")).toBe("/after");
  });

  test.each([
    ["a definition inside an unclosed fence", "```md\n\n[guide]: /hidden\n"],
    ["a definition inside a quote", "> [guide]: /nested\n"],
    ["a footnote", "[^guide]: A footnote.\n"],
    ["a definition followed by prose", "[guide]: /guide\n\nMore text.\n"],
  ])("keeps the full parse for %s", (_label, suffix) => {
    const markdown = REFERENCE_PARAGRAPHS + suffix;
    expect(splitCompleteMarkdown(markdown, "whole-file")).toEqual([{ start: 0, text: markdown }]);
  });
});
