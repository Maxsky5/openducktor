import { useClientConnection } from "@openducktor/frontend-core/connection/client-connection-react";
import type { InlineCommentDraft } from "@openducktor/frontend-core/drafts/inline-comment-draft-store";
import { reviewCommentTarget } from "@openducktor/frontend-core/drafts/review-comment-message";
import { useInlineCommentDraftStore } from "@openducktor/frontend-core/drafts/use-inline-comment-draft-store";
import { type ReactElement, useState } from "react";
import { ScrollView } from "react-native";
import { StyleSheet } from "react-native-unistyles";
import type { WorkOwnerParams } from "@/navigation/routes";
import { blurFocusedField } from "@/ui/keyboard-dismiss";
import { PendingDiffCommentSheet } from "./diff-comment-sheet";
import { FeedbackChip } from "./feedback-chip";

const NO_DRAFTS: InlineCommentDraft[] = [];

/**
 * The diff comments that the next message carries, as one row of chips at the top of the composer
 * card, as on the desktop. The row scrolls sideways. A chip opens the details of its comment, where
 * the user edits or removes it.
 */
export function PendingFeedbackChips({
  commentOwnerKey,
  workOwner,
}: {
  /** The owner key of the diff comments. */
  commentOwnerKey: string | null;
  /** The task or chat whose Changes hold the diff comments, or null without one. */
  workOwner: WorkOwnerParams | null;
}): ReactElement | null {
  const { drafts: store } = useClientConnection();
  const drafts = useInlineCommentDraftStore((state) =>
    commentOwnerKey === null ? NO_DRAFTS : (state.draftsByOwner[commentOwnerKey] ?? NO_DRAFTS),
  );
  const [openId, setOpenId] = useState<string | null>(null);
  if (drafts.length === 0) return null;
  const openDraft = (id: string): void => {
    blurFocusedField();
    setOpenId(id);
  };
  return (
    <>
      <ScrollView
        horizontal
        showsHorizontalScrollIndicator={false}
        keyboardShouldPersistTaps="handled"
        accessibilityLabel="Feedback for the next message"
        style={styles.row}
        contentContainerStyle={styles.chips}
      >
        {/* A message carries a few comments, so the row maps them. */}
        {/* react-doctor-disable-next-line react-doctor/rn-no-scrollview-mapped-list */}
        {drafts.map((draft) => (
          <FeedbackChip
            key={draft.id}
            kind="diff"
            target={reviewCommentTarget(draft.filePath, draft.startLine, draft.endLine)}
            text={draft.text}
            onPress={() => openDraft(draft.id)}
            onRemove={
              commentOwnerKey === null || draft.status === "submitting"
                ? null
                : () => store.inlineComments.getState().removeDraft(commentOwnerKey, draft.id)
            }
          />
        ))}
      </ScrollView>
      {commentOwnerKey === null ? null : (
        <PendingDiffCommentSheet
          ownerKey={commentOwnerKey}
          draft={drafts.find((draft) => draft.id === openId) ?? null}
          workOwner={workOwner}
          onClose={() => setOpenId(null)}
        />
      )}
    </>
  );
}

const styles = StyleSheet.create(() => ({
  row: { flexGrow: 0 },
  chips: { gap: 6, paddingHorizontal: 10, paddingTop: 10 },
}));
