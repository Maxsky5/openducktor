/**
 * Citations in the transcript: the citation text of a reply, the Cite request of a reply row, and
 * the place and mark of a cited passage that the user opens from a sent message. This module has
 * no React Native import, so tests run it under Bun.
 */
import {
  type ChatCitationSelector,
  type ChatCitationSource,
  findCitationSourceMessage,
  isSameCitationSource,
  readCitationSource,
  readCitationSources,
  resolveCitationSelector,
} from "@openducktor/frontend-core/citations/chat-citations";
import type { ChatCitation } from "@openducktor/frontend-core/citations/chat-citation-store";
import type { AgentChatTranscriptRow } from "@openducktor/frontend-core/sessions/transcript/agent-chat-transcript-model";
import type { AgentChatMessage } from "@openducktor/frontend-core/types/agent-orchestrator";
import {
  type CitationRange,
  documentCitationText,
  joinCitationTexts,
  locatePassage,
} from "@/rich-content/markdown/citation-text";
import { readMarkdownDocument } from "@/rich-content/markdown/markdown-document";
import {
  type MessagePartItem,
  messagePartRevision,
  messageParts,
} from "../transcript/transcript-message-parts";
import type { PresentToolCall } from "../transcript/transcript-row-type";
import { type CiteRequest, markdownCiteRequest } from "./cite-request";

type MessageRow = Extract<AgentChatTranscriptRow, { kind: "message" }>;

/** A cited passage that the transcript marks. Only one passage has a mark at a time. */
export type CitationMark = {
  /** The transcript message of the source row. */
  readonly messageId: string;
  readonly selector: ChatCitationSelector;
  /** The comment of the citation, which the source row shows with the mark, or "". */
  readonly comment: string;
} & (
  | {
      /** A reply that shows whole, with the range of the passage in its citation text. */
      readonly kind: "reply";
      readonly range: CitationRange;
    }
  | {
      /** A long reply that shows as parts. */
      readonly kind: "parts";
      /** The range in each part that holds a part of the passage, by part key. */
      readonly ranges: ReadonlyMap<string, CitationRange>;
      /** The part where the passage starts. */
      readonly startPartKey: string;
    }
);

/** How to show a cited passage, or why the transcript cannot show it. */
export type CitationOpening =
  | { readonly kind: "unavailable" }
  | {
      readonly kind: "open";
      /** The index of the source row in the transcript rows. */
      readonly rowIndex: number;
      readonly mark: CitationMark;
    };

const messageLists = new WeakMap<readonly AgentChatTranscriptRow[], AgentChatMessage[]>();

/** The messages of the transcript rows, in order. Each rows array reads them once. */
const transcriptMessages = (rows: readonly AgentChatTranscriptRow[]): AgentChatMessage[] => {
  let messages = messageLists.get(rows);
  if (messages === undefined) {
    messages = rows.flatMap((row) => (row.kind === "message" ? [row.message] : []));
    messageLists.set(rows, messages);
  }
  return messages;
};

const sourceMaps = new WeakMap<
  readonly AgentChatTranscriptRow[],
  ReadonlyMap<string, ChatCitationSource>
>();

/**
 * The citation source of a reply row, by its message ID, or null for a row that is no reply. Each
 * rows array reads the sources of all its rows once.
 */
export const replyRowSource = (
  rows: readonly AgentChatTranscriptRow[],
  messageId: string,
): ChatCitationSource | null => {
  let sources = sourceMaps.get(rows);
  if (sources === undefined) {
    sources = readCitationSources(transcriptMessages(rows));
    sourceMaps.set(rows, sources);
  }
  return sources.get(messageId) ?? null;
};

/** The citation text of Markdown, from the parse that its rows render. */
const markdownCitationText = (markdown: string, revision: string): string =>
  documentCitationText(readMarkdownDocument(markdown, revision)).text;

/** The range of a cited passage in the citation text of a reply row, or null without it. */
export const replyPassageRange = (
  message: AgentChatMessage,
  selector: ChatCitationSelector,
): CitationRange | null =>
  resolveCitationSelector(markdownCitationText(message.content, message.id), selector);

/**
 * The first pending citation of a passage of a reply row, or null when the row has none. A runtime
 * message can have more than one reply row, so the citation must have the source of this row. It
 * gives the citation object of the list, so a store selector keeps its result.
 */
export const pendingReplyCitation = <Citation extends Pick<ChatCitation, "source" | "selector">>(
  message: AgentChatMessage,
  source: ChatCitationSource | null,
  citations: readonly Citation[],
): Citation | null =>
  source === null
    ? null
    : (citations.find(
        (citation) =>
          isSameCitationSource(citation.source, source) &&
          replyPassageRange(message, citation.selector) !== null,
      ) ?? null);

/** The citation texts of the parts of a long reply row, by part key, in part order. */
export type ReplyPartTexts = readonly { readonly key: string; readonly text: string }[];

const partTextLists = new WeakMap<readonly MessagePartItem[], ReplyPartTexts>();

/**
 * The citation texts of the parts of a long reply row, or null for a reply that shows whole. Each
 * part parses its own chunk, so each has its own citation text. Each parts array reads them once.
 */
const replyPartTexts = (
  row: MessageRow,
  presentToolCall: PresentToolCall,
): ReplyPartTexts | null => {
  const parts = messageParts(row, presentToolCall);
  if (parts === null) return null;
  let texts = partTextLists.get(parts);
  if (texts === undefined) {
    texts = parts.map((part) => ({
      key: part.key,
      text: markdownCitationText(part.chunk.text, messagePartRevision(part.messageId, part.chunk)),
    }));
    partTextLists.set(parts, texts);
  }
  return texts;
};

const findMessageRow = (
  rows: readonly AgentChatTranscriptRow[],
  messageId: string,
): { row: MessageRow; rowIndex: number } | null => {
  const rowIndex = rows.findIndex((row) => row.kind === "message" && row.message.id === messageId);
  const row = rows[rowIndex];
  return row?.kind === "message" ? { row, rowIndex } : null;
};

/** The citation texts of the parts of a reply row, or null for a reply that shows whole. */
export const replyRowPartTexts = (
  rows: readonly AgentChatTranscriptRow[],
  messageId: string,
  presentToolCall: PresentToolCall,
): ReplyPartTexts | null => {
  const found = findMessageRow(rows, messageId);
  return found === null ? null : replyPartTexts(found.row, presentToolCall);
};

/**
 * A pending comment on a passage of a long reply row, and the range of the passage in each part
 * that holds a piece of it, by part key.
 */
export type PendingPartsComment<Citation> = {
  readonly citation: Citation;
  readonly ranges: ReadonlyMap<string, CitationRange>;
};

const partsComments = new WeakMap<
  object,
  { parts: ReplyPartTexts; comment: PendingPartsComment<unknown> | null }
>();

/** The pending comment of `citation` in `parts`. Each citation reads one parts array once. */
const partsComment = <Citation extends Pick<ChatCitation, "selector">>(
  citation: Citation,
  parts: ReplyPartTexts,
): PendingPartsComment<Citation> | null => {
  const known = partsComments.get(citation);
  if (known?.parts === parts) {
    // SAFETY: the cache key is the citation, and the comment of its entry holds this same citation.
    return known.comment as PendingPartsComment<Citation> | null;
  }
  const located = locatePassage(parts, citation.selector);
  const comment = located === null ? null : { citation, ranges: located.ranges };
  partsComments.set(citation, { parts, comment });
  return comment;
};

/**
 * The first pending comment on a passage of a long reply row, as `pendingReplyCitation` finds it
 * for a reply that shows whole, or null. `readParts` gives the part texts of the row, and runs only
 * when a citation has the source of the row. The same citation and parts give the same object, so
 * a store selector keeps its result.
 */
export const pendingReplyPartsComment = <
  Citation extends Pick<ChatCitation, "source" | "selector">,
>(
  source: ChatCitationSource | null,
  citations: readonly Citation[],
  readParts: () => ReplyPartTexts | null,
): PendingPartsComment<Citation> | null => {
  if (source === null) return null;
  let parts: ReplyPartTexts | null | undefined;
  for (const citation of citations) {
    if (!isSameCitationSource(citation.source, source)) continue;
    parts ??= readParts();
    if (parts === null) return null;
    const comment = partsComment(citation, parts);
    if (comment !== null) return comment;
  }
  return null;
};

/** The Cite request of a reply row, or null when the rows have no reply with this message ID. */
export const replyCiteRequest = (
  rows: readonly AgentChatTranscriptRow[],
  messageId: string,
  presentToolCall: PresentToolCall,
): CiteRequest | null => {
  const found = findMessageRow(rows, messageId);
  if (found === null) return null;
  const source = readCitationSource(transcriptMessages(rows), found.row.message);
  if (source?.kind !== "reply") return null;
  const { message } = found.row;
  // A long reply that shows as parts joins the texts of its parts.
  const parts = replyPartTexts(found.row, presentToolCall);
  const text =
    parts === null
      ? markdownCitationText(message.content, message.id)
      : joinCitationTexts(parts.map((part) => part.text));
  return markdownCiteRequest(source, message.content, text);
};

const UNAVAILABLE: CitationOpening = { kind: "unavailable" };

/**
 * Where a cited passage is in the transcript rows, and its mark. A plan that compact history cut
 * opens first, and its row resolves the passage when the full plan arrives.
 */
export const openCitation = (
  rows: readonly AgentChatTranscriptRow[],
  citation: { source: ChatCitationSource; selector: ChatCitationSelector; comment?: string },
  presentToolCall: PresentToolCall,
): CitationOpening => {
  const { source, selector } = citation;
  const comment = citation.comment?.trim() ?? "";
  const message = findCitationSourceMessage(transcriptMessages(rows), source);
  const found = message === null ? null : findMessageRow(rows, message.id);
  if (found === null) return UNAVAILABLE;
  const { row, rowIndex } = found;
  const messageId = row.message.id;
  const parts = replyPartTexts(row, presentToolCall);
  if (parts === null) {
    const range = resolveCitationSelector(
      markdownCitationText(row.message.content, messageId),
      selector,
    );
    if (range === null) return UNAVAILABLE;
    return { kind: "open", rowIndex, mark: { kind: "reply", messageId, selector, comment, range } };
  }
  const located = locatePassage(parts, selector);
  if (located === null) return UNAVAILABLE;
  return {
    kind: "open",
    rowIndex,
    mark: {
      kind: "parts",
      messageId,
      selector,
      comment,
      ranges: located.ranges,
      startPartKey: located.startKey,
    },
  };
};
