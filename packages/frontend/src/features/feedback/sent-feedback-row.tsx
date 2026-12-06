import type { SentChatCitation } from "@openducktor/frontend-core/citations/chat-citation-block";
import type { SentReviewComment } from "@openducktor/frontend-core/drafts/review-comment-message";
import { type ReactElement, use } from "react";
import type { SentBrowserAnnotation } from "@/features/browser-annotations/browser-annotation-message";
import { ChatCitationNavigatorContext } from "@/features/chat-citations/chat-citation-navigator";
import { cn } from "@/lib/utils";
import { sentDiffItem } from "./diff-feedback";
import { FeedbackItemChip } from "./feedback-item";
import { sentPageItem } from "./page-feedback";
import { sentPassageItem } from "./passage-feedback";

/**
 * The feedback of a sent or queued message as read-only chips. Each chip opens the quote or the
 * lines with the comment, so the message stays readable when the source is gone.
 */
export function SentFeedbackRow({
  citations,
  reviewComments = [],
  annotations = [],
  className,
}: {
  citations: readonly SentChatCitation[];
  reviewComments?: readonly SentReviewComment[];
  annotations?: readonly SentBrowserAnnotation[];
  className?: string;
}): ReactElement | null {
  const chat = { at: "chat", navigator: use(ChatCitationNavigatorContext) } as const;
  if (citations.length + reviewComments.length + annotations.length === 0) return null;
  // A sent message never changes, and two items can be the same, so the place of an item keys it.
  return (
    <div role="group" aria-label="Feedback" className={cn("flex flex-wrap gap-1.5", className)}>
      {citations.map((citation, index) => (
        // react-doctor-disable-next-line react-doctor/no-array-index-as-key
        <FeedbackItemChip key={`passage-${index}`} item={sentPassageItem(citation, chat)} />
      ))}
      {reviewComments.map((comment, index) => (
        // react-doctor-disable-next-line react-doctor/no-array-index-as-key
        <FeedbackItemChip key={`diff-${index}`} item={sentDiffItem(comment)} />
      ))}
      {annotations.map((annotation) => (
        <FeedbackItemChip key={`page-${annotation.number}`} item={sentPageItem(annotation)} />
      ))}
    </div>
  );
}
