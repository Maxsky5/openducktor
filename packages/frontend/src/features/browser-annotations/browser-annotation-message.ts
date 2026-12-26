import {
  BROWSER_ANNOTATION_LINES,
  type BrowserAnnotationElement,
  formatBrowserAnnotationsBlock,
  readSentBrowserAnnotations,
} from "@openducktor/contracts";
import { toDisplayRelativePath } from "@openducktor/path-support";
import type { SentChatCitation } from "@openducktor/frontend-core/citations/chat-citation-block";
import { withQueuedMessageCitations } from "@openducktor/frontend-core/citations/queued-message-citations";
import {
  type AgentChatComposerAttachment,
  type AgentChatComposerDraft,
  appendTextToDraft,
  createComposerAttachment,
  normalizeComposerDraft,
} from "@openducktor/frontend-core/drafts/agent-chat-composer-draft";
import type { BrowserAnnotation } from "./browser-annotation-store";

const MAX_LABEL_NAME = 80;
const MAX_SELECTED_TEXT = 1_000;
/** The nearest components that a message names. */
const MAX_COMPONENTS = 4;
/** Roles that tell the agent nothing about an element. */
const PLAIN_ROLES = new Set(["", "generic", "none", "presentation"]);
/** The roles that common tags have by themselves. The tag already names them. */
const TAG_ROLES = new Map([
  ["a", "link"],
  ["button", "button"],
  ["h1", "heading"],
  ["h2", "heading"],
  ["h3", "heading"],
  ["h4", "heading"],
  ["h5", "heading"],
  ["h6", "heading"],
  ["img", "image"],
  ["input", "textbox"],
  ["li", "listitem"],
  ["ol", "list"],
  ["p", "paragraph"],
  ["textarea", "textbox"],
  ["ul", "list"],
]);

export const BROWSER_ANNOTATION_IMAGE_MIME = "image/png";

/** The image that a send attaches. */
export const browserAnnotationSendImage = (
  annotation: Pick<BrowserAnnotation, "includeScreenshot" | "image">,
): BrowserAnnotation["image"] => (annotation.includeScreenshot ? annotation.image : null);

export const browserAnnotationImageName = (annotation: Pick<BrowserAnnotation, "number">): string =>
  `annotation-${annotation.number}.png`;

/** An element as a message names it: its tag and its short name, which can be empty. */
type NamedElement = { tag: string; name: string };

const nameElement = (element: BrowserAnnotationElement): NamedElement => ({
  tag: oneLine(element.tag),
  name: truncate(element.accessible?.name.trim() || element.text, MAX_LABEL_NAME),
});

/** A short name of an element, for example `button "Save"`. */
const elementLabel = ({ tag, name }: NamedElement): string =>
  name ? `${tag} ${JSON.stringify(name)}` : tag;

/** The first element of an annotation and the number of its elements, as a sent message keeps them. */
export type AnnotatedElements = { element: NamedElement | null; elementCount: number };

/** The annotated elements of a pending annotation. */
export const annotatedElements = (
  elements: readonly BrowserAnnotationElement[],
): AnnotatedElements => ({
  element: elements[0] ? nameElement(elements[0]) : null,
  elementCount: elements.length,
});

/**
 * The label of the first element, and the number of the other elements, for example
 * `button "Save" and 2 more`. A pending and a sent annotation get the same label.
 */
export const describeBrowserAnnotationElements = ({
  element,
  elementCount,
}: AnnotatedElements): string => {
  const label = element ? elementLabel(element) : "element";
  return elementCount > 1 ? `${label} and ${elementCount - 1} more` : label;
};

/**
 * Formats the annotations block that follows the user text. The page controls every captured
 * value, so each one is a JSON string or goes on one line, and the block cannot hold its own tags:
 * a page cannot end the block or add an annotation. A source path inside `workingDirectory` shows
 * relative to it.
 */
export const formatBrowserAnnotationsMessage = (
  annotations: readonly BrowserAnnotation[],
  workingDirectory: string | null,
): string =>
  formatBrowserAnnotationsBlock(
    annotations.map((annotation) => formatAnnotation(annotation, workingDirectory)),
  );

/**
 * The edited text of a queued message with its citations block again. The citations block goes
 * before the annotations block, because the annotations block must end the message text.
 */
export const withQueuedMessageCitationsBeforeAnnotations = (
  draft: AgentChatComposerDraft,
  citations: readonly SentChatCitation[],
): AgentChatComposerDraft => {
  const normalized = normalizeComposerDraft(draft);
  const last = normalized.segments.at(-1);
  const sent =
    last?.kind === "text" && citations.length > 0 ? readSentBrowserAnnotations(last.text) : null;
  if (last?.kind !== "text" || sent === null) return withQueuedMessageCitations(draft, citations);
  const text = {
    ...normalized,
    segments: [
      ...normalized.segments.slice(0, -1),
      { ...last, text: last.text.slice(0, sent.textEnd).trimEnd() },
    ],
  };
  return appendTextToDraft(
    withQueuedMessageCitations(text, citations),
    last.text.slice(sent.textEnd),
  );
};

/** Image attachments of the annotations that send their screenshot. */
export const buildBrowserAnnotationAttachments = (
  annotations: readonly BrowserAnnotation[],
): AgentChatComposerAttachment[] =>
  annotations.flatMap((annotation) => {
    const image = browserAnnotationSendImage(annotation);
    if (!image) return [];
    return [
      createComposerAttachment({
        name: browserAnnotationImageName(annotation),
        kind: "image",
        mime: BROWSER_ANNOTATION_IMAGE_MIME,
        path: image.path,
      }),
    ];
  });

const formatAnnotation = (
  annotation: BrowserAnnotation,
  workingDirectory: string | null,
): string => {
  const title = annotation.page.title.trim();
  const lines = [
    `${annotation.number}. ${JSON.stringify(annotation.comment)}`,
    `${BROWSER_ANNOTATION_LINES.page}${annotation.page.url}${title ? ` ${JSON.stringify(title)}` : ""}`,
  ];
  const selectedText = annotation.selectedText?.trim();
  if (selectedText) {
    lines.push(`   selected text: ${JSON.stringify(truncate(selectedText, MAX_SELECTED_TEXT))}`);
  }
  const numbered = annotation.elements.length > 1;
  annotation.elements.forEach((element, index) => {
    lines.push(
      `   element${numbered ? ` ${index + 1}` : ""}: ${elementSummary(element)}`,
      ...elementDetails(element, workingDirectory),
    );
  });
  if (browserAnnotationSendImage(annotation)) {
    lines.push(`   screenshot: ${browserAnnotationImageName(annotation)} (attached)`);
  }
  return lines.join("\n");
};

const elementSummary = (element: BrowserAnnotationElement): string => {
  const role = oneLine(element.accessible?.role ?? "");
  const label = elementLabel(nameElement(element));
  return PLAIN_ROLES.has(role) || TAG_ROLES.get(element.tag) === role
    ? label
    : `${label} (${role})`;
};

const elementDetails = (
  element: BrowserAnnotationElement,
  workingDirectory: string | null,
): string[] => {
  const lines: string[] = [];
  if (element.componentChain && element.componentChain.length > 0) {
    // The chain is nearest first. The message reads from the outer component to the element.
    const components = element.componentChain.slice(0, MAX_COMPONENTS).reverse();
    lines.push(`     components: ${components.map(oneLine).join(" > ")}`);
  }
  if (element.source) {
    const { path, line, column } = element.source;
    const location = column === null ? `${line}` : `${line}:${column}`;
    const displayPath = oneLine(toDisplayRelativePath(path, workingDirectory));
    lines.push(`${BROWSER_ANNOTATION_LINES.source}${displayPath}:${location}`);
  }
  lines.push(
    `     selector: ${oneLine(element.selector)}`,
    `     html: ${oneLine(element.openingTag)}`,
  );
  return lines;
};

/** A page value on one line, so it cannot start a line of the block. */
const oneLine = (value: string): string => value.replace(/\s+/g, " ").trim();

const truncate = (value: string, max: number): string =>
  value.length > max ? `${value.slice(0, max - 1)}…` : value;
