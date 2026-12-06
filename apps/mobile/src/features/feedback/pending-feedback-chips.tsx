import { readOwnerCitations } from "@openducktor/frontend-core/citations/chat-citation-store";
import {
  citationChipText,
  citationSourceLabel,
} from "@openducktor/frontend-core/citations/chat-citations";
import { useChatCitationStore } from "@openducktor/frontend-core/citations/use-chat-citations";
import { useClientConnection } from "@openducktor/frontend-core/connection/client-connection-react";
import type { InlineCommentDraft } from "@openducktor/frontend-core/drafts/inline-comment-draft-store";
import { reviewCommentTarget } from "@openducktor/frontend-core/drafts/review-comment-message";
import { useInlineCommentDraftStore } from "@openducktor/frontend-core/drafts/use-inline-comment-draft-store";
import { type ReactElement, useState } from "react";
import { ScrollView } from "react-native";
import { StyleSheet } from "react-native-unistyles";
import { CitationSheet } from "@/features/composer/citation-sheet";
import type { WorkOwnerParams } from "@/navigation/routes";
import { blurFocusedField } from "@/ui/keyboard-dismiss";
import { PendingDiffCommentSheet } from "./diff-comment-sheet";
import { FeedbackChip } from "./feedback-chip";

const NO_DRAFTS: InlineCommentDraft[] = [];

type OpenItem = { kind: "passage"; id: string } | { kind: "diff"; id: string };

/**
 * The feedback that the next message carries, as one row of chips at the top of the composer card,
 * as on the desktop: comments on passages of the chat and of artifacts, and diff comments. The row
 * scrolls sideways. A chip opens the details of its item, where the user edits or removes it.
 */
export function PendingFeedbackChips({
  citationOwnerKey,
  commentOwnerKey,
  workOwner,
}: {
  citationOwnerKey: string | null;
  /** The owner key of the diff comments. */
  commentOwnerKey: string | null;
  /** The task or chat whose Changes hold the diff comments, or null without one. */
  workOwner: WorkOwnerParams | null;
}): ReactElement | null {
  const { drafts: store } = useClientConnection();
  const citations = useChatCitationStore((state) => readOwnerCitations(state, citationOwnerKey));
  const drafts = useInlineCommentDraftStore((state) =>
    commentOwnerKey === null ? NO_DRAFTS : (state.draftsByOwner[commentOwnerKey] ?? NO_DRAFTS),
  );
  const [open, setOpen] = useState<OpenItem | null>(null);
  if (citations.length === 0 && drafts.length === 0) return null;
  const openItem = (item: OpenItem): void => {
    blurFocusedField();
    setOpen(item);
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
        {/* A message carries a few feedback items, so the row maps them. */}
        {/* react-doctor-disable-next-line react-doctor/rn-no-scrollview-mapped-list */}
        {citations.map((citation) => (
          <FeedbackChip
            key={citation.id}
            kind="passage"
            target={citationSourceLabel(citation.source)}
            text={citationChipText(citation)}
            onPress={() => openItem({ kind: "passage", id: citation.id })}
            onRemove={
              citationOwnerKey === null || citation.status === "submitting"
                ? null
                : () => store.citations.getState().removeCitation(citationOwnerKey, citation.id)
            }
          />
        ))}
        {/* react-doctor-disable-next-line react-doctor/rn-no-scrollview-mapped-list */}
        {drafts.map((draft) => (
          <FeedbackChip
            key={draft.id}
            kind="diff"
            target={reviewCommentTarget(draft.filePath, draft.startLine, draft.endLine)}
            text={draft.text}
            onPress={() => openItem({ kind: "diff", id: draft.id })}
            onRemove={
              commentOwnerKey === null || draft.status === "submitting"
                ? null
                : () => store.inlineComments.getState().removeDraft(commentOwnerKey, draft.id)
            }
          />
        ))}
      </ScrollView>
      {citationOwnerKey === null ? null : (
        <CitationSheet
          ownerKey={citationOwnerKey}
          citation={
            open?.kind === "passage"
              ? (citations.find((citation) => citation.id === open.id) ?? null)
              : null
          }
          onClose={() => setOpen(null)}
        />
      )}
      {commentOwnerKey === null ? null : (
        <PendingDiffCommentSheet
          ownerKey={commentOwnerKey}
          draft={
            open?.kind === "diff" ? (drafts.find((draft) => draft.id === open.id) ?? null) : null
          }
          workOwner={workOwner}
          onClose={() => setOpen(null)}
        />
      )}
    </>
  );
}

const styles = StyleSheet.create(() => ({
  row: { flexGrow: 0 },
  chips: { gap: 6, paddingHorizontal: 10, paddingTop: 10 },
}));
