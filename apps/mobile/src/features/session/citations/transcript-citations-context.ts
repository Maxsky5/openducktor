import type { SentChatCitation } from "@openducktor/frontend-core/citations/chat-citation-block";
import type { ChatCitation } from "@openducktor/frontend-core/citations/chat-citation-store";
import type { ChatCitationSource } from "@openducktor/frontend-core/citations/chat-citations";
import type { SentReviewComment } from "@openducktor/frontend-core/drafts/review-comment-message";
import { createContext, use, useCallback, useSyncExternalStore } from "react";
import {
  type MarkdownMarkLayout,
  MarkdownMarkRevealContext,
} from "@/rich-content/markdown/markdown-context";
import { useCitationOwnerKey } from "./session-citation-slots";
import type { CitationMark, ReplyPartTexts } from "./transcript-citations";
import { subscribeToNothing, type ValueSlot } from "./value-slot";

/** The mark of the cited passage that the user opened last. */
type CitationMarkStore = ValueSlot<CitationMark | null>;

/**
 * A sent feedback item that a sheet shows: a comment on a passage or a diff comment of a message,
 * or the sent comment of the passage that the user opened from a message.
 */
export type SentFeedbackItem =
  | { kind: "passage"; citation: SentChatCitation }
  | { kind: "diff"; comment: SentReviewComment }
  | { kind: "comment"; comment: string };

/**
 * The citation actions of the transcript list. The value stays the same while the list lives, so
 * the rows do not render again when the list or the rows change.
 */
export type TranscriptCitations = {
  /** Opens the Cite sheet of a reply row. */
  citeReply: (messageId: string) => void;
  /** Shows the passage of a sent citation in the transcript, or says why it cannot. */
  openCitation: (citation: SentChatCitation) => void;
  /** Opens the sheet of a sent feedback item. The transcript has one sheet for all rows. */
  showSentFeedback: (item: SentFeedbackItem) => void;
  /** Opens the sheet of a pending comment on a passage of a reply, to edit or remove it. */
  showPendingComment: (citation: ChatCitation) => void;
  /** The citation source of a reply row, by its message ID, or null for a row that is no reply. */
  sourceOf: (messageId: string) => ChatCitationSource | null;
  /** The citation texts of the parts of a long reply row, or null for a row that shows whole. */
  partTextsOf: (messageId: string) => ReplyPartTexts | null;
  marks: CitationMarkStore;
};

export const TranscriptCitationsContext = createContext<TranscriptCitations | null>(null);

/** The citation actions of the transcript list, for a part of a row. */
export const useTranscriptCitations = (): TranscriptCitations => {
  const citations = use(TranscriptCitationsContext);
  if (citations === null)
    throw new Error("Message feedback renders only inside a transcript list.");
  return citations;
};

/** The citation actions for a Cite control, or null when the chat cannot take citations. */
export const useCiteActions = (): TranscriptCitations | null => {
  const citations = use(TranscriptCitationsContext);
  return useCitationOwnerKey() === null ? null : citations;
};

/** The value that `read` gives for the opened mark, or `empty` outside a transcript list. */
const useMarkValue = <Value>(read: (mark: CitationMark | null) => Value, empty: Value): Value => {
  const marks = use(TranscriptCitationsContext)?.marks ?? null;
  const readStore = useCallback(
    (): Value => (marks === null ? empty : read(marks.read())),
    [empty, marks, read],
  );
  return useSyncExternalStore(marks?.subscribe ?? subscribeToNothing, readStore);
};

/** The mark of the cited passage in the source row of `messageId`, or null. */
export const useCitationMark = (messageId: string): CitationMark | null =>
  useMarkValue(
    useCallback(
      (mark: CitationMark | null) => (mark?.messageId === messageId ? mark : null),
      [messageId],
    ),
    null,
  );

/**
 * The reveal of the list for the part of a long reply where the opened passage starts, or null
 * for any other part. Every part marks its range of the passage, but only the start part tells
 * the list where to scroll.
 */
export const useMarkReveal = (
  partKey: string,
): ((mark: MarkdownMarkLayout | null) => void) | null => {
  const reveal = use(MarkdownMarkRevealContext);
  const starts = useMarkValue(
    useCallback(
      (mark: CitationMark | null) => mark?.kind === "parts" && mark.startPartKey === partKey,
      [partKey],
    ),
    false,
  );
  return starts ? reveal : null;
};
