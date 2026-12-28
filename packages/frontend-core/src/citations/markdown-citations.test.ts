import { describe, expect, test } from "bun:test";
import { createCitationSelector } from "./chat-citations";
import { compactText } from "./compact-text";
import {
  citeMarkdownPassage,
  citePlainTextPassage,
  markdownCitationText,
} from "./markdown-citations";

/** Cites the `occurrence` of `quote` in the citation text of `markdown`. */
const cite = (markdown: string, quote: string, occurrence = 0) => {
  const text = markdownCitationText(markdown);
  let start = -1;
  for (let index = 0; index <= occurrence; index += 1) start = text.indexOf(quote, start + 1);
  if (start < 0) throw new Error(`The text has no "${quote}".`);
  const selector = createCitationSelector(text, start, start + quote.length);
  if (selector === null) throw new Error("The quote has only whitespace.");
  const passage = citeMarkdownPassage(markdown, selector);
  if (passage === null) throw new Error("The passage did not resolve.");
  return passage;
};

const sameText = (a: string, b: string): boolean => compactText(a).text === compactText(b).text;

describe("citeMarkdownPassage", () => {
  test("keeps the formatting and the links around the cited words", () => {
    const passage = cite(
      "Run **the full build**, then read [the log](https://a.dev/log) before you ship.",
      "full build, then read the log",
    );
    expect(passage.markdown).toBe("**full build**, then read [the log](https://a.dev/log)");
  });

  test("takes a formula whole and grows the selector to it", () => {
    const markdown = "A cache can use $O(n \\log n)$ work to sort entries.";
    const passage = cite(markdown, "use O(n \\lo");
    expect(passage.markdown).toBe("use $O(n \\log n)$");
    expect(passage.selector).toEqual({ quote: "use O(n \\log n)", occurrence: 0 });
  });

  test("keeps the fence and only the cited lines of a code block", () => {
    const markdown = "Intro.\n\n```ts\nconst a = 1;\nconst b = 2;\nconst c = 3;\n```";
    const passage = cite(markdown, "b = 2");
    expect(passage.markdown).toBe("```ts\nconst b = 2;\n```");
  });

  test("keeps the numbers of the cited list items", () => {
    const markdown = "1. First step\n2. Second step\n3. Third step";
    const passage = cite(markdown, "Second step\nThird");
    expect(passage.markdown).toBe("2. Second step\n3. Third");
  });

  test("keeps a rule between two cited paragraphs", () => {
    const markdown = "One end.\n\n---\n\nTwo start.";
    expect(cite(markdown, "end.\n\nTwo").markdown).toBe("end.\n\n---\n\nTwo");
  });

  test("turns a reference link into a plain link", () => {
    const markdown = "See [the spec][spec] now.\n\n[spec]: https://a.dev/spec";
    expect(cite(markdown, "See the spec").markdown).toBe("See [the spec](https://a.dev/spec)");
  });

  test("uses the first definition of a repeated reference label", () => {
    const markdown = "See [the spec][spec].\n\n[spec]: https://a.dev/1\n\n[spec]: https://a.dev/2";
    expect(cite(markdown, "the spec").markdown).toBe("[the spec](https://a.dev/1)");
  });

  test("keeps the columns of a cited table row", () => {
    const markdown = "| Name | Size |\n| --- | --- |\n| a.ts | 12 |\n| b.ts | 40 |";
    expect(markdownCitationText(markdown)).toBe("Name\tSize\na.ts\t12\nb.ts\t40");
    const passage = cite(markdown, "b.ts");
    expect(passage.markdown).toBe("| b.ts |   |\n| ---- | - |");
  });

  test("gives an excerpt whose citation text matches its selector", () => {
    const markdown =
      "## Steps\n\n- Read *the* `config.ts` file\n- Compute $a^2 + b^2$\n\n> A quoted line\n> with a [link](https://a.dev)";
    const passage = cite(markdown, "the config.ts file\nCompute a^2 + b^2\n\nA quoted");
    expect(sameText(markdownCitationText(passage.markdown), passage.selector.quote)).toBe(true);
  });

  test("keeps a hard break between cited lines and drops it at the edges", () => {
    const markdown = "Zero  \nFirst  \nSecond  \nThird";
    const passage = cite(markdown, "First\nSecond");
    expect(passage.markdown).toBe("First\\\nSecond");
    expect(markdownCitationText(passage.markdown)).toBe("First\nSecond");
    expect(passage.selector).toEqual({ quote: "First\nSecond", occurrence: 0 });
  });

  test("finds the cited occurrence of repeated words", () => {
    const markdown = "Measure first.\n\nThen **measure first** again.";
    const passage = cite(markdown, "measure first", 0);
    expect(passage.selector.occurrence).toBe(0);
    expect(passage.markdown).toBe("**measure first**");
  });
});

describe("citePlainTextPassage", () => {
  test("keeps the lines in a fence longer than any backtick run", () => {
    const text = "line one\nuse ```ts here\nline three";
    const selector = createCitationSelector(text, 0, 23)!;
    expect(citePlainTextPassage(text, selector)?.markdown).toBe(
      "````text\nline one\nuse ```ts here\n````",
    );
  });
});
