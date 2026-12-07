import { type ReactElement } from "react";
import type { InlineCommentDraft } from "@openducktor/frontend-core/drafts/inline-comment-draft-store";
import { NewCommentCard, PendingCommentCard } from "@/features/feedback/comment-card";

/**
 * The form of a new comment on the selected diff lines, as every comment form of the chat: the
 * text field, Cancel on the left, and Comment on the right.
 */
export const NewCommentForm = ({
  value,
  onChange,
  onCancel,
  onSave,
  placeholder = "Add a comment for the Builder",
}: {
  placeholder?: string | undefined;
  value: string;
  onChange: (value: string) => void;
  onCancel: () => void;
  onSave: (value: string) => void;
}): ReactElement => {
  return (
    <div data-testid="agent-studio-git-new-comment-form">
      <NewCommentCard
        kind="diff"
        target="New comment"
        placeholder={placeholder}
        requiresText
        editing={{ text: value, onChange, onCancel, onSave }}
        surface="card"
      />
    </div>
  );
};

export const DiffAnnotationShell = ({ children }: { children: ReactElement }): ReactElement => {
  return <div className="py-2 px-4">{children}</div>;
};

/**
 * A pending comment under its diff lines, as the comment cards of the chat: read-only first, with
 * Edit and Remove. The lines show just above, so the card shows only the comment.
 */
export const DraftCommentCard = ({
  comment,
  isEditing,
  editingText,
  onEditingTextChange,
  onStartEditing,
  onCancelEditing,
  onSaveEditing,
  onRemove,
}: {
  comment: InlineCommentDraft;
  isEditing: boolean;
  editingText: string;
  onEditingTextChange: (value: string) => void;
  onStartEditing: (comment: InlineCommentDraft) => void;
  onCancelEditing: () => void;
  onSaveEditing: (commentId: string, text: string) => void;
  onRemove: (commentId: string) => void;
}): ReactElement => {
  const isSubmitting = comment.status === "submitting";
  return (
    <div data-testid="agent-studio-git-pending-comment">
      <PendingCommentCard
        kind="diff"
        target="Your comment"
        sending={isSubmitting}
        comment={comment.text}
        requiresText
        editing={
          isEditing
            ? {
                text: editingText,
                onChange: onEditingTextChange,
                onCancel: onCancelEditing,
                onSave: (text) => onSaveEditing(comment.id, text),
              }
            : null
        }
        onEdit={() => onStartEditing(comment)}
        onRemove={() => onRemove(comment.id)}
        surface="card"
      />
    </div>
  );
};
