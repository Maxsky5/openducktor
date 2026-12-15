import {
  type AgentMessageSender,
  type ModelTarget,
  modelMentionLabel,
  modelMentions,
  splitModelMentionText,
  type AgentSessionUserMessagePart,
  findPullRequestReferences,
  formatTerminalExcerptSource,
  isGoalSlashCommand,
  messageContextBodyLength,
  type MessageContextOpaquePart,
  parseMessageContextParts,
  parseSessionLink,
  type PullRequestReference,
  messageContextBodyText,
  parseMessageContextText,
  type SessionAddress,
  shortenPullRequestReferences,
  shortenModelMentions,
  splitPullRequestReferences,
  textAfterLeadingGoalCommand,
} from "@openducktor/contracts";
import {
  type AgentUserMessageDisplayPart,
  shouldInsertSyntheticSpaceBeforePart,
} from "@openducktor/core";
import type { AgentChatMessage } from "../../types/agent-orchestrator";
import type { TerminalExcerpt } from "../../terminals/terminal-excerpt";
import { pullRequestChipLabel } from "../../tasks/pull-requests/pull-request-presentation";
import { SESSION_PLACEHOLDER_LABEL } from "../session-directory-presentation";
import { awaitsRuntime } from "./user-message-state";
import type { SentChatCitation } from "../../citations/chat-citation-block";
import type { SentReviewComment } from "../../drafts/review-comment-message";
import { withoutTextRange } from "./message-text-range";
import { readSentMessageBlocks } from "./sent-message-blocks";
import { findSessionLinks } from "./session-links";
import { displayDelegatedPrompt } from "./delegated-prompt";
import { visibleMessageBody, type VisibleMessagePart } from "./subagent-notice-content";

const USER_MESSAGE_REFERENCE_KINDS = [
  "file_reference",
  "skill_mention",
  "subagent_reference",
] as const;

export type UserMessageReferenceKind = (typeof USER_MESSAGE_REFERENCE_KINDS)[number];

const referenceKinds: ReadonlySet<string> = new Set(USER_MESSAGE_REFERENCE_KINDS);

/** A file, skill, or subagent reference in a user message. */
export type UserMessageReferencePart = Extract<
  AgentSessionUserMessagePart,
  { kind: UserMessageReferenceKind }
>;

/** Tells if a part of a user message shows as a reference chip. */
export const isUserMessageReferencePart = <Part extends { kind: string }>(
  part: Part,
): part is Extract<Part, { kind: UserMessageReferenceKind }> => referenceKinds.has(part.kind);

type DisplayReferencePart = Extract<
  AgentUserMessageDisplayPart,
  { kind: UserMessageReferenceKind }
>;

export type UserAttachmentPart = Extract<AgentUserMessageDisplayPart, { kind: "attachment" }>;

/**
 * Text, a terminal excerpt chip, a session chip, or a pull request chip of a message text. A
 * session chip comes from a session mention or a session link. `title` is the name at send time,
 * or the label of a Markdown link. Clients show the current name of the session instead.
 * `linkText` is the text of a session link that the message holds as text, or null for a session
 * mention.
 */
export type MessageTextContentNode =
  | { kind: "text"; key: string; text: string; subagentReply?: true }
  | { kind: "terminal_excerpt"; key: string; excerpt: TerminalExcerpt }
  | {
      kind: "session";
      key: string;
      session: SessionAddress;
      title: string | null;
      linkText: string | null;
    }
  | { kind: "model"; key: string; target: ModelTarget }
  | { kind: "pull_request"; key: string; pullRequest: PullRequestReference };

/**
 * One piece of a user message: plain text, a chip, or the `/goal` command that starts a goal
 * message and shows as a goal chip.
 */
export type UserMessageContentNode =
  | MessageTextContentNode
  | { kind: "reference"; key: string; part: DisplayReferencePart }
  | { kind: "goal_command"; key: string };

/** Who sent a message that the user did not type in this session. */
export type UserMessageOrigin =
  | {
      kind: "session";
      /** The address of the sender session, or null when its link is not valid. */
      session: SessionAddress | null;
      sessionId: string;
      /** The name of the sender session at send time. */
      displayName: string;
    }
  | { kind: "tools" }
  | { kind: "automation"; name: string };

/** True for a message that another agent or outside tools sent, which shows as an agent message. */
const isFromAgent = (origin: UserMessageOrigin | null): boolean =>
  origin?.kind === "session" || origin?.kind === "tools";

/** The words before the sender of a queued message that another agent or the tools sent. */
export const QUEUED_AGENT_MESSAGE_SENDER_PREFIX = "From";

/** The sender of a message that came through the OpenDucktor tools from outside an agent session. */
export const TOOLS_SENDER_NAME = "OpenDucktor tools";

/**
 * The text of who sent a message: the sender session name, "Sent through OpenDucktor tools", or
 * the automation. A session sender shows as a chip where a client can.
 */
export const userMessageOriginLabel = (origin: UserMessageOrigin): string => {
  if (origin.kind === "session") return origin.displayName;
  if (origin.kind === "tools") return "Sent through OpenDucktor tools";
  return `Automation · ${origin.name}`;
};

/** The text and chips of plain message text: pull request references, then session links. */
const linkNodes = (text: string, key: string): MessageTextContentNode[] => {
  return splitModelMentionText(text).flatMap((piece): MessageTextContentNode[] =>
    piece.kind === "model"
      ? [{ kind: "model", target: piece.target, key: `${key}-model-${piece.start}` }]
      : referenceLinkNodes(piece.text, piece.start === 0 ? key : `${key}-${piece.start}`),
  );
};

const referenceLinkNodes = (text: string, key: string): MessageTextContentNode[] => {
  const pieces = splitPullRequestReferences(text);
  // A text without pull requests keeps its key.
  if (pieces.length <= 1 && pieces[0]?.kind !== "pull_request") return sessionLinkNodes(text, key);
  return pieces.flatMap((piece): MessageTextContentNode[] =>
    piece.kind === "text"
      ? sessionLinkNodes(piece.text, `${key}-${piece.start}`)
      : [
          {
            kind: "pull_request",
            key: `${key}-pull-request-${piece.start}`,
            pullRequest: piece.reference,
          },
        ],
  );
};

const sessionLinkNodes = (text: string, key: string): MessageTextContentNode[] => {
  const links = findSessionLinks(text);
  if (links.length === 0) return text.length > 0 ? [{ kind: "text", key, text }] : [];
  const nodes: MessageTextContentNode[] = [];
  let cursor = 0;
  for (const link of links) {
    if (link.start > cursor) {
      nodes.push({ kind: "text", key: `${key}-t${cursor}`, text: text.slice(cursor, link.start) });
    }
    nodes.push({
      kind: "session",
      key: `${key}-l${link.start}`,
      session: link.address,
      title: link.label,
      linkText: text.slice(link.start, link.end),
    });
    cursor = link.end;
  }
  if (cursor < text.length) {
    nodes.push({ kind: "text", key: `${key}-t${cursor}`, text: text.slice(cursor) });
  }
  return nodes;
};

/** The nodes of one text piece of a parsed message: its text with links, and its context chips. */
const textPieceNodes = (
  body: readonly VisibleMessagePart[],
  key: string,
): MessageTextContentNode[] =>
  body.flatMap((piece, index): MessageTextContentNode[] => {
    const pieceKey = index === 0 ? key : `${key}-${index}`;
    if (piece.kind === "text") {
      if (piece.subagentReply) return [{ ...piece, key: pieceKey }];
      return linkNodes(piece.text, pieceKey);
    }
    const { context } = piece;
    if (context.kind === "terminal") {
      return [{ kind: "terminal_excerpt", key: pieceKey, excerpt: context.excerpt }];
    }
    if (context.kind === "session") {
      return [
        {
          kind: "session",
          key: pieceKey,
          session: context.session,
          title: context.title,
          linkText: null,
        },
      ];
    }
    return [];
  });

/** Keep the session chip and status outside the Markdown of each delivered answer. */
export function userMessageBlocks(nodes: UserMessageContentNode[]) {
  const blocks: { key: string; inline: UserMessageContentNode[]; reply?: string }[] = [];
  let start = 0;
  for (const [index, node] of nodes.entries()) {
    if (node.kind !== "text" || !node.subagentReply) continue;
    blocks.push({
      key: node.key,
      inline: nodes.slice(start, index),
      reply: shortenModelMentions(node.text),
    });
    start = index + 1;
    // The text version separates siblings with a blank line. The Markdown block adds its own gap.
    const separator = nodes[start];
    if (separator?.kind === "text" && separator.text === "\n\n") start++;
  }
  if (start < nodes.length)
    blocks.push({ key: "tail", inline: start ? nodes.slice(start) : nodes });
  return blocks;
}

const senderOrigin = (sender: AgentMessageSender | null): UserMessageOrigin | null => {
  if (sender === null) return null;
  if (sender.kind === "tools") return { kind: "tools" };
  return {
    kind: "session",
    session: parseSessionLink(sender.link),
    sessionId: sender.sessionId,
    displayName: sender.displayName,
  };
};

/**
 * Every runtime reports a `/goal` message as text, live and in history, so the chat finds the
 * command at the start of the text.
 */
const withGoalCommandNode = (
  nodes: UserMessageContentNode[] | null,
): UserMessageContentNode[] | null => {
  const first = nodes?.[0];
  if (!nodes || first?.kind !== "text") return nodes;
  const objective = textAfterLeadingGoalCommand(first.text);
  if (objective === null) return nodes;
  const goal: UserMessageContentNode = { kind: "goal_command", key: "goal-command" };
  const rest = nodes.slice(1);
  return objective.length > 0 ? [goal, { ...first, text: objective }, ...rest] : [goal, ...rest];
};

export type UserMessageContent = {
  /** The text and chips in reading order, or null when the message has no text. */
  nodes: UserMessageContentNode[] | null;
  attachments: UserAttachmentPart[];
  /** True while the host queues the message and the agent has not read it. */
  isUnread: boolean;
  /** Who sent a message that the user did not type, or null for a message of the user. */
  origin: UserMessageOrigin | null;
  /** True when another agent or outside tools sent the message: it shows as an agent message. */
  fromAgent: boolean;
  /** True when the message shows a bubble: text, chips, or files. */
  hasBody: boolean;
  /** The cited passages that the message carries after its text. */
  citations: SentChatCitation[];
  /** The Git diff comments that the message carries after its text. */
  reviewComments: SentReviewComment[];
};

type InlineReferenceRange = { part: DisplayReferencePart; start: number; end: number };

const readVisibleText = (parts: readonly AgentUserMessageDisplayPart[]): string => {
  let text = "";
  for (const part of parts) {
    if (part.kind === "text" && !part.synthetic) text += part.text;
  }
  return text;
};

const readRenderableText = (
  parts: readonly AgentUserMessageDisplayPart[],
  fallbackText: string,
): string => {
  if (parts.some((part) => isUserMessageReferencePart(part) && part.sourceText)) {
    return fallbackText;
  }
  const visibleText = readVisibleText(parts);
  return visibleText.length > 0 ? visibleText : fallbackText;
};

const textContainsReferenceMarker = (text: string, part: DisplayReferencePart): boolean => {
  if (part.kind === "skill_mention") return text.includes(`$${part.skill.name}`);
  if (part.kind === "subagent_reference") return text.includes(`@${part.subagent.name}`);
  return text.includes(`@${part.file.path}`) || text.includes(`@${part.file.name}`);
};

const canUseOrderedParts = (parts: readonly AgentUserMessageDisplayPart[]): boolean => {
  const visibleText = readVisibleText(parts);
  if (visibleText.length === 0) return false;
  for (const part of parts) {
    if (!isUserMessageReferencePart(part)) continue;
    if (part.sourceText || textContainsReferenceMarker(visibleText, part)) return false;
  }
  return true;
};

const pushText = (nodes: UserMessageContentNode[], text: string, key: string): void => {
  if (text.length > 0) nodes.push({ kind: "text", key, text });
};

const buildOrderedNodes = (
  parts: readonly AgentUserMessageDisplayPart[],
): UserMessageContentNode[] | null => {
  if (!canUseOrderedParts(parts)) return null;
  const nodes: UserMessageContentNode[] = [];
  const occurrences = new Map<string, number>();
  const nextKey = (base: string): string => {
    const occurrence = (occurrences.get(base) ?? 0) + 1;
    occurrences.set(base, occurrence);
    return `${base}-${occurrence}`;
  };
  for (const part of parts) {
    if (part.kind === "text" && !part.synthetic) {
      pushText(nodes, part.text, nextKey("text"));
      continue;
    }
    if (isUserMessageReferencePart(part)) {
      nodes.push({ kind: "reference", key: nextKey(`reference-${part.kind}`), part });
    }
  }
  return nodes.length > 0 ? nodes : null;
};

const readInlineRanges = (
  rawText: string,
  parts: readonly AgentUserMessageDisplayPart[],
): InlineReferenceRange[] => {
  const ranges: InlineReferenceRange[] = [];
  for (const part of parts) {
    if (!isUserMessageReferencePart(part)) continue;
    const sourceText = part.sourceText;
    if (!sourceText) {
      const marker =
        part.kind === "skill_mention"
          ? `$${part.skill.name}`
          : part.kind === "subagent_reference"
            ? `@${part.subagent.name}`
            : null;
      if (marker !== null) {
        const start = rawText.indexOf(marker);
        if (start >= 0) ranges.push({ part, start, end: start + marker.length });
      }
      continue;
    }
    const { start, end } = sourceText;
    if (start >= 0 && end >= start && end <= rawText.length) ranges.push({ part, start, end });
  }
  return ranges.toSorted((left, right) => left.start - right.start);
};

/**
 * Builds the text and reference chips of a user message. The keys stay the same when the
 * message renders again, so a client can use them as element keys.
 */
const buildUserMessageContentNodes = (
  rawText: string,
  parts: readonly AgentUserMessageDisplayPart[],
): UserMessageContentNode[] | null => {
  if (!parts.some(isUserMessageReferencePart)) {
    return rawText ? [{ kind: "text", key: "text", text: rawText }] : null;
  }
  const ordered = buildOrderedNodes(parts);
  if (ordered) return ordered;

  const nodes: UserMessageContentNode[] = [];
  const chipRanges = [...findPullRequestReferences(rawText), ...modelMentions(rawText)];
  const renderedInline = new Set<AgentUserMessageDisplayPart>();
  // A pull request title can hold a reference marker, such as "Bump @types/node". The pull
  // request chip shows the whole link, so a reference inside it does not show.
  const inlineRanges = readInlineRanges(rawText, parts).filter((range) => {
    const insidePullRequest = chipRanges.some(
      (pullRequest) => range.start < pullRequest.end && range.end > pullRequest.start,
    );
    if (insidePullRequest) renderedInline.add(range.part);
    return !insidePullRequest;
  });
  if (inlineRanges.length === 0) {
    pushText(nodes, rawText, "text");
  } else {
    let cursor = 0;
    for (const range of inlineRanges) {
      if (range.start < cursor || range.start > rawText.length || range.end > rawText.length) {
        continue;
      }
      pushText(nodes, rawText.slice(cursor, range.start), `text-${cursor}`);
      nodes.push({ kind: "reference", key: `reference-${range.start}`, part: range.part });
      renderedInline.add(range.part);
      cursor = range.end;
    }
    pushText(nodes, rawText.slice(cursor), `text-${cursor}`);
  }

  // Inline keys use text offsets, so the trailing chips count in their own key space.
  let trailingIndex = 0;
  for (const part of parts) {
    if (
      !isUserMessageReferencePart(part) ||
      renderedInline.has(part) ||
      ((part.kind === "skill_mention" || part.kind === "subagent_reference") &&
        !part.sourceText &&
        textContainsReferenceMarker(rawText, part))
    ) {
      continue;
    }
    nodes.push({ kind: "reference", key: `trailing-reference-${trailingIndex}`, part });
    trailingIndex += 1;
  }
  return nodes.length > 0 ? nodes : null;
};

const isAttachmentPart = (part: AgentUserMessageDisplayPart): part is UserAttachmentPart =>
  part.kind === "attachment";

const readUserMessageParts = (message: AgentChatMessage): AgentUserMessageDisplayPart[] =>
  message.meta?.kind === "user" ? (message.meta.parts ?? []) : [];

/** The text of a user message without the reference chips. It keeps a trailing citations block. */
export const readUserMessageText = (message: AgentChatMessage): string =>
  readRenderableText(readUserMessageParts(message), message.content);

/** The readers of a message share its body, so they must not change it. */
type UserMessageBody = {
  text: string;
  parts: AgentUserMessageDisplayPart[];
  citations: SentChatCitation[];
  reviewComments: SentReviewComment[];
};

/**
 * The text and parts of a user message without the blocks that it carries after the user text,
 * and the citations and review comments of these blocks. A `textEnd` cuts the text first.
 */
const parseUserMessageBody = (
  message: AgentChatMessage,
  textEnd: number | null,
): UserMessageBody => {
  const allParts = readUserMessageParts(message);
  const fullText = readRenderableText(allParts, message.content);
  const text = textEnd === null ? fullText : fullText.slice(0, textEnd).trimEnd();
  const parts =
    textEnd === null ? allParts : withoutTextRange(allParts, text.length, fullText.length);
  // The context envelope ends the text, after the blocks, so the blocks end before it.
  const blocks = readSentMessageBlocks(text.slice(0, messageContextBodyLength(text)));
  if (blocks === null) return { text, parts, citations: [], reviewComments: [] };
  return {
    text: (text.slice(0, blocks.start) + text.slice(blocks.end)).trimEnd(),
    parts: withoutTextRange(parts, blocks.start, blocks.end),
    citations: blocks.citations,
    reviewComments: blocks.reviewComments,
  };
};

/**
 * The parsed bodies of each message, by `textEnd`. The session projection replaces a message
 * object when the message changes, so the body of a message object stays correct. A parse reads
 * the Markdown of each cited passage, which is too slow to do again on each render.
 */
const userMessageBodies = new WeakMap<AgentChatMessage, Map<number | null, UserMessageBody>>();

const readUserMessageBody = (
  message: AgentChatMessage,
  textEnd: number | null,
): UserMessageBody => {
  let bodies = userMessageBodies.get(message);
  const cached = bodies?.get(textEnd);
  if (cached) return cached;
  const body = parseUserMessageBody(message, textEnd);
  if (!bodies) {
    bodies = new Map();
    userMessageBodies.set(message, bodies);
  }
  bodies.set(textEnd, body);
  return body;
};

/**
 * The text, chips, attachments, citations, review comments, queue state, and sender of a user
 * message. A `textEnd` from `readUserMessageText` cuts the text there, so the client can show the
 * rest in another way.
 */
export const buildUserMessageContent = (
  message: AgentChatMessage,
  textEnd: number | null = null,
  literalPrompt = false,
): UserMessageContent => {
  const meta = message.meta?.kind === "user" ? message.meta : null;
  const { text, parts, citations, reviewComments } = readUserMessageBody(message, textEnd);
  // Runtime history can infer references from @paths that a delegated session received as text.
  const literal = literalPrompt || !!meta?.delegatedRun;
  const display = meta?.delegatedRun ? displayDelegatedPrompt(text, meta.delegatedRun.model) : text;
  const sourceNodes = buildUserMessageContentNodes(display, literal ? [] : parts) ?? [];
  // One parse reads the sender note, the envelope, and the markers of every text node.
  const parsed = parseMessageContextParts(
    sourceNodes.map((node) =>
      node.kind === "text" ? { kind: "text" as const, text: node.text } : opaqueNode(node),
    ),
  );
  const nodes = parsed.parts.flatMap((piece, index): UserMessageContentNode[] => {
    if (piece.kind === "opaque") return [piece.value];
    return textPieceNodes(
      visibleMessageBody(parsed.sender, piece.body),
      sourceNodes[index]?.key ?? `text-${index}`,
    );
  });
  const origin =
    senderOrigin(parsed.sender) ??
    (meta?.origin ? { kind: "automation" as const, name: meta.origin.name } : null);
  const body = nodes.length ? nodes : null;
  const contentNodes = literal ? body : withGoalCommandNode(body);
  const attachments = readUserMessageParts(message).filter(isAttachmentPart);
  return {
    nodes: contentNodes,
    attachments,
    isUnread: meta ? awaitsRuntime(meta.state) : false,
    origin,
    fromAgent: isFromAgent(origin),
    hasBody: contentNodes !== null || attachments.length > 0,
    citations,
    reviewComments,
  };
};

/** A piece of a message for the codec: text, or a part that it keeps in its place. */
type MessagePiece<Value> = { kind: "text"; text: string } | MessageContextOpaquePart<Value>;

const opaqueNode = <Value>(value: Value): MessageContextOpaquePart<Value> => ({
  kind: "opaque",
  value,
});

/** A structured part of a queued message that shows as a chip: a command or a reference. */
export type QueuedMessageChipPart = Exclude<
  AgentSessionUserMessagePart,
  { kind: "text" | "attachment" }
>;

type QueuedInlinePart = Exclude<AgentSessionUserMessagePart, { kind: "attachment" }>;

type QueuedMessageItem =
  | MessageTextContentNode
  | { kind: "part"; key: string; part: QueuedMessageChipPart };

export type QueuedMessageContent = {
  /**
   * The text and chips in reading order, with the space between a command and its argument, as
   * the runtime reads them. Attachments are not here.
   */
  items: QueuedMessageItem[];
  origin: UserMessageOrigin | null;
  /** True when another agent or outside tools sent the message. */
  fromAgent: boolean;
  /** True when the message has text, chips, or files to show. */
  hasBody: boolean;
};

/** The message part that an item reads as, for the space after a command. */
const itemMessagePart = (item: QueuedMessageItem): QueuedInlinePart | null => {
  if (item.kind === "part") return item.part;
  if (item.kind === "text") return { kind: "text", text: item.text };
  return null;
};

/** The items with a space after a command that the runtime reads before its argument. */
const withCommandSpaces = (items: readonly QueuedMessageItem[]): QueuedMessageItem[] => {
  const spaced: QueuedMessageItem[] = [];
  let previous: QueuedInlinePart | null = null;
  for (const item of items) {
    const part = itemMessagePart(item);
    if (
      part &&
      previous?.kind === "slash_command" &&
      !isGoalSlashCommand(previous.command) &&
      shouldInsertSyntheticSpaceBeforePart(previous, part)
    ) {
      spaced.push({ kind: "text", key: `${item.key}-space`, text: " " });
    }
    spaced.push(item);
    previous = part;
  }
  return spaced;
};

/** The content of a queued message, read in the same way as a sent message. */
export const buildQueuedMessageContent = (
  parts: readonly AgentSessionUserMessagePart[],
): QueuedMessageContent => {
  const parsed = parseMessageContextParts<QueuedMessageChipPart>(
    parts.flatMap((part): Array<MessagePiece<QueuedMessageChipPart>> => {
      if (part.kind === "attachment") return [];
      return part.kind === "text" ? [part] : [opaqueNode(part)];
    }),
  );
  const items = withCommandSpaces(
    parsed.parts.flatMap((piece, index): QueuedMessageItem[] =>
      piece.kind === "opaque"
        ? [{ kind: "part", key: `${piece.value.kind}-${index}`, part: piece.value }]
        : textPieceNodes(piece.body, `text-${index}`),
    ),
  );
  const origin = senderOrigin(parsed.sender);
  return {
    items,
    origin,
    fromAgent: isFromAgent(origin),
    hasBody: items.length > 0 || parts.some((part) => part.kind === "attachment"),
  };
};

/** Read chips by name in compact rows and screen reader labels. */
export const messageItemText = (item: QueuedMessageItem | UserMessageContentNode): string => {
  switch (item.kind) {
    case "text":
      return item.text;
    case "session":
      return item.title ?? SESSION_PLACEHOLDER_LABEL;
    case "model":
      return modelMentionLabel(item.target);
    case "pull_request":
      return pullRequestChipLabel(item.pullRequest);
    case "terminal_excerpt":
      return formatTerminalExcerptSource(item.excerpt);
    case "goal_command":
      return "/goal";
    case "reference":
      return userMessageReferenceLabel(item.part);
    case "part":
      return item.part.kind === "slash_command"
        ? `/${item.part.command.trigger}`
        : userMessageReferenceLabel(item.part);
  }
};

/** The sender of a queued message as text, before the message. */
const queuedOriginText = (origin: UserMessageOrigin): string =>
  origin.kind === "session"
    ? `${QUEUED_AGENT_MESSAGE_SENDER_PREFIX} ${origin.displayName}`
    : userMessageOriginLabel(origin);

/** The text of a queued message on one line, with each chip as its label, after its sender. */
export const queuedMessagePreview = (content: QueuedMessageContent): string => {
  const text = content.items.map(messageItemText).join(" ").replace(/\s+/g, " ").trim();
  return [content.origin === null ? null : queuedOriginText(content.origin), text]
    .filter(Boolean)
    .join(": ");
};

const USER_MESSAGE_SUMMARY_MAX_LENGTH = 120;

/** The line that stands for a message without text that cites passages, or null without one. */
export const citationQuoteLine = (citations: readonly SentChatCitation[]): string | null => {
  const quote = citations[0]?.selector.quote.replace(/\s+/g, " ").trim();
  return quote ? `Quote: ${quote}` : null;
};

/**
 * The start of the first line of a user message as plain text, for an accessible name. A message
 * without text names its first citation, its first review comment, or its attachments, and an
 * empty message gives an empty string.
 */
export const readUserMessageSummary = (message: AgentChatMessage): string => {
  const { text, citations, reviewComments } = readUserMessageBody(message, null);
  // A context reads as its label, and a pull request as its chip text, such as `#42`.
  const { sender, body } = parseMessageContextText(text);
  const readable = shortenModelMentions(
    shortenPullRequestReferences(messageContextBodyText(visibleMessageBody(sender, body))),
    "summary",
  );
  const firstLine = readable
    .split("\n")
    .map((line) => line.trim())
    .find((line) => line.length > 0);
  if (!firstLine) {
    const quote = citationQuoteLine(citations);
    if (quote !== null) return truncateSummary(quote);
    const review = reviewComments[0];
    if (review) return truncateSummary(`Comment: ${review.comment.replace(/\s+/g, " ").trim()}`);
    const names = readUserMessageParts(message)
      .filter(isAttachmentPart)
      .map((part) => part.attachment.name);
    return names.length > 0 ? `Attachments: ${names.join(", ")}` : "";
  }
  return truncateSummary(firstLine);
};

const truncateSummary = (line: string): string =>
  line.length > USER_MESSAGE_SUMMARY_MAX_LENGTH
    ? `${line.slice(0, USER_MESSAGE_SUMMARY_MAX_LENGTH)}…`
    : line;

/** The plain text of a reference chip, for screen readers and compact rows. */
export const userMessageReferenceLabel = (part: UserMessageReferencePart): string => {
  if (part.kind === "skill_mention") return `$${part.skill.name}`;
  if (part.kind === "subagent_reference") return `@${part.subagent.name}`;
  return part.file.name;
};
