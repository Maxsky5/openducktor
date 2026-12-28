import { describe, expect, test } from "bun:test";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { QuickEffort } from "./replicas/models/QuickEffort";
import { HANDOFF_TEXT } from "./replicas/transcript/RuntimeHandoff";
import { effortLabel, modelEfforts } from "./sample/models";
import { CLAUDE, TARGET } from "./scenes/handoff/sample";
import { readProductWords } from "./test-support/product-source";

const CHAT = "packages/frontend/src/components/features/agents/agent-chat";

/** The words of the notice, the marker, and the parts that draw them. */
const words = await readProductWords([
  "packages/frontend-core/src/sessions/send/runtime-handoff.ts",
  "packages/frontend-core/src/sessions/transcript/use-runtime-handoff-transcript.ts",
  `${CHAT}/agent-chat-runtime-handoff.tsx`,
]);
const quickEffort = await readProductWords([
  "packages/frontend/src/components/features/agents/model-picker/model-picker-quick-effort.tsx",
]);

/** The text of a rendered element, with one space between two parts. */
const textOf = (markup: string): string =>
  markup
    .replace(/<[^>]*>/g, " ")
    .replace(/\s+/g, " ")
    .trim();

describe("the copied handoff", () => {
  test("the notice and the marker use the words of the app", () => {
    expect(words).toContain(`let title = "${HANDOFF_TEXT.pending}"`);
    expect(words).toContain(`title = "${HANDOFF_TEXT.sending}"`);
    expect(words).toContain(`"${HANDOFF_TEXT.details}"`);
    expect(words).toContain(`title: "${HANDOFF_TEXT.marker}"`);
    expect(words).toContain(`${HANDOFF_TEXT.cancel} </>`);
  });

  test("the effort bars grow from half of their height, as the bars of the app", () => {
    expect(quickEffort).toContain("${50 + (index * 50) / (variants.length - 1)}%");
    const markup = renderToStaticMarkup(createElement(QuickEffort, { model: TARGET }));
    const heights = [...markup.matchAll(/--height:([\d.]+)%/g)].map((match) => Number(match[1]));
    const levels = modelEfforts(TARGET);
    expect(heights).toEqual(levels.map((_, index) => 50 + (index * 50) / (levels.length - 1)));
    expect(textOf(markup)).toBe(effortLabel(levels[0] ?? ""));
    expect(levels).toContain(CLAUDE.effort);
  });
});
