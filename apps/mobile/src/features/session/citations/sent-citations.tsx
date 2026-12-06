import type { SentChatCitation } from "@openducktor/frontend-core/citations/chat-citation-block";
import {
  citationChipText,
  citationSourceLabel,
} from "@openducktor/frontend-core/citations/chat-citations";
import {
  reviewCommentTarget,
  type SentReviewComment,
} from "@openducktor/frontend-core/drafts/review-comment-message";
import { type ReactElement, useState } from "react";
import { type StyleProp, View, type ViewStyle } from "react-native";
import { StyleSheet } from "react-native-unistyles";
import { SentDiffCommentSheet } from "@/features/feedback/diff-comment-sheet";
import { FeedbackChip } from "@/features/feedback/feedback-chip";
import { useAppTheme } from "@/theme/app-theme-context";
import { sansWeight } from "@/theme/tokens";
import { Button } from "@/ui/button";
import { InPlaceSheet } from "@/ui/in-place-sheet";
import { Text } from "@/ui/text";
import { CitationQuote } from "./citation-quote";
import type { SentFeedbackItem, TranscriptCitations } from "./transcript-citations-context";

type SentFeedbackChipsProps = {
  citations: readonly SentChatCitation[];
  reviewComments?: readonly SentReviewComment[];
  style?: StyleProp<ViewStyle>;
};

/**
 * The feedback of a sent or queued message as read-only chips, as on the desktop: comments on
 * passages and diff comments. A tap opens the quote or the lines with the comment, so the message
 * stays readable when the source is gone. Show source opens the passage in its source.
 *
 * In a transcript row, `onOpen` gives the item to the one sheet of the transcript, through
 * `TranscriptCitations.showSentFeedback`. The composer is outside the transcript list, so it uses
 * `SentFeedback`, which has its own sheet.
 */
export function SentFeedbackChips({
  citations,
  reviewComments = [],
  onOpen,
  style,
}: SentFeedbackChipsProps & { onOpen: (item: SentFeedbackItem) => void }): ReactElement {
  return (
    <View style={[styles.chips, style]} accessibilityLabel="Feedback">
      {citations.map((citation, index) => (
        <FeedbackChip
          // A message never changes its feedback, so the place of an item keys it.
          // react-doctor-disable-next-line react-doctor/no-array-index-as-key
          key={`passage-${index}`}
          kind="passage"
          target={citationSourceLabel(citation.source)}
          text={citationChipText(citation)}
          onPress={() => onOpen({ kind: "passage", citation })}
        />
      ))}
      {reviewComments.map((comment, index) => (
        <FeedbackChip
          // react-doctor-disable-next-line react-doctor/no-array-index-as-key
          key={`diff-${index}`}
          kind="diff"
          target={reviewCommentTarget(comment.filePath, comment.startLine, comment.endLine)}
          text={comment.comment}
          onPress={() => onOpen({ kind: "diff", comment })}
        />
      ))}
    </View>
  );
}

/** The feedback chips of a message in the composer, such as a queued message, with their sheet. */
export function SentFeedback({
  actions,
  ...props
}: SentFeedbackChipsProps & {
  /** The citation actions of the transcript for Show source, or null where none shows. */
  actions: TranscriptCitations | null;
}): ReactElement {
  const [open, setOpen] = useState<SentFeedbackItem | null>(null);
  return (
    <>
      <SentFeedbackChips {...props} onOpen={setOpen} />
      <SentFeedbackSheets item={open} actions={actions} onClose={() => setOpen(null)} />
    </>
  );
}

/**
 * The sheets of a sent comment on a passage and of a sent diff comment. Each sheet shows while it
 * has the open item. The transcript shows a sent `comment` item in `SentCommentSheet`.
 */
export function SentFeedbackSheets({
  item,
  actions,
  onClose,
}: {
  item: SentFeedbackItem | null;
  actions: TranscriptCitations | null;
  onClose: () => void;
}): ReactElement {
  return (
    <>
      <SentPassageSheet
        citation={item?.kind === "passage" ? item.citation : null}
        actions={actions}
        onClose={onClose}
      />
      <SentDiffCommentSheet
        comment={item?.kind === "diff" ? item.comment : null}
        onClose={onClose}
      />
    </>
  );
}

/** The sent comment of the passage that the user opened from a message, or null while closed. */
export function SentCommentSheet({
  comment,
  onClose,
}: {
  comment: string | null;
  onClose: () => void;
}): ReactElement {
  return (
    <InPlaceSheet visible={comment !== null} title="Comment" onClose={onClose}>
      {comment === null ? null : <Text style={styles.comment}>{comment}</Text>}
    </InPlaceSheet>
  );
}

/** A sent comment on a passage: its quote and its comment, with Show source. */
function SentPassageSheet({
  citation,
  actions,
  onClose,
}: {
  citation: SentChatCitation | null;
  actions: TranscriptCitations | null;
  onClose: () => void;
}): ReactElement {
  const theme = useAppTheme();
  const comment = citation?.comment.trim() ?? "";
  return (
    <InPlaceSheet
      visible={citation !== null}
      title="Comment"
      onClose={onClose}
      footer={
        citation && actions ? (
          <Button
            label="Show source"
            icon="locate-fixed"
            fill
            onPress={() => {
              onClose();
              actions.openCitation(citation);
            }}
          />
        ) : undefined
      }
    >
      {citation ? (
        <>
          <CitationQuote
            markdown={citation.markdown}
            background={theme.desktop.background}
            foldedLines={null}
          />
          {comment.length > 0 ? (
            <Text style={styles.comment}>{comment}</Text>
          ) : (
            <Text variant="footnote" tone="secondary">
              No comment
            </Text>
          )}
        </>
      ) : null}
    </InPlaceSheet>
  );
}

const styles = StyleSheet.create((theme) => ({
  chips: { flexDirection: "row", flexWrap: "wrap", gap: 6 },
  comment: {
    ...sansWeight("regular"),
    fontSize: 15,
    lineHeight: 22,
    color: theme.desktop.foreground,
  },
}));
