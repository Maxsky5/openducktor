import type { SentChatCitation } from "@openducktor/frontend-core/citations/chat-citation-block";
import {
  type ChatCitationSelector,
  resolveCitationSelector,
} from "@openducktor/frontend-core/citations/chat-citations";
import { type CitationText, readCitationText, toDomRange } from "./citation-dom";
import type { CitationSourceRegistry } from "./citation-source-registry";

/** The CSS highlight of the sent citation that the user opened in its source. */
const OPENED_HIGHLIGHT = "chat-citation";
/** The CSS highlight of the passages with a pending comment. */
const PENDING_HIGHLIGHT = "chat-citation-pending";
/** The CSS highlight of the passage that a new comment is about, while its box is open. */
const DRAFT_HIGHLIGHT = "chat-citation-draft";

/**
 * The range of the cited occurrence in the citation text of a source root, or null when the text
 * does not have it. Read the text once to find many citations in one root.
 */
export const findCitedRangeInText = (
  text: CitationText,
  selector: ChatCitationSelector,
): Range | null => {
  const match = resolveCitationSelector(text.text, selector);
  return match ? toDomRange(text, match.start, match.end) : null;
};

/** The range of the cited occurrence in a source root, or null when the root does not have it. */
export const findCitedRange = (
  element: HTMLElement,
  selector: ChatCitationSelector,
): Range | null => findCitedRangeInText(readCitationText(element), selector);

/** The sent citation that the user opened in its source, and the root that shows it. */
export type OpenedCitation = {
  /** The registry of the surface that shows the root. */
  registry: CitationSourceRegistry;
  sourceKey: string;
  citation: SentChatCitation;
};

// The page has one opened citation, so one mark shows at a time.
let openedCitation: OpenedCitation | null = null;
const openedListeners = new Set<() => void>();

const setOpenedCitation = (next: OpenedCitation | null): void => {
  openedCitation = next;
  for (const listener of openedListeners) listener();
};

/** The opened citation, for `useSyncExternalStore`. Its source root shows its comment at a pin. */
export const openedCitationStore = {
  read: (): OpenedCitation | null => openedCitation,
  subscribe: (listener: () => void): (() => void) => {
    openedListeners.add(listener);
    return () => openedListeners.delete(listener);
  },
};

/** Marks the passage of an opened citation. It replaces the mark of the last opened citation. */
export const showOpenedCitation = (range: Range, opened: OpenedCitation): void => {
  CSS.highlights.set(OPENED_HIGHLIGHT, new Highlight(range));
  setOpenedCitation(opened);
};

/** Removes the mark of the last opened citation. */
export const clearOpenedCitation = (): void => {
  if (openedCitation === null) return;
  CSS.highlights.delete(OPENED_HIGHLIGHT);
  setOpenedCitation(null);
};

/** The pending ranges of each comment layer on the page. Two layers can show at once. */
const pendingRangesByLayer = new Map<string, Range[]>();

/** Marks the passages with a pending comment of one layer. No ranges removes its marks. */
export const showPendingPassages = (layer: string, ranges: Range[]): void => {
  // A layer without marks leaves the page highlights as they are.
  if (ranges.length === 0 && !pendingRangesByLayer.has(layer)) return;
  if (ranges.length === 0) pendingRangesByLayer.delete(layer);
  else pendingRangesByLayer.set(layer, ranges);
  const all = [...pendingRangesByLayer.values()].flat();
  if (all.length === 0) CSS.highlights.delete(PENDING_HIGHLIGHT);
  else CSS.highlights.set(PENDING_HIGHLIGHT, new Highlight(...all));
};

/** Marks the passage of a new comment while its box is open. The result removes the mark. */
export const showDraftPassage = (range: Range): (() => void) => {
  CSS.highlights.set(DRAFT_HIGHLIGHT, new Highlight(range));
  return () => {
    CSS.highlights.delete(DRAFT_HIGHLIGHT);
  };
};
