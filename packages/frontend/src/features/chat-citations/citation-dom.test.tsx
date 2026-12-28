import { describe, expect, test } from "bun:test";
import { render, waitFor } from "@testing-library/react";
import { compactText } from "@openducktor/frontend-core/citations/compact-text";
import {
  createCitationSelector,
  resolveCitationSelector,
} from "@openducktor/frontend-core/citations/chat-citations";
import { citeMarkdownPassage } from "@openducktor/frontend-core/citations/markdown-citations";
import { createTestClientConnection } from "@openducktor/frontend-core/test-support/test-client-connection";
import { TEST_RUNNER_ID } from "@openducktor/frontend-core/test-support/runner-fixture";
import { LocalImageRunnerContext } from "@openducktor/frontend-core/queries/local-image-runner";
import { CITATION_TEXT_CASES } from "@openducktor/frontend-core/test-support/citation-text-cases";
import { AgentChatMarkdownRenderer } from "@/components/features/agents/agent-chat/agent-chat-markdown-renderer";
import { MarkdownRenderer } from "@/components/ui/markdown-renderer";
import { createUnavailableShellBridge } from "@/lib/shell-bridge";
import { withShellPlatform } from "@/test-utils/focused-fixture";
import { loadMarkdownModules } from "@/test-utils/markdown-modules";
import { QueryProvider } from "@/test-utils/query-provider";
import { readCitationText, readRangeOffsets, toDomRange } from "./citation-dom";
import { findCitedRange } from "./citation-highlights";
import { createMarkdownHooks } from "@/components/ui/markdown-html";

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

describe("a selection across the note of a code highlighter that did not load", () => {
  test("cites the code and the next paragraph", () => {
    const markdown = "```ts\nconst a = 1;\n```\n\nAfter.";
    const hooks = createMarkdownHooks({
      links: null,
      images: null,
      taskItems: false,
      codeFailure: "missing theme",
    });
    const pre = hooks.pre;
    if (!pre) throw new Error("A code failure adds a hook to code blocks.");
    const body = document.createElement("div");
    body.innerHTML = `${pre("<pre><code>const a = 1;</code></pre>")}<p>After.</p>`;
    document.body.append(body);
    const citation = readCitationText(body);
    const range = document.createRange();
    range.selectNodeContents(body);
    const { start, end } = readRangeOffsets(citation, range);

    const selector = createCitationSelector(citation.text, start, end);
    expect(citeMarkdownPassage(markdown, selector!)?.markdown).toBe(markdown);
    body.remove();
  });
});

describe("a selection across a Mermaid diagram", () => {
  for (const [name, diagram, drawn] of [
    ["a drawn diagram", "graph TD\nA-->B", "svg.pele"],
    ["a diagram with an error", "graph TD\nA-->", "[data-diagram-error]"],
  ] as const) {
    test(`cites the text around ${name}`, async () => {
      const markdown = `Before.\n\n\`\`\`mermaid\n${diagram}\n\`\`\`\n\nAfter.`;
      const body = renderMarkdown(markdown);
      await waitFor(() => expect(body.querySelector(drawn)).not.toBeNull());
      const citation = readCitationText(body);
      const range = document.createRange();
      range.selectNodeContents(body);
      const { start, end } = readRangeOffsets(citation, range);

      const selector = createCitationSelector(citation.text, start, end);
      expect(citeMarkdownPassage(markdown, selector!)?.markdown).toBe(markdown);
    });
  }
});

describe("a selection in a footnote", () => {
  test("gives an excerpt that the comment card quote shows", () => {
    const markdown = "Read this[^1] now.\n\n[^1]: The note.";
    const body = renderMarkdown(markdown);
    const note = [...body.querySelectorAll("p")].find((p) => p.textContent?.includes("The note"))!;
    const citation = readCitationText(body);
    const range = document.createRange();
    range.selectNodeContents(note);
    const { start, end } = readRangeOffsets(citation, range);
    const cited = citeMarkdownPassage(markdown, createCitationSelector(citation.text, start, end)!);

    const quote = render(<MarkdownRenderer markdown={cited!.markdown} variant="compact" />, {
      wrapper: QueryProvider,
    });
    expect(compactText(quote.container.textContent ?? "").text).toBe(compactText("The note.").text);
  });
});

describe("a selection across an image that loads or cannot load", () => {
  const ASSET_ID = "550e8400-e29b-41d4-a716-446655440000";
  const TASK_ASSET_CONTEXT = {
    workspaceId: "9f66372b-e956-47f4-af2f-77e0df2ad4e1",
    taskId: "task-1",
    scope: "description" as const,
  };
  const never = <T,>(): Promise<T> => new Promise<T>(() => {});
  const localImage = (localImageRead: () => Promise<never>) =>
    createTestClientConnection({ client: { localImageRead } });

  for (const [name, image, connection, bridge, status] of [
    [
      "a host file image that loads",
      "/tmp/shot.png",
      localImage(never),
      createUnavailableShellBridge(),
      "Loading image…",
    ],
    [
      "a host file image that cannot load",
      "/tmp/shot.png",
      localImage(async () => {
        throw new Error("The file is gone.");
      }),
      createUnavailableShellBridge(),
      "Image could not be loaded: The file is gone.",
    ],
    [
      "a task asset image that loads",
      `odt-asset:${ASSET_ID}`,
      createTestClientConnection(),
      { ...createUnavailableShellBridge(), resolveTaskAssetSource: never },
      "Loading image…",
    ],
    [
      "a task asset image that cannot load",
      "odt-asset:not-an-id",
      createTestClientConnection(),
      createUnavailableShellBridge(),
      "Image could not be loaded: the task asset reference is invalid.",
    ],
  ] as const) {
    test(`cites the text around ${name}`, async () => {
      const markdown = `Before.\n\n![Shot](${image})\n\nAfter.`;
      const view = render(
        withShellPlatform(
          <QueryProvider connection={connection}>
            <LocalImageRunnerContext value={TEST_RUNNER_ID}>
              <MarkdownRenderer markdown={markdown} taskAssetContext={TASK_ASSET_CONTEXT} />
            </LocalImageRunnerContext>
          </QueryProvider>,
          bridge,
        ),
      );
      await view.findByText(status);
      const body = view.container.querySelector(".markdown-body")!;
      const citation = readCitationText(body);
      const range = document.createRange();
      range.selectNodeContents(body);
      const { start, end } = readRangeOffsets(citation, range);

      const selector = createCitationSelector(citation.text, start, end);
      expect(citeMarkdownPassage(markdown, selector!)?.markdown).toBe(markdown);
    });
  }
});
