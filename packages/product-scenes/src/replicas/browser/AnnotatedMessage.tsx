// A user message that carried browser annotations, as agent-chat-message-card-content.tsx shows
// it: one feedback chip for each annotation, with the title of the page and the number of the
// annotation, then the text, and then the screenshot of each annotation as an image chip of
// agent-chat-attachment-chip.tsx. Each shot holds a copy of the captured element, and the chip
// crops it as object-cover does.
import { ImageIcon } from "lucide-react";
import type { ReactElement, ReactNode } from "react";
import { FeedbackChip, FeedbackMessage } from "../feedback/FeedbackChip";
import "./AnnotatedMessage.css";

type AnnotationChipsProps = {
  /** The title of the annotated page. */
  page: string;
  /** The comment of each annotation, in annotation order. */
  comments: readonly string[];
  /** The chips of the composer have a cross. */
  removable?: boolean;
};

/**
 * One chip for each annotation, which page-feedback.tsx names by the page and the number of the
 * annotation. A scene shows the chip of the composer when the annotation is saved.
 */
export function AnnotationChips({
  page,
  comments,
  removable = false,
}: AnnotationChipsProps): ReactElement[] {
  return comments.map((comment, index) => (
    <FeedbackChip
      kind="page"
      target={`${page} #${index + 1}`}
      text={comment}
      removable={removable}
      data-annotation={index + 1}
      key={comment}
    />
  ));
}

type AnnotatedMessageProps = Omit<AnnotationChipsProps, "removable"> & {
  text: string;
  /** The screenshot of each annotation, in annotation order. */
  shots: readonly ReactNode[];
  time: string;
  row?: string;
};

export function AnnotatedMessage({
  text,
  page,
  comments,
  shots,
  time,
  row,
}: AnnotatedMessageProps): ReactElement {
  return (
    <FeedbackMessage
      time={time}
      row={row}
      feedback={<AnnotationChips page={page} comments={comments} />}
      files={shots.map((shot, index) => (
        // The shots keep their order, so the index is a stable key.
        <div className="am-file" data-annotation={index + 1} key={index}>
          <div className="am-thumb">{shot}</div>
          <div className="am-name">
            <ImageIcon />
            <span>annotation-{index + 1}.png</span>
          </div>
        </div>
      ))}
    >
      {text}
    </FeedbackMessage>
  );
}
