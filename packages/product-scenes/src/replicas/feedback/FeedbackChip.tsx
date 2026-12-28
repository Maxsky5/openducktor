// The feedback that a message carries, as compact chips: FeedbackChip of feedback-chip.tsx in
// packages/frontend/src/features/feedback. A chip shows the icon of its kind, its target, and the
// start of its comment. The chips of the next message sit in one row at the top of the composer card
// (pending-feedback-row.tsx), each with a cross. A sent message starts with the same chips,
// read-only (sent-feedback-row.tsx).
import {
  FileDiff,
  type LucideIcon,
  MessageSquareText,
  SquareDashedMousePointer,
  X,
} from "lucide-react";
import type { ComponentProps, ReactElement, ReactNode } from "react";
import { classes } from "../classes";
import { flag } from "../flag";
import "../transcript/UserMessage.css";
import "./citation.css";
import "./FeedbackChip.css";

/** What a comment points at: a passage of a chat, diff lines, or an element of a page. */
export type FeedbackKind = "passage" | "diff" | "page";

/** The icon of each kind, from feedback-kind.ts. Each kind has its own color. */
const KIND_ICONS = {
  passage: MessageSquareText,
  diff: FileDiff,
  page: SquareDashedMousePointer,
} as const satisfies Record<FeedbackKind, LucideIcon>;

/** The icon of the kind of a comment, in its color. */
export function FeedbackIcon({
  kind,
  className,
}: {
  kind: FeedbackKind;
  className?: string;
}): ReactElement {
  const Icon = KIND_ICONS[kind];
  return <Icon className={classes("fk-icon", className)} data-kind={kind} />;
}

type FeedbackChipProps = Omit<ComponentProps<"span">, "children"> & {
  kind?: FeedbackKind;
  /**
   * What the comment is about, such as `Agent message`, `use-search-shortcut.ts:10` for a diff
   * line, or `Fieldnotes #1` for the first annotation of a page.
   */
  target: string;
  /** The comment. */
  text: string;
  /** A pending chip has a cross that removes it. */
  removable?: boolean;
  /** The comment card of the chip is open. */
  open?: boolean;
};

export function FeedbackChip({
  kind = "passage",
  target,
  text,
  removable = false,
  open = false,
  ...attributes
}: FeedbackChipProps): ReactElement {
  return (
    <span
      className="fk-chip"
      data-removable={flag(removable)}
      data-open={flag(open)}
      data-chip=""
      {...attributes}
    >
      <FeedbackIcon kind={kind} className="i14" />
      <span className="fk-target">{target}</span>
      <span className="fk-text">{text}</span>
      {removable && (
        <span className="fk-remove">
          <X className="i14" />
        </span>
      )}
    </span>
  );
}

/** The chips of the next message, at the top of the composer card: the `feedback` of the composer. */
export function PendingFeedback({
  hidden = false,
  children,
}: {
  hidden?: boolean;
  children: ReactNode;
}): ReactElement {
  return (
    <div className="fk-pending" hidden={hidden} data-pending-feedback="">
      {children}
    </div>
  );
}

type FeedbackMessageProps = {
  time: string;
  row?: string | undefined;
  /** The chips of the feedback. */
  feedback: ReactNode;
  /** The comment card of a chip, which opens above it. */
  card?: ReactNode;
  /** The attachments, such as the screenshots of annotations. */
  files?: ReactNode;
  /** The text. A message can carry only feedback. */
  children?: ReactNode;
};

/**
 * A user message that carried feedback: UserMessageDisplayContent of
 * agent-chat-message-card-content.tsx. The feedback comes first, so the message reads as a reply to
 * it.
 */
export function FeedbackMessage({
  time,
  row,
  feedback,
  card,
  files,
  children,
}: FeedbackMessageProps): ReactElement {
  return (
    <div className="st-user" data-row={row}>
      <div className="fk-bubble">
        <div className="fk-sent">
          {feedback}
          {card}
        </div>
        {children && <div className="fk-message">{children}</div>}
        {files && <div className="fk-files">{files}</div>}
      </div>
      <time>{time}</time>
    </div>
  );
}
