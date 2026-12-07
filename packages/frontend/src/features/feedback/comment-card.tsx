import { Check, Pencil, Trash2 } from "lucide-react";
import { type ReactElement, type ReactNode, useState } from "react";
import { Button } from "@/components/ui/button";
import { Textarea } from "@/components/ui/textarea";
import { cn } from "@/lib/utils";
import { FEEDBACK_KIND_ICONS, type FeedbackKind } from "./feedback-kind";

/**
 * The card takes the app font by name: inside the diff viewer, the diff styles set their own
 * `--font-sans` and a smaller size.
 */
const CARD_CLASS_NAME =
  "flex flex-col font-[family-name:var(--app-font-sans)] text-[13px] leading-5";

/**
 * A card with a border, as in the diff panel, or the plain inside of a popover. A popover floats
 * over the text, so it has more space around its content.
 */
type CommentSurface = "card" | "popover";

const SURFACES = {
  card: "gap-2.5 p-3 rounded-lg border border-border bg-card shadow-xs",
  popover: "gap-3 p-4",
} satisfies Record<CommentSurface, string>;

/** The text field of a comment that the user writes, with its edit controls. */
export type CommentEditing = {
  text: string;
  onChange: (text: string) => void;
  onCancel: () => void;
  onSave: (text: string) => void;
};

/** What every comment card shows: its kind, its target, and what the comment points at. */
type CommentCardBase = {
  kind: FeedbackKind;
  target: string;
  /** A second line under the target, such as the file and the diff. */
  subtitle?: string | null;
  /** What the comment points at, such as the quote or the code lines, or null at its source. */
  details?: ReactNode;
  comment: string;
  /** More actions on the left of the footer, such as Show in source. */
  actions?: ReactNode;
  surface: CommentSurface;
};

/**
 * A sent comment, as every feedback kind shows it: a diff comment, a comment on a passage, or a
 * browser annotation. It is history, so it is read-only.
 */
export function SentCommentCard({
  kind,
  target,
  subtitle = null,
  details = null,
  comment,
  actions = null,
  surface,
}: CommentCardBase): ReactElement {
  return (
    <CommentCardFrame
      kind={kind}
      target={target}
      subtitle={subtitle}
      statusLabel={null}
      details={details}
      surface={surface}
    >
      <CommentText comment={comment} />
      {actions ? <CommentFooter actions={actions} /> : null}
    </CommentCardFrame>
  );
}

/**
 * A comment that waits for the next message, or that is in a send. It opens read-only, with Edit
 * and Remove, which stay off while it sends. Edit shows the text field with Cancel on the left and
 * Save on the right, as every form of the app.
 */
export function PendingCommentCard({
  kind,
  target,
  subtitle = null,
  details = null,
  comment,
  actions = null,
  surface,
  sending,
  editing,
  requiresText,
  onEdit,
  onRemove,
}: CommentCardBase & {
  /** True while the comment is in a send. */
  sending: boolean;
  /** The text field while the user edits the comment, or null. */
  editing: CommentEditing | null;
  /** True when the comment cannot be empty, as a diff comment. */
  requiresText: boolean;
  onEdit: () => void;
  onRemove: () => void;
}): ReactElement {
  return (
    <CommentCardFrame
      kind={kind}
      target={target}
      subtitle={subtitle}
      statusLabel={sending ? "Sending" : "Pending"}
      details={details}
      surface={surface}
    >
      {editing ? (
        <CommentEditor editing={editing} requiresText={requiresText} submitLabel="Save" />
      ) : (
        <>
          <CommentText comment={comment} />
          <CommentFooter actions={actions}>
            <Button type="button" variant="outline" size="sm" disabled={sending} onClick={onEdit}>
              <Pencil className="size-3.5" />
              Edit
            </Button>
            <Button
              type="button"
              variant="destructive"
              size="sm"
              disabled={sending}
              onClick={onRemove}
            >
              <Trash2 className="size-3.5" />
              Remove
            </Button>
          </CommentFooter>
        </>
      )}
    </CommentCardFrame>
  );
}

/** The card of a comment: its kind, its target, its status, and what the comment points at. */
function CommentCardFrame({
  kind,
  target,
  subtitle,
  statusLabel,
  details,
  surface,
  children,
}: {
  kind: FeedbackKind;
  target: string;
  subtitle: string | null;
  /** The status of a pending comment, or null for a sent one. */
  statusLabel: string | null;
  details: ReactNode;
  surface: CommentSurface;
  children: ReactNode;
}): ReactElement {
  const { icon: KindIcon, className: iconClassName } = FEEDBACK_KIND_ICONS[kind];
  return (
    <div className={cn(CARD_CLASS_NAME, SURFACES[surface])} data-testid="comment-card">
      <div className="flex items-start gap-2">
        <KindIcon aria-hidden="true" className={cn("mt-0.5 size-4 shrink-0", iconClassName)} />
        <div className="min-w-0 flex-1">
          <p className="truncate text-sm font-medium text-foreground">{target}</p>
          {subtitle ? <p className="truncate text-xs text-muted-foreground">{subtitle}</p> : null}
        </div>
        {statusLabel ? (
          <span className="shrink-0 rounded-full bg-[color-mix(in_oklab,var(--citation-accent)_14%,transparent)] px-2 py-0.5 text-[11px] font-medium text-[var(--citation-accent)]">
            {statusLabel}
          </span>
        ) : null}
      </div>
      {details ? <div className="max-h-56 overflow-y-auto">{details}</div> : null}
      {children}
    </div>
  );
}

function CommentText({ comment }: { comment: string }): ReactElement {
  return comment.trim().length > 0 ? (
    <p className="text-[13px] leading-5 whitespace-pre-wrap break-words text-foreground">
      {comment}
    </p>
  ) : (
    <p className="text-[13px] text-muted-foreground">No comment</p>
  );
}

/** The actions of a card. A narrow card puts the end actions on a second line, at the end edge. */
function CommentFooter({
  actions,
  children = null,
}: {
  actions: ReactNode;
  children?: ReactNode;
}): ReactElement {
  return (
    <div className="flex flex-wrap items-center gap-2">
      {actions}
      <div className="ml-auto flex items-center gap-2">{children}</div>
    </div>
  );
}

/**
 * The text field of a comment and its buttons: Cancel on the left, the save button on the right.
 * Cmd or Ctrl+Enter saves, and Escape cancels.
 */
function CommentEditor({
  editing,
  requiresText,
  submitLabel,
  placeholder = "Add a comment for the agent",
}: {
  editing: CommentEditing;
  requiresText: boolean;
  submitLabel: string;
  placeholder?: string | undefined;
}): ReactElement {
  const canSave = !requiresText || editing.text.trim().length > 0;
  const save = (): void => {
    if (canSave) editing.onSave(editing.text);
  };
  return (
    <form
      className="flex flex-col gap-2.5"
      onSubmit={(event) => {
        event.preventDefault();
        save();
      }}
      onKeyDown={(event) => {
        if (event.key === "Escape") {
          event.stopPropagation();
          editing.onCancel();
        }
        if (event.key === "Enter" && (event.metaKey || event.ctrlKey)) {
          event.preventDefault();
          save();
        }
      }}
    >
      <Textarea
        // The field opens for the comment, so it takes the keyboard at once.
        autoFocus
        rows={3}
        className="min-h-20 resize-y text-[13px] leading-5"
        value={editing.text}
        placeholder={placeholder}
        aria-label="Comment"
        // Edit goes on from the end of the saved text.
        onFocus={(event) => {
          const end = event.target.value.length;
          event.target.setSelectionRange(end, end);
        }}
        onChange={(event) => editing.onChange(event.target.value)}
      />
      <div className="flex items-center justify-between gap-2">
        <Button type="button" variant="outline" size="sm" onClick={editing.onCancel}>
          Cancel
        </Button>
        <Button type="submit" size="sm" disabled={!canSave} data-testid="comment-card-save">
          <Check className="size-4" />
          {submitLabel}
        </Button>
      </div>
    </form>
  );
}

/** A new comment: its target on top, then the text field with Cancel and Comment. */
export function NewCommentCard({
  kind,
  target,
  editing,
  requiresText = false,
  placeholder,
  surface,
}: {
  kind: FeedbackKind;
  target: string;
  editing: CommentEditing;
  requiresText?: boolean;
  placeholder?: string | undefined;
  surface: CommentSurface;
}): ReactElement {
  const { icon: KindIcon, className: iconClassName } = FEEDBACK_KIND_ICONS[kind];
  return (
    <div className={cn(CARD_CLASS_NAME, SURFACES[surface])} data-testid="new-comment-card">
      <div className="flex items-center gap-2">
        <KindIcon aria-hidden="true" className={cn("size-4 shrink-0", iconClassName)} />
        <p className="truncate text-sm font-medium text-foreground">{target}</p>
      </div>
      <CommentEditor
        editing={editing}
        requiresText={requiresText}
        submitLabel="Comment"
        placeholder={placeholder}
      />
    </div>
  );
}

/**
 * The edit state of a comment that its card keeps: Edit opens the field with the saved text, and
 * Save or Cancel closes it.
 */
/** The edit state of a comment, and the action that opens its text field. */
type CommentEditState = { editing: CommentEditing | null; startEditing: () => void };

export const useCommentEditing = (
  comment: string,
  save: (text: string) => void,
): CommentEditState => {
  const [text, setText] = useState<string | null>(null);
  return {
    editing:
      text === null
        ? null
        : {
            text,
            onChange: setText,
            onCancel: () => setText(null),
            onSave: (next) => {
              save(next.trim());
              setText(null);
            },
          },
    startEditing: () => setText(comment),
  };
};
