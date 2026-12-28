import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { PREVIEW_MODES, RESPONSIVE_WIDTH } from "./replicas/studio/HtmlPreviewDialog";
import { HTML_PREVIEW_CALL, LOADING_PREVIEW } from "./replicas/transcript/HtmlPreviewRow";
import { importProduct, readProduct, readProductWords } from "./test-support/product-source";

const CHAT = "packages/frontend/src/components/features/agents/agent-chat";

type Presentation = { presentToolCall: (tool: string) => { kind: string; displayName: string } };

// SAFETY: agent-chat-runtime-presentation.ts exports this function, and a missing export fails the
// test.
const { resolveAgentChatRuntimePresentation } = await importProduct<{
  resolveAgentChatRuntimePresentation: (input: {
    runtimeDefinitions: readonly never[];
    runtimeKind: null;
  }) => Presentation;
}>("packages/frontend-core/src/sessions/send/agent-chat-runtime-presentation.ts");

describe("the HTML preview copied from the app", () => {
  test("the call of a page that is not ready has the display name of the app", () => {
    const presentation = resolveAgentChatRuntimePresentation({
      runtimeDefinitions: [],
      runtimeKind: null,
    });
    expect(presentation.presentToolCall("odt_publish_html")).toEqual({
      kind: "regular",
      displayName: HTML_PREVIEW_CALL,
    });
  });

  test("the row and the full-screen view use the words of the app", async () => {
    const words = await readProductWords([
      `${CHAT}/agent-chat-html-preview.tsx`,
      `${CHAT}/html-preview-frame.tsx`,
      "packages/frontend/src/components/features/file-preview/html-preview-viewport.tsx",
    ]);
    expect(words).toContain(`> ${LOADING_PREVIEW} <`);
    for (const mode of PREVIEW_MODES) expect(words).toContain(`> ${mode} </Button>`);
    expect(words).toContain(`label: "${RESPONSIVE_WIDTH}"`);
  });

  test("the published page reads only the colors that the app gives to a page", async () => {
    const theme = await readProduct(`${CHAT}/html-preview-theme.ts`);
    const css = readFileSync(
      fileURLToPath(new URL("./scenes/html-preview/RankingPage.css", import.meta.url)),
      "utf8",
    );
    // The properties of the page itself, the design pixel, and the mono font of the replica.
    const own = new Set(["--u", "--mono", "--rank", "--max-weight", "--max-score"]);
    for (const [, name] of css.matchAll(/^\s+(--[\w-]+):/gm)) if (name) own.add(name);
    const names = [...css.matchAll(/var\((--[\w-]+)\)/g)].flatMap(([, name]) => name ?? []);
    const colors = new Set(names.filter((name) => !own.has(name)));
    for (const part of ["title", "body", "recent"]) {
      colors.delete(`--${part}`);
      colors.delete(`--weight-${part}`);
    }
    expect(colors.size).toBeGreaterThan(0);
    for (const color of colors) expect(theme).toContain(`"${color}"`);
  });
});
