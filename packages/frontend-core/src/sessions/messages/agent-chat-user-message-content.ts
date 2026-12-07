import {
  type AgentSessionUserMessagePart,
  findPullRequestReferences,
  type PullRequestReference,
  shortenPullRequestReferences,
  splitPullRequestReferences,
  textAfterLeadingGoalCommand,
} from "@openducktor/contracts";
import type { AgentUserMessageDisplayPart } from "@openducktor/core";
import type { AgentChatMessage } from "../../types/agent-orchestrator";
import type { SentChatCitation } from "../../citations/chat-citation-block";
import type { SentReviewComment } from "../../drafts/review-comment-message";
import {
  formatTerminalExcerptSource,
  splitTextWithTerminalExcerpts,
  type TerminalExcerpt,
} from "../../terminals/terminal-excerpt";
import { withoutTextRange } from "./message-text-range";
import { readSentMessageBlocks } from "./sent-message-blocks";
import { awaitsRuntime } from "./user-message-state";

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
 * One piece of a user message: plain text, a reference that shows as a chip, a pull request that
 * the message text names, or the `/goal` command that starts a goal message and shows as a goal
 * chip.
 */
export type UserMessageContentNode =
  | { kind: "text"; key: string; text: string }
  | { kind: "reference"; key: string; part: DisplayReferencePart }
  | { kind: "pull_request"; key: string; pullRequest: PullRequestReference }
  | { kind: "goal_command"; key: string }
  | { kind: "terminal_excerpt"; key: string; excerpt: TerminalExcerpt };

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
  /** The text and reference chips in reading order, or null when the message has no text. */
  nodes: UserMessageContentNode[] | null;
  attachments: UserAttachmentPart[];
  /** True while the host queues the message and the agent has not read it. */
  isUnread: boolean;
  /** Who sent a message that the user did not type, or null for a message of the user. */
  originLabel: string | null;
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
  let hasReference = false;
  for (const part of parts) {
    if (!isUserMessageReferencePart(part)) continue;
    hasReference = true;
    if (part.sourceText || textContainsReferenceMarker(visibleText, part)) return false;
  }
  return hasReference;
};

type TextContentNode = Extract<UserMessageContentNode, { kind: "text" | "pull_request" }>;

/** The text and pull request chips of one message text, such as a text part in the queue. */
export const buildTextContentNodes = (text: string, key: string): TextContentNode[] => {
  const pieces = splitPullRequestReferences(text);
  // A text without pull requests keeps its key.
  const textKey = (start: number): string => (pieces.length === 1 ? key : `${key}-${start}`);
  return pieces.map((piece): TextContentNode => {
    if (piece.kind === "text") return { kind: "text", key: textKey(piece.start), text: piece.text };
    return {
      kind: "pull_request",
      key: `${key}-pull-request-${piece.start}`,
      pullRequest: piece.reference,
    };
  });
};

/**
 * The nodes of a transcript text. Terminal excerpts come first, so a pull request link inside the
 * output of a terminal stays part of its excerpt.
 */
const pushText = (nodes: UserMessageContentNode[], text: string, key: string): void => {
  const pieces = splitTextWithTerminalExcerpts(text);
  if (!pieces.some((piece) => piece.kind === "terminal_excerpt")) {
    nodes.push(...buildTextContentNodes(text, key));
    return;
  }
  let textOffset = 0;
  let excerptCount = 0;
  for (const piece of pieces) {
    if (piece.kind === "text") {
      nodes.push(...buildTextContentNodes(piece.text, `${key}-t-${textOffset}`));
      textOffset += piece.text.length;
    } else {
      excerptCount += 1;
      nodes.push({
        kind: "terminal_excerpt",
        key: `${key}-ex-${excerptCount}`,
        excerpt: piece.excerpt,
      });
    }
  }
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
  const ordered = buildOrderedNodes(parts);
  if (ordered) return ordered;

  const nodes: UserMessageContentNode[] = [];
  const pullRequestRanges = findPullRequestReferences(rawText);
  const renderedInline = new Set<AgentUserMessageDisplayPart>();
  // A pull request title can hold a reference marker, such as "Bump @types/node". The pull
  // request chip shows the whole link, so a reference inside it does not show.
  const inlineRanges = readInlineRanges(rawText, parts).filter((range) => {
    const insidePullRequest = pullRequestRanges.some(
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
  const blocks = readSentMessageBlocks(text);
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
 * The text, reference chips, attachments, citations, and queue state of a user message. A
 * `textEnd` from `readUserMessageText` cuts the text there, so the client can show the rest in
 * another way.
 */
export const buildUserMessageContent = (
  message: AgentChatMessage,
  textEnd: number | null = null,
): UserMessageContent => {
  const meta = message.meta?.kind === "user" ? message.meta : null;
  const { text, parts, citations, reviewComments } = readUserMessageBody(message, textEnd);
  return {
    nodes: withGoalCommandNode(buildUserMessageContentNodes(text, parts)),
    attachments: readUserMessageParts(message).filter(isAttachmentPart),
    isUnread: meta ? awaitsRuntime(meta.state) : false,
    originLabel: meta?.origin ? `Automation · ${meta.origin.name}` : null,
    citations,
    reviewComments,
  };
};

const USER_MESSAGE_SUMMARY_MAX_LENGTH = 120;

/** The line that stands for a message without text that cites passages, or null without one. */
export const citationQuoteLine = (citations: readonly SentChatCitation[]): string | null => {
  const quote = citations[0]?.selector.quote.replace(/\s+/g, " ").trim();
  return quote ? `Quote: ${quote}` : null;
};

/**
 * The start of the first line of a user message as plain text, for an accessible name. A message
 * without text names its attachments, and an empty message gives an empty string.
 */
export const readUserMessageSummary = (message: AgentChatMessage): string => {
  const { text, citations, reviewComments } = readUserMessageBody(message, null);
  // A terminal excerpt reads as its source text, and a pull request as its chip text, such as
  // `#42`, not as its link.
  const readable = splitTextWithTerminalExcerpts(text)
    .map((part) => (part.kind === "text" ? part.text : formatTerminalExcerptSource(part.excerpt)))
    .join("");
  const firstLine = shortenPullRequestReferences(readable)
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
