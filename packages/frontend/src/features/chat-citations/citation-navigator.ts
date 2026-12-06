import type { SentChatCitation } from "@openducktor/frontend-core/citations/chat-citation-block";
import type { ChatCitationSource } from "@openducktor/frontend-core/citations/chat-citations";
import {
  clearOpenedCitation,
  findCitedRange,
  openedCitationStore,
  showOpenedCitation,
} from "./citation-highlights";
import {
  type CitationSourceRegistry,
  createCitationSourceRegistry,
} from "./citation-source-registry";

/** Opens a cited passage. `onUnavailable` runs when the client cannot find it. */
export type OpenCitation = (citation: SentChatCitation, onUnavailable: () => void) => void;

/** How one surface, such as a transcript or the Artifacts tab, brings a cited source into view. */
export type CitationReveal = {
  /**
   * Brings the source into view and returns the key of its root, or null when the surface cannot
   * show it. It calls `onShown` when the root is in view, at once or later.
   */
  show: (source: ChatCitationSource, onShown: () => void) => string | null;
  /** The element that scrolls a root of the surface, or null. */
  scrollContainer: (root: HTMLElement) => HTMLElement | null;
};

/**
 * Opens sent citations on one surface. It brings the source into view, and marks the cited
 * occurrence when the root of the source is in view and has reported. The roots of the surface
 * report to it. Each open removes the last mark on the page.
 */
export type CitationNavigator = CitationSourceRegistry & {
  open: OpenCitation;
  /** Stops the pending open and removes the mark of this navigator, as on a session change. */
  reset: () => void;
};

type PendingOpen = {
  key: string | null;
  citation: SentChatCitation;
  shown: boolean;
  onUnavailable: () => void;
};

/** Scrolls a range to the middle of its scroll container when it is out of view. */
const scrollIntoView = (range: Range, container: HTMLElement | null): void => {
  if (!container) return;
  const view = container.getBoundingClientRect();
  const rect = range.getBoundingClientRect();
  if (rect.top < view.top || rect.bottom > view.bottom) {
    container.scrollTop += rect.top - view.top - Math.max(0, (view.height - rect.height) / 2);
  }
};

/**
 * A navigator for the surface of `reveal`. `next` opens a citation that the surface cannot show,
 * such as an artifact citation in a transcript. Without it, the citation is unavailable.
 */
export const createCitationNavigator = (
  reveal: CitationReveal,
  next: () => OpenCitation | null = () => null,
): CitationNavigator => {
  let pending: PendingOpen | null = null;

  const tryMark = (): void => {
    const open = pending;
    const root = open?.key && open.shown ? registry.readRoot(open.key) : null;
    if (!open?.key || !root) return;
    pending = null;
    const range = findCitedRange(root.element, open.citation.selector);
    if (!range) {
      open.onUnavailable();
      return;
    }
    showOpenedCitation(range, {
      registry: navigator,
      sourceKey: open.key,
      citation: open.citation,
    });
    scrollIntoView(range, reveal.scrollContainer(root.element));
  };

  const registry = createCitationSourceRegistry((key) => {
    if (pending?.key === key) tryMark();
  });

  const navigator: CitationNavigator = {
    ...registry,
    open: (citation, onUnavailable) => {
      clearOpenedCitation();
      const open: PendingOpen = { key: null, citation, shown: false, onUnavailable };
      pending = open;
      const key = reveal.show(citation.source, () => {
        if (pending !== open) return;
        open.shown = true;
        tryMark();
      });
      if (key === null) {
        pending = null;
        const forward = next();
        if (forward) forward(citation, onUnavailable);
        else onUnavailable();
        return;
      }
      open.key = key;
      tryMark();
    },
    reset: () => {
      pending = null;
      if (openedCitationStore.read()?.registry === navigator) clearOpenedCitation();
    },
  };
  return navigator;
};
