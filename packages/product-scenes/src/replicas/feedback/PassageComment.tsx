// The cards of a comment on a passage. NewComment is the box that opens at the selection:
// NewCommentCard of comment-card.tsx in citation-selection-button.tsx. SentComment is the card that
// a chip of a sent message opens in a popover: SentCommentCard with the quote of citation-quote.tsx
// and Show in source of feedback-item.tsx. Sources: packages/frontend/src/features/feedback and
// packages/frontend/src/features/chat-citations.
import { Check, LocateFixed } from "lucide-react";
import type { ReactElement, ReactNode } from "react";
import { Button } from "../ui/Button";
import { COMMENT_LABEL } from "./CitedPassage";
import { FeedbackIcon } from "./FeedbackChip";
import "./citation.css";
import "./PassageComment.css";

/** The words of the cards. */
export const COMMENT_TEXT = {
  title: (target: string): string => `Comment on ${target}`,
  placeholder: "What should the agent know about this passage?",
  cancel: "Cancel",
  source: "Show in source",
} as const;

function CardTitle({ children }: { children: string }): ReactElement {
  return (
    <span className="cit-title">
      <FeedbackIcon kind="passage" className="i16" />
      <b>{children}</b>
    </span>
  );
}

/** The text field of a comment. A scene types the comment in it. */
export function CommentField({ placeholder }: { placeholder: string }): ReactElement {
  return (
    <span className="cit-field" data-comment-field="">
      <span className="typed" data-comment-text="" />
      <span className="cit-placeholder">{placeholder}</span>
      <svg className="cit-grip" viewBox="0 0 10 10" aria-hidden="true">
        <path d="M9 1 1 9M9 5.5 5.5 9" />
      </svg>
    </span>
  );
}

/** The comment box at a selection. A scene types the comment. */
export function NewComment({ target }: { target: string }): ReactElement {
  return (
    <div className="cit-box" hidden data-comment-box="">
      <CardTitle>{COMMENT_TEXT.title(target)}</CardTitle>
      <CommentField placeholder={COMMENT_TEXT.placeholder} />
      <span className="cit-foot">
        <Button variant="outline" size="sm">
          {COMMENT_TEXT.cancel}
        </Button>
        <Button size="sm" data-comment-save="">
          <Check />
          {COMMENT_LABEL}
        </Button>
      </span>
    </div>
  );
}

type SentCommentProps = {
  target: string;
  /** The quote of the passage. */
  quote: ReactNode;
  comment: string;
};

/** The comment card of a chip, open above the chip. */
export function SentComment({ target, quote, comment }: SentCommentProps): ReactElement {
  return (
    <div className="cit-card" data-comment-card="">
      <CardTitle>{target}</CardTitle>
      <div className="cit-quote">{quote}</div>
      <div>{comment}</div>
      <span className="cit-source">
        <LocateFixed className="i14" />
        {COMMENT_TEXT.source}
      </span>
    </div>
  );
}
