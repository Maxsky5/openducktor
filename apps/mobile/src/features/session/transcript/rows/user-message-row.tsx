import { ModelMentionText } from "../../model-mention";
import { pullRequestChipLabel } from "@openducktor/frontend-core/tasks/pull-requests/pull-request-presentation";
import {
  buildUserMessageContent,
  type UserMessageContentNode,
  type UserMessageOrigin,
  userMessageBlocks,
  userMessageReferenceLabel,
  userMessageOriginLabel,
} from "@openducktor/frontend-core/sessions/messages/agent-chat-user-message-content";
import {
  formatTerminalExcerptName,
  formatTerminalExcerptRowRange,
  formatTerminalExcerptSource,
  type TerminalExcerpt,
} from "@openducktor/frontend-core/terminals/terminal-excerpt";
import type { AgentChatMessage } from "@openducktor/frontend-core/types/agent-orchestrator";
import { Fragment, memo, type ReactElement, use, useCallback, useMemo, useState } from "react";
import { SideChatContext } from "@openducktor/frontend-core/sessions/side-chats";
import { Text as NativeText, View } from "react-native";
import Animated, { FadeIn, ReduceMotion } from "react-native-reanimated";
import { StyleSheet } from "react-native-unistyles";
import { TerminalExcerptLogSheet } from "@/features/composer/composer-terminal-excerpt-sheet";
import { TranscriptSentFeedback } from "@/features/feedback/sent-feedback";
import { ReferenceChip } from "@/features/session/reference-chip";
import type { PullRequestReference } from "@openducktor/contracts";
import { useLinkOpener } from "@/rich-content/links/use-link-opener";
import { MarkdownView } from "@/rich-content/markdown/markdown-view";
import { SessionMentionChip } from "@/features/session/session-mention-chip";
import { motion, sansWeight } from "@/theme/tokens";
import { blurFocusedField } from "@/ui/keyboard-dismiss";
import { Text } from "@/ui/text";
import { Touchable } from "@/ui/touchable";
import { AttachmentPreview } from "./attachment-preview";
import { AgentMessageSender } from "./agent-message";
import type { AgentParty } from "./agent-message-label";

/** Most agents read a message at once, so the unread look comes only after a short wait. */
const UNREAD_ENTERING = FadeIn.delay(1200).duration(motion.base).reduceMotion(ReduceMotion.Never);

type ReferenceNode = Extract<UserMessageContentNode, { kind: "reference" }>;
type TerminalExcerptNode = Extract<UserMessageContentNode, { kind: "terminal_excerpt" }>;
type SessionNode = Extract<UserMessageContentNode, { kind: "session" }>;

/** A session chip in the text: the current name of the session. A press opens it. */
function InlineSession({
  node,
  alignWithText,
}: {
  node: SessionNode;
  alignWithText: boolean;
}): ReactElement {
  return (
    <View style={[styles.reference, alignWithText ? styles.referenceWithText : null]}>
      <SessionMentionChip session={node.session} title={node.title} />
    </View>
  );
}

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

const readMobileUserMessageDisplay = (message: AgentChatMessage, literalPrompt: boolean) => {
  const content = buildUserMessageContent(message, null, literalPrompt);
  const hasText =
    content.nodes?.some((node) => node.kind === "text" && node.text.trim().length > 0) ?? false;
  const hasFeedback = content.citations.length + content.reviewComments.length > 0;
  return {
    ...content,
    hasText,
    hasFeedback,
    hasBubble: content.hasBody || hasFeedback,
  };
};

function UserMessageNodes({
  nodes,
  hasText: alignWithText,
  onInspectExcerpt,
}: {
  nodes: NonNullable<ReturnType<typeof buildUserMessageContent>["nodes"]>;
  hasText: boolean;
  onInspectExcerpt: (excerpt: TerminalExcerpt) => void;
}): ReactElement {
  const content = nodes.map((node) => {
    if (node.kind === "text") {
      return <NativeText key={node.key}>{node.text}</NativeText>;
    }
    if (node.kind === "model") return <ModelMentionText key={node.key} target={node.target} />;
    if (node.kind === "goal_command") {
      return (
        <View key={node.key} style={[styles.goal, alignWithText ? styles.referenceWithText : null]}>
          <ReferenceChip kind="goal" label="Goal" />
        </View>
      );
    }
    if (node.kind === "pull_request") {
      return (
        <InlinePullRequest
          key={node.key}
          pullRequest={node.pullRequest}
          alignWithText={alignWithText}
        />
      );
    }
    if (node.kind === "terminal_excerpt") {
      return (
        <InlineTerminalExcerpt
          key={node.key}
          node={node}
          alignWithText={alignWithText}
          onInspect={onInspectExcerpt}
        />
      );
    }
    if (node.kind === "session") {
      return <InlineSession key={node.key} node={node} alignWithText={alignWithText} />;
    }
    return <InlineReference key={node.key} node={node} alignWithText={alignWithText} />;
  });
  return (
    <Text selectable style={styles.text}>
      {content}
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

/** The feedback, the text with its chips, and the attachments of a message. */
function UserMessageBody({
  display,
  rowKey,
  onInspectExcerpt,
}: {
  display: MobileUserMessageDisplay;
  rowKey: string;
  onInspectExcerpt: (excerpt: TerminalExcerpt) => void;
}): ReactElement {
  const { nodes, attachments, citations, reviewComments, hasText, hasFeedback } = display;
  return (
    <>
      {/* The feedback comes first, so the message reads as a reply to it. */}
      {hasFeedback ? (
        <TranscriptSentFeedback
          citations={citations}
          reviewComments={reviewComments}
          style={
            nodes !== null || attachments.length > 0
              ? styles.feedbackBeforeContent
              : styles.feedbackAlone
          }
        />
      ) : null}
      {nodes &&
        userMessageBlocks(nodes).map(({ key, inline, reply }) => (
          <Fragment key={key}>
            <UserMessageNodes
              nodes={inline}
              hasText={hasText}
              onInspectExcerpt={onInspectExcerpt}
            />
            {reply && (
              <MarkdownView markdown={reply} variant="compact" highlightCode={false} selectable />
            )}
          </Fragment>
        ))}
      <UserMessageAttachments
        attachments={attachments}
        rowKey={rowKey}
        afterContent={nodes !== null}
      />
    </>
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

/** The sender of a message of another agent or the tools, or null. */
const readAgentParty = (origin: UserMessageOrigin | null): AgentParty | null => {
  if (!origin || origin.kind === "automation") return null;
  if (origin.kind === "tools") return { kind: "tools" };
  return {
    kind: "session",
    session: origin.session,
    label: origin.displayName,
    title: origin.displayName,
  };
};

/**
 * The desktop user message: a bubble at the trailing edge on the chat surface with a soft
 * shadow and a small corner at the tail. References, sessions, and terminal excerpts show as
 * inline chips in the text and attachments as chips under it. Its cited passages and diff comments
 * show first as read-only chips. A message that the agent has not read yet has a dashed violet
 * outline and the Unread pill. The automation that sent a message and the time show under the
 * bubble. A message that another agent or the OpenDucktor tools sent names its sender above the
 * bubble.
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
  const literalPrompt = use(SideChatContext)?.kind === "delegated";
  const display = useMemo(
    () => readMobileUserMessageDisplay(message, literalPrompt),
    [message, literalPrompt],
  );
  const [inspectedExcerpt, setInspectedExcerpt] = useState<TerminalExcerpt | null>(null);
  const openExcerpt = useCallback((excerpt: TerminalExcerpt) => {
    blurFocusedField();
    setInspectedExcerpt(excerpt);
  }, []);
  const closeExcerpt = useCallback(() => setInspectedExcerpt(null), []);

  const { origin, isUnread, isNotSent } = display;
  const agentParty = readAgentParty(origin);
  return (
    <>
      <View style={styles.row}>
        {agentParty ? <AgentMessageSender party={agentParty} /> : null}
        {display.hasBubble ? (
          <View style={[styles.bubble, styles.readBubble]}>
            {isUnread ? (
              <Animated.View
                entering={UNREAD_ENTERING}
                pointerEvents="none"
                style={styles.unreadBubble}
              />
            ) : null}
            <UserMessageBody display={display} rowKey={rowKey} onInspectExcerpt={openExcerpt} />
          </View>
        ) : null}
        <MessageMeta
          isUnread={isUnread}
          isNotSent={isNotSent}
          originLabel={origin && !agentParty ? userMessageOriginLabel(origin) : null}
          timeLabel={timeLabel}
        />
      </View>
      <TerminalExcerptLogSheet excerpt={inspectedExcerpt} onClose={closeExcerpt} />
    </>
  );
});

/** The automation, the Unread or Not sent pill, and the time under the bubble, or nothing when the row has none. */
function MessageMeta({
  isUnread,
  isNotSent,
  originLabel,
  timeLabel,
}: {
  isUnread: boolean;
  isNotSent: boolean;
  originLabel: string | null;
  timeLabel: string;
}): ReactElement | null {
  if (!isUnread && !isNotSent && originLabel === null && timeLabel.length === 0) return null;
  return (
    <View style={styles.meta}>
      {originLabel ? (
        <Text tone="tertiary" style={styles.time}>
          {originLabel}
        </Text>
      ) : null}
      {isUnread ? (
        <Animated.View
          entering={UNREAD_ENTERING}
          style={styles.unread}
          accessible
          accessibilityLabel="Unread. The agent has not read this message yet."
        >
          <Text style={styles.unreadText}>Unread</Text>
        </Animated.View>
      ) : null}
      {isNotSent ? (
        <View
          style={[styles.unread, styles.notSent]}
          accessible
          accessibilityLabel="Not sent. The agent did not get this message. Copy it to send it again."
        >
          <Text style={[styles.unreadText, styles.notSentText]}>Not sent</Text>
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
  // The outline covers the bubble, so it changes no size.
  unreadBubble: {
    position: "absolute",
    inset: 0,
    borderRadius: theme.radius.xl,
    borderBottomRightRadius: theme.radius.sm,
    borderCurve: "continuous",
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
  reference: { maxWidth: "100%", flexShrink: 1, marginHorizontal: theme.space.xs },
  /** The goal chip starts the message, so it has space only after it. */
  goal: { marginRight: theme.space.sm },
  // A 16-point placeholder aligns the 24-point capsule with the 15-point message text.
  // At large sizes let the inline view reserve the full height of its label.
  referenceWithText: { height: rt.fontScale > 1.2 ? "auto" : 16 + 6 * (rt.fontScale - 1) },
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
    // The pill is taller than the time beside it, and it must not change the row height.
    marginVertical: -2,
  },
  unreadText: {
    ...sansWeight("semibold"),
    fontSize: 10.5,
    lineHeight: 14,
    letterSpacing: 0.5,
    textTransform: "uppercase",
    color: theme.desktop.pendingSurfaceForeground,
  },
  notSent: {
    borderColor: theme.desktop.destructiveBorder,
    backgroundColor: theme.desktop.destructiveSurface,
  },
  notSentText: { color: theme.desktop.destructiveSurfaceForeground },
  time: {
    ...sansWeight("medium"),
    fontSize: 11.5,
    lineHeight: 16,
    fontVariant: ["tabular-nums"],
  },
}));
