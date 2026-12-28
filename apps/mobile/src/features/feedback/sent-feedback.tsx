import type { SentReviewComment } from "@openducktor/contracts";
import type { SentChatCitation } from "@openducktor/frontend-core/citations/chat-citation-block";
import {
  citationChipText,
  citationSourceLabel,
} from "@openducktor/frontend-core/citations/chat-citations";
import { reviewCommentTarget } from "@openducktor/frontend-core/drafts/review-comment-target";
import { createContext, type ReactElement, type ReactNode, use, useState } from "react";
import { type StyleProp, View, type ViewStyle } from "react-native";
import { StyleSheet } from "react-native-unistyles";
import { sansWeight } from "@/theme/tokens";
import { InPlaceSheet } from "@/ui/in-place-sheet";
import { Text } from "@/ui/text";
import { CitationQuote } from "./citation-quote";
import { SentDiffCommentSheet } from "./diff-comment-sheet";
import { FeedbackChip } from "./feedback-chip";

/** A sent feedback item that a sheet shows: a comment on a passage or a diff comment. */
type SentFeedbackItem =
  | { kind: "passage"; citation: SentChatCitation }
  | { kind: "diff"; comment: SentReviewComment };

type SentFeedbackChipsProps = {
  citations: readonly SentChatCitation[];
  reviewComments?: readonly SentReviewComment[];
  style?: StyleProp<ViewStyle>;
};

/**
 * The feedback of a sent or queued message as read-only chips, as on the desktop: comments on
 * passages and diff comments. A tap opens the quote or the lines with the comment, so the message
 * stays readable when the source is gone. The phone shows the comments on passages that the
 * desktop or the web app sent, but it cannot make them.
 */
function SentFeedbackChips({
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
export function SentFeedback(props: SentFeedbackChipsProps): ReactElement {
  const [open, setOpen] = useState<SentFeedbackItem | null>(null);
  return (
    <>
      <SentFeedbackChips {...props} onOpen={setOpen} />
      <SentFeedbackSheets item={open} onClose={() => setOpen(null)} />
    </>
  );
}

const SentFeedbackContext = createContext<((item: SentFeedbackItem) => void) | null>(null);

/**
 * The one sheet of the sent feedback of a transcript list. The list reuses its rows, so the rows
 * hold no sheets: a row opens this sheet through `TranscriptSentFeedback`.
 */
export function SentFeedbackScope({ children }: { children: ReactNode }): ReactElement {
  const [open, setOpen] = useState<SentFeedbackItem | null>(null);
  return (
    <SentFeedbackContext value={setOpen}>
      {children}
      <SentFeedbackSheets item={open} onClose={() => setOpen(null)} />
    </SentFeedbackContext>
  );
}

/** The feedback chips of a message in a transcript row. A chip opens the sheet of the list. */
export function TranscriptSentFeedback(props: SentFeedbackChipsProps): ReactElement {
  const show = use(SentFeedbackContext);
  if (show === null) throw new Error("Message feedback renders only inside a transcript list.");
  return <SentFeedbackChips {...props} onOpen={show} />;
}

/** The sheets of a sent comment on a passage and of a sent diff comment. */
function SentFeedbackSheets({
  item,
  onClose,
}: {
  item: SentFeedbackItem | null;
  onClose: () => void;
}): ReactElement {
  return (
    <>
      <SentPassageSheet
        citation={item?.kind === "passage" ? item.citation : null}
        onClose={onClose}
      />
      <SentDiffCommentSheet
        comment={item?.kind === "diff" ? item.comment : null}
        onClose={onClose}
      />
    </>
  );
}

/** A sent comment on a passage: its quote and its comment, read-only. */
function SentPassageSheet({
  citation,
  onClose,
}: {
  citation: SentChatCitation | null;
  onClose: () => void;
}): ReactElement {
  const comment = citation?.comment.trim() ?? "";
  return (
    <InPlaceSheet visible={citation !== null} title="Comment" onClose={onClose}>
      {citation ? (
        <>
          <CitationQuote markdown={citation.markdown} />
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
