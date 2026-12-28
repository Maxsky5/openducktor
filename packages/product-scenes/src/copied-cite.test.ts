import { describe, expect, test } from "bun:test";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { COMMENT_LABEL } from "./replicas/feedback/CitedPassage";
import { FeedbackChip } from "./replicas/feedback/FeedbackChip";
import { COMMENT_TEXT } from "./replicas/feedback/PassageComment";
import { COMMENT, FIRST, SOURCE } from "./scenes/cite/sample";
import { importProduct, readProductWords } from "./test-support/product-source";

const CITATIONS = "packages/frontend-core/src/citations";
const FEEDBACK = "packages/frontend/src/features/feedback";

type Selector = { quote: string; occurrence: number };

// SAFETY: chat-citations.ts exports this function, and a missing export fails the test.
const citations = await importProduct<{
  citationSourceLabel: (source: { kind: "reply"; messageId: string; textIndex: number }) => string;
}>(`${CITATIONS}/chat-citations.ts`);
// SAFETY: markdown-citations.ts exports this function, and a missing export fails the test.
const { citeMarkdownPassage } = await importProduct<{
  citeMarkdownPassage: (markdown: string, selector: Selector) => { markdown: string } | null;
}>(`${CITATIONS}/markdown-citations.ts`);
// SAFETY: feedback-kind.ts exports the icon of each kind, and a missing export fails the test.
const { FEEDBACK_KIND_ICONS } = await importProduct<{
  FEEDBACK_KIND_ICONS: { passage: { icon: { displayName: string } } };
}>(`${FEEDBACK}/feedback-kind.ts`);

/** The passage as the visitor selects it in the reply. */
const selector: Selector = { quote: FIRST.passage, occurrence: 0 };

describe("the comment on a passage copied from the app", () => {
  test("the chip shows the source and the icon that the app gives to a passage", () => {
    expect(citations.citationSourceLabel({ kind: "reply", messageId: "reply", textIndex: 0 })).toBe(
      SOURCE,
    );
    const chip = renderToStaticMarkup(
      createElement(FeedbackChip, { target: SOURCE, text: COMMENT }),
    );
    // Lucide writes the name of an icon in its class, such as lucide-message-square-text.
    const name = FEEDBACK_KIND_ICONS.passage.icon.displayName;
    expect(chip).toContain(
      `lucide${name.replace(/[A-Z]/g, (letter) => `-${letter.toLowerCase()}`)}`,
    );
  });

  test("the quote keeps the number of the step, as the app cuts it from the reply", () => {
    const steps = [...FIRST.steps, FIRST.passage].map((step, index) => `${index + 1}. ${step}`);
    const reply = `${FIRST.cause}\n\n${steps.join("\n")}\n\n${FIRST.scope}`;
    expect(citeMarkdownPassage(reply, selector)?.markdown.trim()).toBe(`3. ${FIRST.passage}`);
  });

  test("the button, the comment box, and the card use the words of the app", async () => {
    const words = await readProductWords([
      "packages/frontend/src/features/chat-citations/citation-selection-button.tsx",
      `${FEEDBACK}/comment-card.tsx`,
      `${FEEDBACK}/feedback-item.tsx`,
    ]);
    expect(words).toContain(`/> ${COMMENT_LABEL} </Button>`);
    expect(words).toContain(`submitLabel="${COMMENT_LABEL}"`);
    expect(words).toContain(`target={\`${COMMENT_TEXT.title("${draft.target}")}\`}`);
    expect(words).toContain(`placeholder="${COMMENT_TEXT.placeholder}"`);
    expect(words).toContain(`> ${COMMENT_TEXT.cancel} </Button>`);
    expect(words).toContain(`/> ${COMMENT_TEXT.source} </Button>`);
  });
});
