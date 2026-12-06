import { afterEach, describe, expect, test } from "bun:test";
import { registerHtmlDocument } from "@openducktor/frontend-core/test-support/html-document";

registerHtmlDocument();

// The page modules read `document` when they load, so they load after the DOM is in place.
const { markBlockPassage } = await import("./block-mark");
const { renderBlockContent } = await import("./block-page");
const { blockCitationMarks, documentCitationMarks, documentCitationText } =
  await import("../../../markdown/citation-text");
const { blockPageMarkdown } = await import("../../../markdown/block-page-markdown");
const { parseMarkdownDocument } = await import("../../../markdown/markdown-document");

const STEP_HEIGHT = 24;
const originalRects = Range.prototype.getClientRects;

afterEach(() => {
  Range.prototype.getClientRects = originalRects;
  document.body.innerHTML = "";
});

/**
 * happy-dom does not lay out text, so each list item gets a line of `STEP_HEIGHT` points, and a
 * range gets the line of the item where it starts.
 */
const layOutSteps = (): void => {
  Range.prototype.getClientRects = function (this: Range) {
    const item = this.startContainer.parentElement?.closest("li");
    const index = item ? Array.from(item.parentElement!.children).indexOf(item) : 0;
    const rect = { left: 10, top: index * STEP_HEIGHT, width: 120, height: STEP_HEIGHT };
    // SAFETY: The mark reads only the length and the items of the list.
    return [rect] as never;
  };
};

/**
 * Cites the `occurrence` of `quote` in the app citation text of `markdown`, renders the first block
 * as its math page does, and marks the passage there. Gives the step that the page marked.
 */
const markedStep = (markdown: string, quote: string, occurrence: number): number | null => {
  layOutSteps();
  const document_ = parseMarkdownDocument(markdown, null);
  const block = document_.blocks[0]!;
  expect(block.route).toBe("math");
  const text = documentCitationText(document_).text;
  let start = -1;
  for (let count = 0; count <= occurrence; count += 1) start = text.indexOf(quote, start + 1);
  const marks = documentCitationMarks(document_, { start, end: start + quote.length });
  const passage = blockCitationMarks(marks, 0)?.pageMark?.passage ?? null;
  if (passage === null) throw new Error("The block holds no part of the passage.");
  const root = document.createElement("div");
  document.body.append(root);
  // SAFETY: The page code declares only the element members that it reads.
  const page = root as never;
  renderBlockContent(page, blockPageMarkdown(block.source, block.node, document_.definitions)!);
  const place = markBlockPassage(page, passage, "#f8e09d");
  return place === null ? null : place.top / STEP_HEIGHT + 1;
};

describe("markBlockPassage", () => {
  test("marks the cited one of two equal sentences in a long plan with math", () => {
    const plan = Array.from({ length: 101 }, (_, index) =>
      index === 0
        ? "1. Compute $x^2$."
        : `${index + 1}. ${index === 50 || index === 90 ? "Check the result." : `Step ${index + 1}.`}`,
    ).join("\n");
    expect(markedStep(plan, "Check the result.", 0)).toBe(51);
    expect(markedStep(plan, "Check the result.", 1)).toBe(91);
    const washes =
      document.body.lastElementChild!.querySelectorAll<HTMLElement>("[data-block-mark] > div");
    expect(washes.length).toBe(1);
    expect(washes[0]?.style.top).toBe(`${90 * STEP_HEIGHT}px`);
  });

  test("lines up past text that only the page draws", () => {
    // An image label that repeats the sentence.
    expect(
      markedStep(
        "1. Compute $x^2$. ![Check the result.](chart.png)\n2. Step 2.\n3. Check the result.",
        "Check the result.",
        0,
      ),
    ).toBe(3);
    // The language label of a code block.
    expect(
      markedStep(
        "1. Compute $x^2$.\n2. Print it:\n   ```bash\n   echo ready\n   ```\n3. Run bash.\n4. Check bash.",
        "bash",
        1,
      ),
    ).toBe(4);
    // A footnote reference whose definition sits in another block.
    expect(
      markedStep(
        "1. Compute $x^2$.[^note]\n2. Read the note.\n3. Check the note.\n\n[^note]: The note.",
        "note",
        1,
      ),
    ).toBe(3);
  });

  test("reports a passage that the page does not draw", () => {
    layOutSteps();
    const root = document.createElement("div");
    document.body.append(root);
    // SAFETY: The page code declares only the element members that it reads.
    const page = root as never;
    renderBlockContent(page, "1. Compute $x^2$.\n2. Step 2.");
    const passage = { text: "Compute . A sentence that the page lacks.", start: 10, end: 40 };
    expect(markBlockPassage(page, passage, "#f8e09d")).toBeNull();
  });
});
