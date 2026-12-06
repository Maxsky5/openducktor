import { pullRequestChipLabel } from "@openducktor/frontend-core/tasks/pull-requests/pull-request-presentation";
import type { SentChatCitation } from "@openducktor/frontend-core/citations/chat-citation-block";
import {
  buildUserMessageContent,
  type UserMessageContentNode,
  userMessageReferenceLabel,
} from "@openducktor/frontend-core/sessions/messages/agent-chat-user-message-content";
import {
  formatTerminalExcerptName,
  formatTerminalExcerptRowRange,
  formatTerminalExcerptSource,
  type TerminalExcerpt,
} from "@openducktor/frontend-core/terminals/terminal-excerpt";
import type { AgentChatMessage } from "@openducktor/frontend-core/types/agent-orchestrator";
import { memo, type ReactElement, useCallback, useMemo, useState } from "react";
import { Text as NativeText, View } from "react-native";
import { StyleSheet } from "react-native-unistyles";
import { TerminalExcerptLogSheet } from "@/features/composer/composer-terminal-excerpt-sheet";
import { SentFeedbackChips } from "@/features/session/citations/sent-citations";
import type { SentReviewComment } from "@openducktor/frontend-core/drafts/review-comment-message";
import { useTranscriptCitations } from "@/features/session/citations/transcript-citations-context";
import { ReferenceChip } from "@/features/session/reference-chip";
import type { PullRequestReference } from "@openducktor/contracts";
import { useLinkOpener } from "@/rich-content/links/use-link-opener";
import { sansWeight } from "@/theme/tokens";
import { blurFocusedField } from "@/ui/keyboard-dismiss";
import { Text } from "@/ui/text";
import { Touchable } from "@/ui/touchable";
import { AttachmentPreview } from "./attachment-preview";

type ReferenceNode = Extract<UserMessageContentNode, { kind: "reference" }>;
type TerminalExcerptNode = Extract<UserMessageContentNode, { kind: "terminal_excerpt" }>;

/** The desktop `renderUserMessageReferenceChip`: a file, skill, or subagent chip in the text. */
function InlineReference({
  node,
  alignWithText,
}: {
  node: ReferenceNode;
  alignWithText: boolean;
}): ReactElement {
  const { part } = node;
  const chip =
    part.kind === "skill_mention" ? (
      <ReferenceChip kind="skill" label={part.skill.name} />
    ) : part.kind === "subagent_reference" ? (
      <ReferenceChip kind="subagent" label={part.subagent.name} />
    ) : (
      <ReferenceChip kind="file" label={part.file.name} fileKind={part.file.kind} />
    );
  return (
    <View
      style={[styles.reference, alignWithText ? styles.referenceWithText : null]}
      accessible
      accessibilityLabel={`Reference ${userMessageReferenceLabel(part)}`}
    >
      {chip}
    </View>
  );
}

function InlineTerminalExcerpt({
  node,
  alignWithText,
  onInspect,
}: {
  node: TerminalExcerptNode;
  alignWithText: boolean;
  onInspect: (excerpt: TerminalExcerpt) => void;
}): ReactElement {
  const { excerpt } = node;
  const label = `${formatTerminalExcerptName(excerpt.terminalName)} ${formatTerminalExcerptRowRange(excerpt.firstRow, excerpt.lastRow)}`;
  return (
    <View style={[styles.reference, alignWithText ? styles.referenceWithText : null]}>
      <Touchable
        feedback="opacity"
        accessibilityRole="button"
        accessibilityLabel={`Preview terminal output from ${formatTerminalExcerptSource(excerpt)}`}
        onPress={() => onInspect(excerpt)}
      >
        <ReferenceChip kind="terminal_excerpt" label={label} />
      </Touchable>
    </View>
  );
}

const readMobileUserMessageDisplay = (message: AgentChatMessage) => {
  const content = buildUserMessageContent(message);
  const hasText =
    content.nodes?.some((node) => node.kind === "text" && node.text.trim().length > 0) ?? false;
  return {
    ...content,
    hasText,
    hasFeedback: content.citations.length + content.reviewComments.length > 0,
    hasBubble:
      content.nodes !== null ||
      content.attachments.length > 0 ||
      content.citations.length + content.reviewComments.length > 0,
  };
};

function UserMessageNodes({
  nodes,
  hasText,
  onInspectExcerpt,
}: {
  nodes: NonNullable<ReturnType<typeof buildUserMessageContent>["nodes"]>;
  hasText: boolean;
  onInspectExcerpt: (excerpt: TerminalExcerpt) => void;
}): ReactElement {
  return (
    <Text selectable style={styles.text}>
      {nodes.map((node) => {
        if (node.kind === "text") return <NativeText key={node.key}>{node.text}</NativeText>;
        if (node.kind === "goal_command") {
          return (
            <View key={node.key} style={[styles.goal, hasText ? styles.referenceWithText : null]}>
              <ReferenceChip kind="goal" label="Goal" />
            </View>
          );
        }
        if (node.kind === "pull_request") {
          return (
            <InlinePullRequest
              key={node.key}
              pullRequest={node.pullRequest}
              alignWithText={hasText}
            />
          );
        }
        if (node.kind === "terminal_excerpt") {
          return (
            <InlineTerminalExcerpt
              key={node.key}
              node={node}
              alignWithText={hasText}
              onInspect={onInspectExcerpt}
            />
          );
        }
        return <InlineReference key={node.key} node={node} alignWithText={hasText} />;
      })}
    </Text>
  );
}

type MobileUserMessageDisplay = ReturnType<typeof readMobileUserMessageDisplay>;

function UserMessageAttachments({
  attachments,
  rowKey,
  afterContent,
}: {
  attachments: MobileUserMessageDisplay["attachments"];
  rowKey: string;
  afterContent: boolean;
}): ReactElement | null {
  if (attachments.length === 0) return null;
  return (
    <View style={[styles.attachments, afterContent ? styles.attachmentsAfterText : null]}>
      {attachments.map((part) => (
        <AttachmentPreview key={part.attachment.id} part={part} rowKey={rowKey} />
      ))}
    </View>
  );
}

function UserMessageBubble({
  display,
  rowKey,
  onInspectExcerpt,
}: {
  display: MobileUserMessageDisplay;
  rowKey: string;
  onInspectExcerpt: (excerpt: TerminalExcerpt) => void;
}): ReactElement {
  const { nodes, attachments, citations, reviewComments, isUnread, hasText, hasFeedback } = display;

  return (
    <View style={[styles.bubble, isUnread ? styles.unreadBubble : styles.readBubble]}>
      {/* The feedback comes first, so the message reads as a reply to it. */}
      {hasFeedback ? (
        <BubbleFeedback
          citations={citations}
          reviewComments={reviewComments}
          beforeContent={nodes !== null || attachments.length > 0}
        />
      ) : null}
      {nodes ? (
        <UserMessageNodes nodes={nodes} hasText={hasText} onInspectExcerpt={onInspectExcerpt} />
      ) : null}
      <UserMessageAttachments
        attachments={attachments}
        rowKey={rowKey}
        afterContent={nodes !== null}
      />
    </View>
  );
}

/** A pull request of the message. A tap opens its page in the system browser. */
function InlinePullRequest({
  pullRequest,
  alignWithText,
}: {
  pullRequest: PullRequestReference;
  alignWithText: boolean;
}): ReactElement {
  const openLink = useLinkOpener(undefined);
  // A plain view sits in the text: on Android, a touch area in its place cuts the chip label.
  return (
    <View style={[styles.reference, alignWithText ? styles.referenceWithText : null]}>
      <Touchable
        feedback="opacity"
        onPress={() => openLink(pullRequest.url)}
        accessibilityRole="link"
        accessibilityLabel={`Pull request ${pullRequest.number}: ${pullRequest.title}`}
        accessibilityHint="Opens the pull request in the browser."
      >
        <ReferenceChip kind="pull_request" label={pullRequestChipLabel(pullRequest)} />
      </Touchable>
    </View>
  );
}

/**
 * The desktop user message: a bubble at the trailing edge on the chat surface with a soft
 * shadow and a small corner at the tail. References and terminal excerpts show as inline chips in
 * the text and attachments as chips under it. Cited passages show first, and a press on one shows
 * its passage. A message that the agent has not read yet has a dashed violet outline and the
 * Unread pill. The time shows under the bubble.
 */
export const UserMessageRow = memo(function UserMessageRow({
  message,
  rowKey,
  timeLabel,
}: {
  message: AgentChatMessage;
  rowKey: string;
  /** The desktop message time, or "" when the history has no exact time. */
  timeLabel: string;
}): ReactElement {
  const display = useMemo(() => readMobileUserMessageDisplay(message), [message]);
  const [inspectedExcerpt, setInspectedExcerpt] = useState<TerminalExcerpt | null>(null);
  const openExcerpt = useCallback((excerpt: TerminalExcerpt) => {
    blurFocusedField();
    setInspectedExcerpt(excerpt);
  }, []);
  const closeExcerpt = useCallback(() => setInspectedExcerpt(null), []);

  return (
    <View style={styles.row}>
      {display.hasBubble ? (
        <UserMessageBubble display={display} rowKey={rowKey} onInspectExcerpt={openExcerpt} />
      ) : null}
      <MessageMeta
        isUnread={display.isUnread}
        originLabel={display.originLabel}
        timeLabel={timeLabel}
      />
      <TerminalExcerptLogSheet excerpt={inspectedExcerpt} onClose={closeExcerpt} />
    </View>
  );
});

/** The feedback chips in the bubble. A chip opens its comment, and Show source its passage. */
function BubbleFeedback({
  citations,
  reviewComments,
  beforeContent,
}: {
  citations: readonly SentChatCitation[];
  reviewComments: readonly SentReviewComment[];
  /** The bubble has text or attachments under the chips. */
  beforeContent: boolean;
}): ReactElement {
  const { showSentFeedback } = useTranscriptCitations();
  return (
    <SentFeedbackChips
      citations={citations}
      reviewComments={reviewComments}
      onOpen={showSentFeedback}
      style={beforeContent ? styles.feedbackBeforeContent : styles.feedbackAlone}
    />
  );
}

/** The sender, the Unread pill, and the time under the bubble, or nothing when the row has none. */
function MessageMeta({
  isUnread,
  originLabel,
  timeLabel,
}: {
  isUnread: boolean;
  originLabel: string | null;
  timeLabel: string;
}): ReactElement | null {
  if (!isUnread && originLabel === null && timeLabel.length === 0) return null;
  return (
    <View style={styles.meta}>
      {originLabel ? (
        <Text tone="tertiary" style={styles.time}>
          {originLabel}
        </Text>
      ) : null}
      {isUnread ? (
        <View
          style={styles.unread}
          accessible
          accessibilityLabel="Unread. The agent has not read this message yet."
        >
          <Text style={styles.unreadText}>Unread</Text>
        </View>
      ) : null}
      {timeLabel.length > 0 ? (
        <Text tone="tertiary" style={styles.time}>
          {timeLabel}
        </Text>
      ) : null}
    </View>
  );
}

const styles = StyleSheet.create((theme, rt) => ({
  // The desktop row `pt-4` and article `mb-4 ml-auto max-w-[80%] items-end`.
  row: {
    alignItems: "flex-end",
    paddingTop: theme.space.lg,
    paddingBottom: theme.space.lg,
  },
  // The desktop `UserMessageBubble`: `rounded-xl rounded-br-sm px-3.5 py-2 bg-chat-surface
  // shadow-chat`, or a dashed pending outline while the agent has not read the message.
  bubble: {
    maxWidth: "80%",
    borderRadius: theme.radius.xl,
    borderBottomRightRadius: theme.radius.sm,
    borderCurve: "continuous",
    paddingHorizontal: 14,
    paddingVertical: theme.space.sm,
  },
  unreadBubble: {
    backgroundColor: theme.desktop.pendingSurface,
    borderWidth: 1,
    borderStyle: "dashed",
    borderColor: theme.desktop.pendingBorder,
  },
  readBubble: { backgroundColor: theme.desktop.chatSurface, boxShadow: theme.shadows.raised },
  text: {
    ...sansWeight("regular"),
    fontSize: 15,
    lineHeight: 24,
  },
  reference: { marginHorizontal: theme.space.xs },
  /** The goal chip starts the message, so it has space only after it. */
  goal: { marginRight: theme.space.sm },
  // A 16-point placeholder aligns the 24-point capsule with the 15-point message text.
  // Follow half the 12-point label growth when the system text size changes.
  referenceWithText: { height: 16 + 6 * (rt.fontScale - 1) },
  attachments: {
    flexDirection: "row",
    flexWrap: "wrap",
    alignItems: "center",
    gap: theme.space.sm,
  },
  attachmentsAfterText: { marginTop: theme.space.sm, marginBottom: theme.space.xs },
  feedbackBeforeContent: { marginTop: theme.space.xs, marginBottom: theme.space.sm },
  feedbackAlone: { marginVertical: theme.space.xs },
  // The desktop `UserMessageMeta`: `mt-1 flex justify-end gap-2 px-1`.
  meta: {
    flexDirection: "row",
    alignItems: "center",
    gap: theme.space.sm,
    marginTop: theme.space.xs,
    paddingHorizontal: theme.space.xs,
  },
  unread: {
    borderWidth: 1,
    borderColor: theme.desktop.pendingBorder,
    backgroundColor: theme.desktop.pendingSurface,
    borderRadius: theme.radius.pill,
    paddingHorizontal: theme.space.sm,
    paddingVertical: 1,
  },
  unreadText: {
    ...sansWeight("semibold"),
    fontSize: 10.5,
    lineHeight: 14,
    letterSpacing: 0.5,
    textTransform: "uppercase",
    color: theme.desktop.pendingSurfaceForeground,
  },
  time: {
    ...sansWeight("medium"),
    fontSize: 11.5,
    lineHeight: 16,
    fontVariant: ["tabular-nums"],
  },
}));
