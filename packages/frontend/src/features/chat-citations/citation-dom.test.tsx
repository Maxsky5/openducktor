import { describe, expect, test } from "bun:test";
import { render } from "@testing-library/react";
import { compactText } from "@openducktor/frontend-core/citations/compact-text";
import {
  createCitationSelector,
  resolveCitationSelector,
} from "@openducktor/frontend-core/citations/chat-citations";
import { citeMarkdownPassage } from "@openducktor/frontend-core/citations/markdown-citations";
import { CITATION_TEXT_CASES } from "@openducktor/frontend-core/test-support/citation-text-cases";
import { AgentChatMarkdownRenderer } from "@/components/features/agents/agent-chat/agent-chat-markdown-renderer";
import { loadMarkdownModules } from "@/test-utils/markdown-modules";
import { QueryProvider } from "@/test-utils/query-provider";
import { readCitationText, readRangeOffsets, toDomRange } from "./citation-dom";
import { findCitedRange } from "./citation-highlights";

await loadMarkdownModules();

const renderMarkdown = (markdown: string): Element => {
  const view = render(<AgentChatMarkdownRenderer markdown={markdown} />, {
    wrapper: QueryProvider,
  });
  const body = view.container.querySelector(".markdown-body");
  if (!body) throw new Error("The Markdown did not render.");
  return body;
};

describe("readCitationText", () => {
  test("leaves out UI chrome and maps ranges both ways", () => {
    const root = document.createElement("div");
    root.innerHTML =
      '<p>Run <b>it</b> now.</p><button>Copy</button><pre><span aria-hidden="true">ts</span>run it</pre>';
    document.body.append(root);
    const text = readCitationText(root);
    expect(text.text).toBe("Run it now.run it");
    const range = toDomRange(text, 4, 10);
    expect(range?.toString()).toBe("it now");
    expect(readRangeOffsets(text, range!)).toEqual({ start: 4, end: 10 });
    root.remove();
  });

  // Mobile checks the same cases, so a citation from one client opens on the other.
  for (const { name, markdown, text } of CITATION_TEXT_CASES) {
    test(`gives the shared citation text of ${name}`, () => {
      const cited = readCitationText(renderMarkdown(markdown)).text;
      expect(compactText(cited).text).toBe(compactText(text).text);
    });
  }
});

describe("math in a selection", () => {
  test("takes a formula whole when the selection starts or ends inside it", () => {
    const body = renderMarkdown("Area $a^2$ grows, and $b^2$ too.");
    const [first, second] = body.querySelectorAll("svg[data-markdown='math']");
    const citation = readCitationText(body);
    const range = document.createRange();
    range.setStart(first!.querySelector("text")!.firstChild!, 0);
    range.setEnd(second!.querySelector("text")!.firstChild!, 1);

    const { start, end } = readRangeOffsets(citation, range);
    expect(citation.text.slice(start, end)).toBe("a^2 grows, and b^2");
  });

  test("marks a passage with a formula from its edge to the edge of the formula", () => {
    const body = renderMarkdown("Area $a^2$ grows.");
    const citation = readCitationText(body);
    const selector = createCitationSelector(citation.text, 0, citation.text.indexOf(" grows"));
    const resolved = resolveCitationSelector(citation.text, selector!);

    const range = toDomRange(citation, resolved!.start, resolved!.end);
    expect(range?.endContainer).toBe(body.querySelector("p")!);
    expect(range?.toString()).toContain("Area ");
    expect(selector?.quote).toBe("Area a^2");
  });
});

describe("a file link with a short label in a selection", () => {
  test("cites the passage with the path label of the Markdown", () => {
    const markdown = "Read [src/auth.ts](src/auth.ts) now.";
    const paragraph = renderMarkdown(markdown).querySelector("p")!;
    const range = document.createRange();
    range.selectNodeContents(paragraph);

    const citation = readCitationText(paragraph);
    const { start, end } = readRangeOffsets(citation, range);
    const selector = createCitationSelector(citation.text, start, end);

    expect(citeMarkdownPassage(markdown, selector!)?.markdown).toBe(markdown);
  });

  test("marks a cited passage with the link", () => {
    const paragraph = renderMarkdown("Read [src/auth.ts](src/auth.ts) now.").querySelector("p")!;

    const range = findCitedRange(paragraph, { quote: "src/auth.ts now", occurrence: 0 });
    expect(range?.toString()).toBe("auth.ts now");
  });
});

describe("a selection of a whole paragraph", () => {
  for (const markdown of ["Before <b>bold</b> after.", "Read this[^1] now.\n\n[^1]: The note."]) {
    test(`cites the passage of ${JSON.stringify(markdown)}`, () => {
      const paragraph = renderMarkdown(markdown).querySelector("p")!;
      const range = document.createRange();
      range.selectNodeContents(paragraph);

      const citation = readCitationText(paragraph);
      const { start, end } = readRangeOffsets(citation, range);
      const selector = createCitationSelector(citation.text, start, end);

      expect(citeMarkdownPassage(markdown, selector!)).not.toBeNull();
    });
  }
});
