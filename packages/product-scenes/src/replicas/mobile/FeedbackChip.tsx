// The diff comments of a message as compact chips, as feedback-chip.tsx in
// apps/mobile/src/features/feedback: the diff icon in amber, the file with its lines, and the start
// of the comment. The composer shows the comments that go with the next message on one row that
// scrolls sideways (pending-feedback-chips.tsx), and each chip has a cross. A sent message shows
// them over its text, with no cross (sent-feedback.tsx).
import { FileDiff, X } from "lucide-react";
import type { ReactElement } from "react";
import "./FeedbackChip.css";

/** A diff comment: its file and lines, as reviewCommentTarget names them, and its text. */
export type FeedbackComment = { target: string; text: string };

/** The target of a comment on the lines `start` to `end` of the file `path`, such as auth.ts:9–10. */
export function feedbackTarget(path: string, start: number, end: number): string {
  const name = path.slice(path.lastIndexOf("/") + 1);
  return start === end ? `${name}:${start}` : `${name}:${start}–${end}`;
}

type FeedbackChipsProps = {
  comments: readonly FeedbackComment[];
  /** The comments wait in the composer, so the user can remove them. */
  pending?: boolean;
};

export function FeedbackChips({ comments, pending = false }: FeedbackChipsProps): ReactElement {
  return (
    <div className="mob-feedback" data-pending-feedback={pending ? "" : undefined}>
      {comments.map(({ target, text }) => (
        <span key={`${target} ${text}`} className="mob-feedback-chip">
          <span className="mob-feedback-body">
            <FileDiff />
            <span className="mob-feedback-target">{target}</span>
            <span className="mob-feedback-text">{text}</span>
          </span>
          {pending && (
            <span className="mob-feedback-remove">
              <X />
            </span>
          )}
        </span>
      ))}
    </div>
  );
}
