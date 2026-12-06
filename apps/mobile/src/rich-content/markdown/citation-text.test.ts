import { describe, expect, test } from "bun:test";
import { compactText } from "@openducktor/frontend-core/citations/compact-text";
import { CITATION_TEXT_CASES } from "@openducktor/frontend-core/test-support/citation-text-cases";
import {
  createCitationSelector,
  resolveCitationSelector,
} from "@openducktor/frontend-core/citations/chat-citations";
import {
  blockCitationMarks,
  type CitationRange,
  documentCitationMarks,
  documentCitationText,
  joinCitationTexts,
  lineAt,
  locatePassage,
  splitHighlightedText,
} from "./citation-text";
import { INLINE_CODE_PAD, renderedInlineOffset } from "./inline-render-text";
import { parseMarkdownDocument } from "./markdown-document";

const citationText = (markdown: string): string =>
  documentCitationText(parseMarkdownDocument(markdown, null)).text;

/** The marks of the passage at `range` of the citation text of a parsed `markdown`. */
const marksAt = (markdown: string, range: (text: string) => CitationRange) => {
  const document = parseMarkdownDocument(markdown, null);
  return {
    document,
    marks: documentCitationMarks(document, range(documentCitationText(document).text)),
  };
};

/** The marks of the first `quote` in the citation text of `markdown`. */
const marksOf = (markdown: string, quote: string) =>
  marksAt(markdown, (text) => {
    const start = text.indexOf(quote);
    return { start, end: start + quote.length };
  });

/** The highlighted text of each node that a passage covers. */
const highlightedValues = (markdown: string, quote: string): string[] => {
  const { marks } = marksOf(markdown, quote);
  const highlights = marks === null ? [] : [...marks.blocks.values()][0]!.highlights;
  return [...highlights].map(([node, range]) =>
    "value" in node ? node.value.slice(range.start, range.end) : "",
  );
};

describe("documentCitationText", () => {
  // Desktop checks the same cases, so a citation from one client opens on the other.
  for (const { name, markdown, text } of CITATION_TEXT_CASES) {
    test(`gives the shared citation text of ${name}`, () => {
      const cited = documentCitationText(parseMarkdownDocument(markdown, null)).text;
      expect(compactText(cited).text).toBe(compactText(text).text);
    });
  }

  test("keeps the text that a reader sees and leaves out the view marks", () => {
    expect(
      citationText(
        [
          "# Title",
          "",
          "Some **bold** and `code` text.",
          "",
          "- [x] done item",
          "- second",
          "",
          "1. first",
          "",
          "> quoted",
          "",
          "```ts",
          "const a = 1;",
          "```",
          "",
          "---",
          "",
          "![alt](image.png) after",
        ].join("\n"),
      ),
    ).toBe(
      [
        "Title",
        "Some bold and code text.",
        "done item\nsecond",
        "first",
        "quoted",
        "const a = 1;",
        " after",
      ].join("\n\n"),
    );
  });

  test("puts table cells on one line each row", () => {
    expect(citationText("| a | b |\n| - | - |\n| c | d |")).toBe("a\tb\nc\td");
  });

  test("gives the start of each block", () => {
    const document = parseMarkdownDocument("One.\n\n---\n\nTwo.", null);
    expect(documentCitationText(document)).toEqual({
      text: "One.\n\nTwo.",
      blockStarts: [0, 4, 6],
    });
  });

  test("returns the same text for the same document", () => {
    const document = parseMarkdownDocument("Text.", null);
    expect(documentCitationText(document)).toBe(documentCitationText(document));
  });

  test("gives a selector that resolves to the same passage", () => {
    const text = citationText("A **plan** step.\n\n- a plan step\n- more");
    const start = text.lastIndexOf("plan step");
    const selector = createCitationSelector(text, start, start + "plan step".length);
    expect(selector).toEqual({ quote: "plan step", occurrence: 1 });
    expect(resolveCitationSelector(text, selector!)).toEqual({
      start,
      end: start + "plan step".length,
    });
  });
});

describe("documentCitationMarks", () => {
  test("maps a range to the parts of the nodes that show it", () => {
    expect(highlightedValues("Some **bold** and `code` text.", "old and co")).toEqual([
      "old",
      " and ",
      "co",
    ]);
  });

  test("maps a range across blocks", () => {
    expect(
      highlightedValues("First line.\n\n- item one\n- item two", "line.\n\nitem one\nitem"),
    ).toEqual(["line.", "item one", "item"]);
  });

  test("marks code blocks as whole nodes", () => {
    const { document, marks } = marksAt("Intro.\n\n```\nlet x;\n```", () => ({
      start: 8,
      end: 11,
    }));
    const code = document.blocks[1]!.node;
    expect(blockCitationMarks(marks, 1)?.highlights.get(code)).toEqual({ start: 0, end: 3 });
    expect([...(marks?.blocks.keys() ?? [])]).toEqual([1]);
    expect(blockCitationMarks(marks, 0)).toBeNull();
  });

  test("gives no marks for a range without text", () => {
    expect(marksAt("One.\n\nTwo.", () => ({ start: 4, end: 6 })).marks).toBeNull();
  });
});

describe("joinCitationTexts and locatePassage", () => {
  const parts = ["one", "two", "three"].map((text, index) => ({ key: index, text }));

  test("joins parts with a blank line", () => {
    expect(joinCitationTexts(["one", "two", "three"])).toBe("one\n\ntwo\n\nthree");
  });

  test("gives the range of a passage in each part that holds a piece of it", () => {
    expect(locatePassage(parts, { quote: "ne two th", occurrence: 0 })).toEqual({
      ranges: new Map([
        [0, { start: 1, end: 3 }],
        [1, { start: 0, end: 3 }],
        [2, { start: 0, end: 2 }],
      ]),
      startKey: 0,
    });
    expect(locatePassage(parts, { quote: "tw", occurrence: 0 })).toEqual({
      ranges: new Map([[1, { start: 0, end: 2 }]]),
      startKey: 1,
    });
  });

  test("gives no passage when the parts do not have it", () => {
    expect(locatePassage(parts, { quote: "four", occurrence: 0 })).toBeNull();
  });
});

describe("splitHighlightedText", () => {
  test("cuts a text around its highlighted range", () => {
    expect(splitHighlightedText("abcdef", { start: 2, end: 4 })).toEqual(["ab", "cd", "ef"]);
  });
});

describe("citation mark start", () => {
  const startOf = (markdown: string, quote: string) => {
    const { document, marks } = marksOf(markdown, quote);
    return { document, start: marks?.start ?? null };
  };

  test("finds the list item of a step in the middle of a long plan", () => {
    const steps = Array.from(
      { length: 101 },
      (_, index) => `${index + 1}. Step ${index + 1} text.`,
    );
    const { document, start } = startOf(steps.join("\n"), "Step 51 text.");
    expect(start).toMatchObject({ blockIndex: 0, inText: true, offset: 0 });
    // The paragraph of item 51 holds the start node; the paragraph of item 50 does not.
    const list = document.blocks[0]?.node;
    if (list?.type !== "list") throw new Error("Expected a list");
    const paragraphOf = (index: number) => {
      const paragraph = list.children[index]?.children[0];
      if (paragraph?.type !== "paragraph") throw new Error("Expected a paragraph");
      return paragraph.children;
    };
    expect(renderedInlineOffset(paragraphOf(50), start!)).toBe(0);
    expect(renderedInlineOffset(paragraphOf(49), start!)).toBeNull();
  });

  test("counts the characters that the text view draws, as its lines do", () => {
    const { document, start } = startOf("Run `make`.  \nCheck the result.", "Check the");
    const paragraph = document.blocks[0]?.node;
    if (paragraph?.type !== "paragraph") throw new Error("Expected a paragraph");
    const offset = renderedInlineOffset(paragraph.children, start!);
    // The lines as the view lays them out, with the thin spaces around the inline code.
    const lines = [
      { text: `Run ${INLINE_CODE_PAD}make${INLINE_CODE_PAD}.\n`, y: 0, height: 20 },
      { text: "Check the result.", y: 20, height: 20 },
    ];
    expect(offset).toBe(lines[0]!.text.length);
    expect(lineAt(lines, offset!)).toEqual(lines[1]!);
  });

  test("counts footnote labels and the padding of a marked inline code start", () => {
    const { document, start } = startOf(
      "See[^note] and `npm test` here.\n\n[^note]: A note.",
      "npm",
    );
    const paragraph = document.blocks[0]?.node;
    if (paragraph?.type !== "paragraph") throw new Error("Expected a paragraph");
    expect(renderedInlineOffset(paragraph.children, start!)).toBe(
      `Seenote and ${INLINE_CODE_PAD}`.length,
    );
  });

  test("shows prose in a block that the isolated page draws as its whole block", () => {
    for (const markdown of [
      "Compute $x^2$. Check the result.",
      "1. Compute $x^2$.\n2. Check the result.",
    ]) {
      const { document, start } = startOf(markdown, "Check the result.");
      expect(document.blocks[0]?.route).not.toBe("native");
      expect(start).toMatchObject({ blockIndex: 0, inText: false });
    }
  });

  test("shows a passage in a code block as its whole block", () => {
    const { start } = startOf("Intro.\n\n```ts\nconst a = 1;\n```", "const a");
    expect(start).toMatchObject({ blockIndex: 1, inText: false });
  });

  test("gives the start only to the text view of the block that shows it", () => {
    const { marks } = marksOf("First line.\n\nSecond line.", "line.\n\nSecond");
    expect(blockCitationMarks(marks, 0)?.markStart).toMatchObject({ blockIndex: 0, inText: true });
    expect(blockCitationMarks(marks, 1)?.markStart).toBeNull();
  });

  test("brings the whole block into view only where no text view or page reports the line", () => {
    const code = marksOf("Intro.\n\n```ts\nconst a = 1;\n```\n\nAfter.", "const a = 1;\n\nAfter");
    expect(blockCitationMarks(code.marks, 1)?.revealsBlock).toBe(true);
    expect(blockCitationMarks(code.marks, 2)?.revealsBlock).toBe(false);
    const text = marksOf("First line.\n\nSecond line.", "line.\n\nSecond");
    expect(blockCitationMarks(text.marks, 0)?.revealsBlock).toBe(false);
    const math = marksOf("1. Compute $x^2$.\n2. Check the result.", "Check the result.");
    expect(blockCitationMarks(math.marks, 0)?.pageMark?.reveals).toBe(true);
    expect(blockCitationMarks(math.marks, 0)?.revealsBlock).toBe(false);
  });
});

describe("math page mark", () => {
  const plan = "1. Compute $x^2$.\n2. Check the result.\n3. Check the result.";

  test("gives the passage in the block text without the math that the page draws", () => {
    const { marks } = marksAt(plan, (text) => {
      const start = text.lastIndexOf("Check the result.");
      return { start, end: start + 17 };
    });
    const pageMark = blockCitationMarks(marks, 0)?.pageMark;
    const passage = pageMark?.passage;
    expect(passage?.text).toBe("Compute .\nCheck the result.\nCheck the result.");
    expect(passage && passage.text.slice(passage.start, passage.end)).toBe("Check the result.");
    expect(passage?.start).toBe(passage?.text.lastIndexOf("Check the result."));
    expect(pageMark?.reveals).toBe(true);
  });

  test("gives no page mark for math alone", () => {
    const { marks } = marksOf(plan, "x^2");
    expect(blockCitationMarks(marks, 0)?.pageMark).toBeNull();
  });
});
