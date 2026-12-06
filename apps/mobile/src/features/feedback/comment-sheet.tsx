import { type ReactElement, type ReactNode, useState } from "react";
import { StyleSheet } from "react-native-unistyles";
import { sansWeight } from "@/theme/tokens";
import { Button } from "@/ui/button";
import { TextField } from "@/ui/fields";
import { InPlaceSheet } from "@/ui/in-place-sheet";
import { Text } from "@/ui/text";

/**
 * One comment in a sheet, as every feedback kind shows it on the phone: a comment on a passage or
 * a diff comment. It opens read-only, with Edit and Remove. Edit shows the text field with Cancel
 * on the left and Save on the right, as the comment cards of the desktop.
 */
export function CommentSheet({
  visible,
  title,
  details = null,
  comment,
  editable,
  requiresText = false,
  onSave,
  onRemove,
  onClose,
}: {
  visible: boolean;
  title: string;
  /** What the comment points at, such as the quote or the lines, or null at its source. */
  details?: ReactNode;
  comment: string;
  /** False while the comment sends with a message, and for a sent comment. */
  editable: boolean;
  /** True when the comment cannot be empty, as a diff comment. */
  requiresText?: boolean;
  onSave: (comment: string) => void;
  onRemove: () => void;
  onClose: () => void;
}): ReactElement {
  const [text, setText] = useState<string | null>(null);
  const canSave = text !== null && (!requiresText || text.trim().length > 0);
  const close = (): void => {
    setText(null);
    onClose();
  };
  let footer: ReactNode = null;
  if (text !== null) {
    footer = (
      <>
        <Button label="Cancel" variant="gray" fill onPress={() => setText(null)} />
        <Button
          label="Save"
          icon="check"
          fill
          disabled={!canSave}
          onPress={() => {
            onSave(text.trim());
            setText(null);
          }}
        />
      </>
    );
  } else if (editable) {
    footer = (
      <>
        <Button label="Edit" icon="pencil" variant="gray" fill onPress={() => setText(comment)} />
        <Button
          label="Remove"
          icon="trash-2"
          variant="destructive"
          fill
          onPress={() => {
            onRemove();
            close();
          }}
        />
      </>
    );
  }
  return (
    <InPlaceSheet visible={visible} title={title} onClose={close} footer={footer ?? undefined}>
      {details}
      {text !== null ? (
        <TextField
          label="Comment"
          multiline
          autoFocus
          value={text}
          placeholder="Add a comment for the agent"
          onChangeText={setText}
          style={styles.field}
        />
      ) : comment.trim().length > 0 ? (
        <Text style={styles.comment}>{comment}</Text>
      ) : (
        <Text variant="footnote" tone="secondary">
          No comment
        </Text>
      )}
    </InPlaceSheet>
  );
}

const styles = StyleSheet.create((theme) => ({
  field: { minHeight: 96, textAlignVertical: "top" },
  comment: {
    ...sansWeight("regular"),
    fontSize: 15,
    lineHeight: 22,
    color: theme.desktop.foreground,
  },
}));
