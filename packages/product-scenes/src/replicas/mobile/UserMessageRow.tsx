// A message of the user with its time, as user-message-row.tsx in
// apps/mobile/src/features/session/transcript/rows: a bubble at the trailing edge on the chat
// surface, and the time under it. A message that the agent has not read yet, such as a steered
// message, has a dashed violet outline and the Unread pill. A scene removes `data-unread` when
// the agent reads it. The text keeps its line breaks. The diff comments of a message show as chips
// over its text.
import type { ReactElement } from "react";
import { type FeedbackComment, FeedbackChips } from "./FeedbackChip";
import "./UserMessageRow.css";

type UserMessageRowProps = {
  text: string;
  /** The message time with seconds, such as 9:48:53 AM. */
  time: string;
  /** The diff comments that the message carries. */
  comments?: readonly FeedbackComment[];
  /** True while the agent has not read the message. */
  unread?: boolean | undefined;
  row?: string;
  hidden?: boolean | undefined;
};

export function UserMessageRow({
  text,
  time,
  comments = [],
  unread = false,
  row,
  hidden,
}: UserMessageRowProps): ReactElement {
  return (
    <div
      className="mob-message"
      hidden={hidden}
      data-row={row}
      data-unread={unread ? "" : undefined}
    >
      <div className="mob-message-bubble">
        {comments.length > 0 && <FeedbackChips comments={comments} />}
        <p>{text}</p>
      </div>
      <div className="mob-message-meta">
        <span className="mob-message-unread">Unread</span>
        <span className="mob-message-time">{time}</span>
      </div>
    </div>
  );
}
