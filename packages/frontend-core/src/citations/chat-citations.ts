import { z } from "zod";
import { nonEmptyStringSchema } from "../drafts/owner-record-storage";
import type { AgentChatMessage } from "../types/agent-orchestrator";
import { compactText } from "./compact-text";

/**
 * A reply in the transcript, or a task artifact, that a citation points to. Reply IDs come from the
 * runtime, so they stay the same live and after a history reload. A plan is a task artifact. Saved
 * citations and the citations block of a sent message both use this schema.
 */
export const chatCitationSourceSchema = z.discriminatedUnion("kind", [
  z.strictObject({
    kind: z.literal("reply"),
    /** The runtime message ID of the reply. */
    messageId: nonEmptyStringSchema,
    /** The index of the row among the reply rows of that runtime message. */
    textIndex: z.number().int().nonnegative(),
  }),
  z.strictObject({
    kind: z.literal("artifact"),
    taskId: nonEmptyStringSchema,
    /** `workflow:<taskId>:<code>` for a workflow artifact, or the free artifact ID. */
    artifactId: nonEmptyStringSchema,
    /** The workflow or free artifact code. */
    code: nonEmptyStringSchema,
    /** The artifact name when the user cited it, so the citation reads well without it. */
    name: nonEmptyStringSchema,
  }),
]);

export type ChatCitationSource = z.infer<typeof chatCitationSourceSchema>;

/** True for the source of a workflow artifact, such as the spec, and false for a free artifact. */
export const isWorkflowArtifactSource = (
  source: Extract<ChatCitationSource, { kind: "artifact" }>,
): boolean => source.artifactId === `workflow:${source.taskId}:${source.code}`;

/** True when two sources point at the same reply row or artifact. */
export const isSameCitationSource = (a: ChatCitationSource, b: ChatCitationSource): boolean => {
  switch (a.kind) {
    case "reply":
      return b.kind === "reply" && a.messageId === b.messageId && a.textIndex === b.textIndex;
    case "artifact":
      return b.kind === "artifact" && a.artifactId === b.artifactId;
  }
};

const isReplyRow = (message: AgentChatMessage): boolean =>
  message.role === "assistant" &&
  (message.meta === undefined || message.meta.kind === "assistant") &&
  message.content.trim().length > 0;

const runtimeMessageId = (message: AgentChatMessage): string =>
  (message.meta?.kind === "assistant" ? message.meta.sourceMessageId : undefined) ?? message.id;

/** The reply rows of one runtime message, in transcript order. */
function* replyRowsOf(
  messages: readonly AgentChatMessage[],
  messageId: string,
): Generator<AgentChatMessage> {
  for (const message of messages) {
    if (isReplyRow(message) && runtimeMessageId(message) === messageId) yield message;
  }
}

/** A finished assistant reply that the user can cite. */
export const isCitableReply = (message: AgentChatMessage, streaming: boolean): boolean =>
  !streaming && isReplyRow(message);

/**
 * True when the source is a reply of the runtime message of this transcript row. A long reply has
 * one row for each text of its runtime message, so the passage can be in another row.
 */
export const isCitationOfReply = (source: ChatCitationSource, message: AgentChatMessage): boolean =>
  source.kind === "reply" && source.messageId === runtimeMessageId(message);

/** The citation source of a transcript row, or null when the row is no reply. */
export const readCitationSource = (
  messages: readonly AgentChatMessage[],
  message: AgentChatMessage,
): ChatCitationSource | null => {
  if (!isReplyRow(message)) return null;
  const messageId = runtimeMessageId(message);
  let textIndex = 0;
  for (const row of replyRowsOf(messages, messageId)) {
    if (row.id === message.id) return { kind: "reply", messageId, textIndex };
    textIndex += 1;
  }
  return null;
};

/** The citation source of each reply row of a transcript, by its message ID, in one pass. */
export const readCitationSources = (
  messages: readonly AgentChatMessage[],
): ReadonlyMap<string, ChatCitationSource> => {
  const sources = new Map<string, ChatCitationSource>();
  const textCounts = new Map<string, number>();
  for (const message of messages) {
    if (!isReplyRow(message)) continue;
    const messageId = runtimeMessageId(message);
    const textIndex = textCounts.get(messageId) ?? 0;
    textCounts.set(messageId, textIndex + 1);
    sources.set(message.id, { kind: "reply", messageId, textIndex });
  }
  return sources;
};

/**
 * The transcript row of a citation source, or null when the transcript does not have it. An
 * artifact is never a transcript row.
 */
export const findCitationSourceMessage = (
  messages: readonly AgentChatMessage[],
  source: ChatCitationSource,
): AgentChatMessage | null => {
  if (source.kind === "artifact") return null;
  let textIndex = 0;
  for (const row of replyRowsOf(messages, source.messageId)) {
    if (textIndex === source.textIndex) return row;
    textIndex += 1;
  }
  return null;
};

/** The short name of the source of a citation, for its quote. */
export const citationSourceLabel = (source: ChatCitationSource): string => {
  switch (source.kind) {
    case "reply":
      return "Agent message";
    case "artifact":
      return source.name;
  }
};

/** The quote as the user selected it, and the count of its earlier matches in its source. */
export type ChatCitationSelector = { quote: string; occurrence: number };

/** The text of a citation chip: the comment, or the quote on one line when the comment is empty. */
export const citationChipText = (citation: {
  comment: string;
  selector: ChatCitationSelector;
}): string => citation.comment.trim() || citation.selector.quote.replace(/\s+/g, " ").trim();

const matchStarts = (text: string, quote: string): number[] => {
  const starts: number[] = [];
  if (quote.length === 0) return starts;
  for (let index = text.indexOf(quote); index >= 0; index = text.indexOf(quote, index + 1)) {
    starts.push(index);
  }
  return starts;
};

/**
 * The selector of the text from `start` to `end` in the citation text of a source. Null when the
 * selection has only whitespace.
 */
export const createCitationSelector = (
  sourceText: string,
  start: number,
  end: number,
): ChatCitationSelector | null => {
  const selected = sourceText.slice(start, end);
  const quote = selected.trim();
  if (quote.length === 0) return null;
  const quoteStart = start + selected.search(/\S/);
  const source = compactText(sourceText);
  const compactStart = source.offsets.findIndex((offset) => offset >= quoteStart);
  const occurrence = matchStarts(source.text, compactText(quote).text).filter(
    (matchStart) => matchStart < compactStart,
  ).length;
  return { quote, occurrence };
};

/** The range of the selected occurrence in the citation text, or null when the text lacks it. */
export const resolveCitationSelector = (
  sourceText: string,
  selector: ChatCitationSelector,
): { start: number; end: number } | null => {
  const source = compactText(sourceText);
  const quote = compactText(selector.quote).text;
  const matchStart = matchStarts(source.text, quote)[selector.occurrence];
  if (matchStart === undefined) return null;
  return {
    start: source.offsets[matchStart]!,
    end: source.offsets[matchStart + quote.length - 1]! + 1,
  };
};
