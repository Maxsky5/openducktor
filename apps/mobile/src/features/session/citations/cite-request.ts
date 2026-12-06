/**
 * The Cite requests of the sources that a user can cite: the text that the Cite page shows, and
 * the source that a citation of it points to. This module has no React Native import, so tests
 * run it under Bun.
 */
import type {
  ChatCitationSelector,
  ChatCitationSource,
} from "@openducktor/frontend-core/citations/chat-citations";
import {
  type CitedPassage,
  citeMarkdownPassage,
  citePlainTextPassage,
} from "@openducktor/frontend-core/citations/markdown-citations";
import { documentCitationText } from "@/rich-content/markdown/citation-text";
import { readMarkdownDocument } from "@/rich-content/markdown/markdown-document";

/** The text that the Cite page shows, and the source that a citation of it points to. */
export type CiteRequest = {
  readonly source: ChatCitationSource;
  readonly text: string;
  /** The Markdown and the selector of the passage that `selector` finds in the source. */
  readonly cite: (selector: ChatCitationSelector) => CitedPassage | null;
};

/** The Cite request of Markdown, whose citation text `text` the Cite page shows. */
export const markdownCiteRequest = (
  source: ChatCitationSource,
  markdown: string,
  text: string,
): CiteRequest => ({
  source,
  text,
  cite: (selector) => citeMarkdownPassage(markdown, selector),
});

/** The Cite request of a whole Markdown text, such as a task document. */
export const wholeMarkdownCiteRequest = (
  source: ChatCitationSource,
  markdown: string,
  /** The parse cache key of the Markdown. */
  revision: string,
): CiteRequest =>
  markdownCiteRequest(
    source,
    markdown,
    documentCitationText(readMarkdownDocument(markdown, revision)).text,
  );

/** The Cite request of a plain text, whose lines a citation keeps in a text fence. */
export const plainTextCiteRequest = (source: ChatCitationSource, text: string): CiteRequest => ({
  source,
  text,
  cite: (selector) => citePlainTextPassage(text, selector),
});
