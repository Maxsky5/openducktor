import { readSentCitations, type SentChatCitation } from "../../citations/chat-citation-block";
import {
  readSentReviewComments,
  type SentReviewComment,
} from "../../drafts/review-comment-message";

/**
 * The blocks that a sent message carries after the user text. The text from `start` to `end` holds
 * them, and `start` is the end of the text before them without trailing whitespace.
 */
export type SentMessageBlocks = {
  start: number;
  end: number;
  citations: SentChatCitation[];
  reviewComments: SentReviewComment[];
};

/**
 * The blocks of a sent message text, or null when it has none. The message has the user text, the
 * Git diff comments block, and the cited passages block, in this order. Other text, such as browser
 * annotations, can follow the citations block. The diff comments block must end where the
 * citations block starts, so the two blocks make one range.
 */
export const readSentMessageBlocks = (text: string): SentMessageBlocks | null => {
  const citations = readSentCitations(text);
  const reviewComments = readSentReviewComments(
    citations === null ? text : text.slice(0, citations.start),
  );
  if (citations === null) {
    if (reviewComments === null) return null;
    const { start, end, items } = reviewComments;
    return { start, end, citations: [], reviewComments: items };
  }
  return {
    start: reviewComments === null ? citations.start : reviewComments.start,
    end: citations.end,
    citations: citations.items,
    reviewComments: reviewComments === null ? [] : reviewComments.items,
  };
};
