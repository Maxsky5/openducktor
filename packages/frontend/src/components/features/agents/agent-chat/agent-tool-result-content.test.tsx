import { describe, expect, test } from "bun:test";
import { renderToStaticMarkup } from "react-dom/server";
import { AgentToolResultContentView } from "./agent-tool-result-content";

describe("AgentToolResultContentView", () => {
  test("pretty-prints compact JSON inside resultContent text blocks", () => {
    const compactJson = '{"task":{"id":"task-1","title":"Compact"}}';
    const html = renderToStaticMarkup(
      <AgentToolResultContentView
        content={[{ kind: "text", text: compactJson }]}
        output={compactJson}
      />,
    );
    const document = new DOMParser().parseFromString(html, "text/html");

    expect(document.querySelector("pre")?.textContent).toBe(
      JSON.stringify(JSON.parse(compactJson), null, 2),
    );
  });

  test("falls back to formatted output when resultContent is omitted or empty", () => {
    const compactJson = '{"ok":true}';
    const expected = JSON.stringify(JSON.parse(compactJson), null, 2);

    for (const content of [undefined, []]) {
      const html = renderToStaticMarkup(
        <AgentToolResultContentView content={content} output={compactJson} />,
      );
      const document = new DOMParser().parseFromString(html, "text/html");
      expect(document.querySelector("pre")?.textContent).toBe(expected);
    }
  });
});
