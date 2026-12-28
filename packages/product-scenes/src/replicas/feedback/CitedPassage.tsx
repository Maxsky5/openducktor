// A passage of a reply that the visitor comments on, and the parts that show at it. The passage
// shows the selection of the visitor, then the mark of a comment: ::highlight(chat-citation-draft)
// and ::highlight(chat-citation-pending) of chat-citations.css. The Comment button floats above the
// first line of the selection (citation-selection-button.tsx), and the pin of a pending comment sits
// in the gutter before it (passage-comment-layer.tsx). passage.ts moves the parts.
import { MessageSquarePlus, MessageSquareText } from "lucide-react";
import type { ReactElement } from "react";
import "./citation.css";
import "./CitedPassage.css";

/** The label of the button at a selection. */
export const COMMENT_LABEL = "Comment";

/** The passage in the text of the reply. A scene shows its selection and its mark. */
export function CitedPassage({ children }: { children: string }): ReactElement {
  return (
    <span className="cit-passage" data-passage="">
      <span className="cit-selection" data-selection="">
        {children}
      </span>
    </span>
  );
}

/** The button that shows while the visitor selects a passage. */
export function CommentButton(): ReactElement {
  return (
    <span className="cit-button" hidden data-comment-button="">
      <MessageSquarePlus />
      {COMMENT_LABEL}
    </span>
  );
}

/** The pin of a pending comment. Its row is its positioned parent. */
export function PassagePin(): ReactElement {
  return (
    <span className="cit-pin" hidden data-passage-pin="">
      <MessageSquareText />
    </span>
  );
}
