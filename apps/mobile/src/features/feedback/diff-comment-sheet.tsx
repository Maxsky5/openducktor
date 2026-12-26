import type { SentReviewComment } from "@openducktor/contracts";
import { useClientConnection } from "@openducktor/frontend-core/connection/client-connection-react";
import type { InlineCommentDraft } from "@openducktor/frontend-core/drafts/inline-comment-draft-store";
import { reviewCommentTarget } from "@openducktor/frontend-core/drafts/review-comment-target";
import { useRouter } from "expo-router";
import type { ReactElement } from "react";
import { ScrollView, View } from "react-native";
import { StyleSheet } from "react-native-unistyles";
import { routes, type WorkOwnerParams } from "@/navigation/routes";
import { withAlpha } from "@/theme/color-alpha";
import { sansWeight } from "@/theme/tokens";
import { Button } from "@/ui/button";
import { InPlaceSheet } from "@/ui/in-place-sheet";
import { CommentSheet } from "./comment-sheet";
import { Text } from "@/ui/text";

type DiffLines = SentReviewComment["codeLines"];

const DIFF_NAMES = { uncommitted: "Uncommitted changes", target: "Branch changes" } as const;

/** The commented lines of a diff with their numbers, and where they are. */
function DiffDetails({
  filePath,
  diffScope,
  change,
  lines,
}: {
  filePath: string;
  diffScope: SentReviewComment["diffScope"];
  change: SentReviewComment["change"];
  lines: DiffLines;
}): ReactElement {
  return (
    <View style={styles.details}>
      <Text variant="footnote" tone="secondary" numberOfLines={2}>
        {`${filePath} · ${DIFF_NAMES[diffScope]} · ${change}`}
      </Text>
      <ScrollView horizontal style={styles.code} contentContainerStyle={styles.codeContent}>
        <View>
          {lines.map((line) => (
            <View key={line.lineNumber} style={styles.line}>
              <Text style={[styles.mono, styles.number]}>{line.lineNumber}</Text>
              <Text style={styles.mono}>{line.text}</Text>
            </View>
          ))}
        </View>
      </ScrollView>
    </View>
  );
}

const pendingDiffLines = (draft: InlineCommentDraft): DiffLines => {
  const selected = draft.codeContext.filter((line) => line.isSelected);
  return (selected.length > 0 ? selected : draft.codeContext).map(({ lineNumber, text }) => ({
    lineNumber,
    text,
  }));
};

/**
 * A pending diff comment of the composer: the lines and the comment, read-only first, with
 * Remove and Edit, and Show in Changes. A diff comment cannot be empty.
 */
export function PendingDiffCommentSheet({
  ownerKey,
  draft,
  workOwner,
  onClose,
}: {
  ownerKey: string;
  /** The comment to show, or null while the sheet is closed. */
  draft: InlineCommentDraft | null;
  /** The task or chat whose Changes hold the comment, or null without one. */
  workOwner: WorkOwnerParams | null;
  onClose: () => void;
}): ReactElement {
  const router = useRouter();
  const store = useClientConnection().drafts.inlineComments;
  return (
    <CommentSheet
      visible={draft !== null}
      title={draft ? reviewCommentTarget(draft.filePath, draft.startLine, draft.endLine) : ""}
      details={
        draft ? (
          <>
            <DiffDetails
              filePath={draft.filePath}
              diffScope={draft.diffScope}
              change={draft.side === "old" ? "removed" : "added"}
              lines={pendingDiffLines(draft)}
            />
            {workOwner ? (
              <Button
                label="Show in Changes"
                icon="locate-fixed"
                variant="plain"
                size="sm"
                onPress={() => {
                  onClose();
                  router.push(
                    routes.changes(workOwner, { scope: draft.diffScope, path: draft.filePath }),
                  );
                }}
              />
            ) : null}
          </>
        ) : null
      }
      comment={draft?.text ?? ""}
      editable={draft?.status === "pending"}
      onSave={(text) => {
        if (draft) store.getState().updateDraft(ownerKey, draft.id, text);
      }}
      onRemove={() => {
        if (draft) store.getState().removeDraft(ownerKey, draft.id);
      }}
      onClose={onClose}
    />
  );
}

/** A sent diff comment: the lines and the comment, read-only. */
export function SentDiffCommentSheet({
  comment,
  onClose,
}: {
  comment: SentReviewComment | null;
  onClose: () => void;
}): ReactElement {
  return (
    <InPlaceSheet
      visible={comment !== null}
      title={
        comment ? reviewCommentTarget(comment.filePath, comment.startLine, comment.endLine) : ""
      }
      onClose={onClose}
    >
      {comment ? (
        <>
          <DiffDetails
            filePath={comment.filePath}
            diffScope={comment.diffScope}
            change={comment.change}
            lines={comment.codeLines}
          />
          <Text style={styles.sentComment}>{comment.comment}</Text>
        </>
      ) : null}
    </InPlaceSheet>
  );
}

const styles = StyleSheet.create((theme) => ({
  details: { gap: theme.space.sm },
  code: {
    flexGrow: 0,
    borderRadius: theme.radius.md,
    borderCurve: "continuous",
    backgroundColor: withAlpha(theme.desktop.foreground, 0.04),
  },
  codeContent: { paddingHorizontal: 10, paddingVertical: theme.space.sm },
  line: { flexDirection: "row", gap: 12 },
  mono: {
    fontFamily: theme.fonts.mono.regular,
    fontSize: 12,
    lineHeight: 20,
    color: theme.desktop.foreground,
  },
  number: { minWidth: 24, textAlign: "right", color: theme.desktop.mutedForeground },
  sentComment: {
    ...sansWeight("regular"),
    fontSize: 15,
    lineHeight: 22,
    color: theme.desktop.foreground,
  },
}));
