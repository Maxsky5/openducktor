import {
  type ChatCitation,
  readOwnerCitations,
} from "@openducktor/frontend-core/citations/chat-citation-store";
import { citationChipText } from "@openducktor/frontend-core/citations/chat-citations";
import { useChatCitationStore } from "@openducktor/frontend-core/citations/use-chat-citations";
import type { AgentChatMessage } from "@openducktor/frontend-core/types/agent-orchestrator";
import { type ReactElement, use, useMemo } from "react";
import { View } from "react-native";
import { StyleSheet } from "react-native-unistyles";
import { FeedbackChip } from "@/features/feedback/feedback-chip";
import { blurFocusedField } from "@/ui/keyboard-dismiss";
import { useCitationOwnerKey } from "./session-citation-slots";
import {
  pendingReplyCitation,
  pendingReplyPartsComment,
  replyPassageRange,
} from "./transcript-citations";
import { TranscriptCitationsContext, useTranscriptCitations } from "./transcript-citations-context";

/**
 * The pending comment on a passage of a reply row, and the range of the passage, or null. The row
 * renders again only when its own comment changes.
 */
export const usePendingReplyComment = (message: AgentChatMessage) => {
  const ownerKey = useCitationOwnerKey();
  const sourceOf = use(TranscriptCitationsContext)?.sourceOf ?? null;
  // The selector gives the stored citation, so a change of another citation keeps its result.
  const citation = useChatCitationStore((state) =>
    pendingReplyCitation(
      message,
      sourceOf?.(message.id) ?? null,
      readOwnerCitations(state, ownerKey),
    ),
  );
  const range = useMemo(
    () => (citation === null ? null : replyPassageRange(message, citation.selector)),
    [citation, message],
  );
  return citation === null || range === null ? null : { citation, range };
};

/**
 * The pending comment on a passage of a long reply row, and the range of the passage in each part,
 * or null. The parts of the row render again only when their comment changes.
 */
export const usePendingReplyPartsComment = (messageId: string) => {
  const ownerKey = useCitationOwnerKey();
  const transcript = use(TranscriptCitationsContext);
  // The selector gives the same object for the same citation and parts.
  return useChatCitationStore((state) =>
    transcript === null
      ? null
      : pendingReplyPartsComment(
          transcript.sourceOf(messageId),
          readOwnerCitations(state, ownerKey),
          () => transcript.partTextsOf(messageId),
        ),
  );
};

/**
 * The pending comment on a passage of a reply, under the reply, as a chip that opens it. The
 * passage keeps its mark, so the user sees which part the comment is about.
 */
export function PendingReplyCommentChip({
  comment,
}: {
  comment: { readonly citation: ChatCitation };
}): ReactElement {
  const { showPendingComment } = useTranscriptCitations();
  return (
    <View style={styles.chip}>
      <FeedbackChip
        kind="passage"
        target="Your comment"
        text={citationChipText(comment.citation)}
        onPress={() => {
          blurFocusedField();
          showPendingComment(comment.citation);
        }}
      />
    </View>
  );
}

/**
 * The sent comment of the passage that the user opened from a message, under its reply, as a chip
 * that shows the comment.
 */
export function OpenedReplyCommentChip({ comment }: { comment: string }): ReactElement {
  const { showSentFeedback } = useTranscriptCitations();
  return (
    <View style={styles.chip}>
      <FeedbackChip
        kind="passage"
        target="Your comment"
        text={comment}
        onPress={() => {
          blurFocusedField();
          showSentFeedback({ kind: "comment", comment });
        }}
      />
    </View>
  );
}

const styles = StyleSheet.create((theme) => ({
  chip: { flexDirection: "row", marginTop: theme.space.sm },
}));
