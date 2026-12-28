// The comment cards under the lines of a diff: comment-card.tsx of the feedback feature, as
// file-diff-comments.tsx shows them. Without `text` it is the form of a new comment, which a scene
// types into. With `text` it is the saved comment, which waits for the next message. The lines show
// just above, so the card shows only the comment. The Trash2 icon of the product is Trash in
// Lucide 1.
import { Check, Pencil, Trash } from "lucide-react";
import type { ReactElement } from "react";
import { FeedbackIcon } from "../feedback/FeedbackChip";
import { CommentField, COMMENT_TEXT } from "../feedback/PassageComment";
import { Button } from "../ui/Button";
import "./ReviewComment.css";

/** The words of the cards, from file-diff-comments.tsx and comment-card.tsx. */
export const REVIEW_COMMENT_TEXT = {
  new: "New comment",
  saved: "Your comment",
  pending: "Pending",
  placeholder: "Add a comment for the Builder",
  submit: "Comment",
  edit: "Edit",
  remove: "Remove",
} as const;

function CommentForm(): ReactElement {
  return (
    <>
      <div className="cit-title">
        <FeedbackIcon kind="diff" className="i16" />
        <b>{REVIEW_COMMENT_TEXT.new}</b>
      </div>
      <CommentField placeholder={REVIEW_COMMENT_TEXT.placeholder} />
      <div className="cit-foot">
        <Button variant="outline" size="sm">
          {COMMENT_TEXT.cancel}
        </Button>
        <Button size="sm" data-disabled data-comment-save>
          <Check />
          {REVIEW_COMMENT_TEXT.submit}
        </Button>
      </div>
    </>
  );
}

function SavedComment({ text }: { text: string }): ReactElement {
  return (
    <>
      <div className="cit-title">
        <FeedbackIcon kind="diff" className="i16" />
        <b>{REVIEW_COMMENT_TEXT.saved}</b>
        <span className="rc-status">{REVIEW_COMMENT_TEXT.pending}</span>
      </div>
      <p className="rc-text">{text}</p>
      <div className="rc-actions">
        <Button variant="outline" size="sm">
          <Pencil className="i14" />
          {REVIEW_COMMENT_TEXT.edit}
        </Button>
        <Button variant="destructive" size="sm">
          <Trash className="i14" />
          {REVIEW_COMMENT_TEXT.remove}
        </Button>
      </div>
    </>
  );
}

export function ReviewComment({ text }: { text?: string }): ReactElement {
  return (
    <div className="rc" data-comment="">
      <div className="rc-card">
        {text === undefined ? <CommentForm /> : <SavedComment text={text} />}
      </div>
    </div>
  );
}
