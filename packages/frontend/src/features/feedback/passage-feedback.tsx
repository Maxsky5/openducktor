import type { SentChatCitation } from "@openducktor/frontend-core/citations/chat-citation-block";
import type {
  ChatCitation,
  ChatCitationStoreApi,
} from "@openducktor/frontend-core/citations/chat-citation-store";
import {
  citationChipText,
  citationSourceLabel,
} from "@openducktor/frontend-core/citations/chat-citations";
import type { CitationNavigator } from "@/features/chat-citations/citation-navigator";
import { CitationQuote } from "@/features/chat-citations/citation-quote";
import type { FeedbackItem } from "./feedback-item";

/** A popover shows up to this many quote lines before it folds the quote. */
const QUOTE_LINES = 6;

/**
 * Where a passage comment shows. In the chat, it shows its quote, and Show in source when the chat
 * has a navigator. At its source, the passage shows just above it.
 */
export type PassagePlace = { at: "chat"; navigator: CitationNavigator | null } | { at: "source" };

export const AT_SOURCE: PassagePlace = { at: "source" };

/** A sent passage comment, read-only. */
export const sentPassageItem = (citation: SentChatCitation, place: PassagePlace): FeedbackItem => {
  const navigator = place.at === "chat" ? place.navigator : null;
  return {
    kind: "passage",
    target: citationSourceLabel(citation.source),
    subtitle: null,
    chipText: citationChipText(citation),
    comment: citation.comment,
    details:
      place.at === "chat" ? (
        <CitationQuote markdown={citation.markdown} foldedLines={QUOTE_LINES} />
      ) : null,
    pending: null,
    source: navigator
      ? {
          open: (onUnavailable) => navigator.open(citation, onUnavailable),
          unavailableNotice:
            "The original passage is unavailable. The quote above stays as it was sent.",
        }
      : null,
  };
};

/** A pending passage comment of the chat of `ownerKey`. Only its comment can change. */
export const pendingPassageItem = (
  citation: ChatCitation,
  ownerKey: string,
  store: ChatCitationStoreApi,
  place: PassagePlace,
): FeedbackItem => ({
  ...sentPassageItem(citation, place),
  pending: {
    sending: citation.status === "submitting",
    requiresText: false,
    update: (comment) => store.getState().updateComment(ownerKey, citation.id, comment),
    remove: () => store.getState().removeCitation(ownerKey, citation.id),
  },
});
