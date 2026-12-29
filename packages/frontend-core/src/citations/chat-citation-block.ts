import { z } from "zod";
import {
  type ChatCitationSelector,
  type ChatCitationSource,
  chatCitationSourceSchema,
} from "./chat-citations";
import { markdownCitationText } from "./markdown-citations";
import { parseJsonWith } from "@openducktor/contracts";

/** A citation as a sent message carries it. */
export type SentChatCitation = {
  source: ChatCitationSource;
  /** The quote is the citation text of `markdown`. */
  selector: ChatCitationSelector;
  /** The Markdown of the passage, cut from its source. */
  markdown: string;
  /** An empty string when the user wrote no comment. */
  comment: string;
};

/**
 * Version 1 of the block that a message carries after the user text. Runtime history keeps it, so
 * this reader must stay when a later version comes. Each content line has a prefix: `> ` for the
 * quote and `| ` for the comment. Structure lines never start with these prefixes, so content
 * cannot end the block and the format needs no escapes.
 */
const BLOCK_OPEN = '<cited_passages version="1">';
const BLOCK_CLOSE = "</cited_passages>";
const INTRO =
  'Lines that start with "> " quote Markdown from this conversation or its task artifacts. Lines that start with "| " are the user\'s comment on that quote.';
// Earlier version 1 messages predate artifact citations.
const REPLY_ONLY_INTRO =
  'Lines that start with "> " quote this conversation. Lines that start with "| " are the user\'s comment on that quote.';
const PASSAGE_CLOSE = "</passage>";
const REF_PREFIX = "ref: ";
const QUOTE_PREFIX = ">";
const COMMENT_PREFIX = "|";

const PASSAGE_OPEN = {
  reply: '<passage from="reply">',
  artifact: '<passage from="artifact">',
} as const;

const [replySourceSchema, artifactSourceSchema] = chatCitationSourceSchema.options;
const occurrenceSchema = z.number().int().nonnegative();

/**
 * The `ref:` line of each passage kind: the source without its kind, which the passage tag holds,
 * and the occurrence of the quote. The JSON keys follow the order of these schemas.
 */
const REF_SCHEMAS = {
  reply: replySourceSchema.omit({ kind: true }).extend({ occurrence: occurrenceSchema }),
  artifact: artifactSourceSchema.omit({ kind: true }).extend({ occurrence: occurrenceSchema }),
};
type CitationRef = z.infer<(typeof REF_SCHEMAS)[ChatCitationSource["kind"]]>;

// An empty line has no space after its prefix, so no line ends with a space.
const prefixLines = (prefix: string, text: string): string[] =>
  text.split("\n").map((line) => (line.length > 0 ? `${prefix} ${line}` : prefix));

const formatRef = (source: ChatCitationSource, occurrence: number): string =>
  JSON.stringify({ ...source, occurrence }, Object.keys(REF_SCHEMAS[source.kind].shape));

/** The block of the citations, or an empty string when there are none. */
export const formatCitationsBlock = (citations: readonly SentChatCitation[]): string => {
  if (citations.length === 0) return "";
  const passages = citations.map(({ source, selector, markdown, comment }) => {
    const trimmedComment = comment.trim();
    return [
      PASSAGE_OPEN[source.kind],
      `${REF_PREFIX}${formatRef(source, selector.occurrence)}`,
      ...prefixLines(QUOTE_PREFIX, markdown),
      ...(trimmedComment.length > 0 ? prefixLines(COMMENT_PREFIX, trimmedComment) : []),
      PASSAGE_CLOSE,
    ].join("\n");
  });
  return [BLOCK_OPEN, INTRO, "", ...passages, BLOCK_CLOSE].join("\n");
};

const readContentLine = (line: string, prefix: string): string | null => {
  if (line === prefix) return "";
  return line.startsWith(`${prefix} `) ? line.slice(prefix.length + 1) : null;
};

const readRef = (
  kind: ChatCitationSource["kind"],
  line: string,
): { source: ChatCitationSource; occurrence: number } | null => {
  if (!line.startsWith(REF_PREFIX)) return null;
  const ref = parseJsonWith<CitationRef>(REF_SCHEMAS[kind], line.slice(REF_PREFIX.length));
  if (!ref) return null;
  const { occurrence, ...fields } = ref;
  // SAFETY: The ref schema of `kind` is the source schema of `kind` without the kind field.
  return { source: { kind, ...fields } as ChatCitationSource, occurrence };
};

const readPassageKind = (line: string): ChatCitationSource["kind"] | null => {
  if (line === PASSAGE_OPEN.reply) return "reply";
  if (line === PASSAGE_OPEN.artifact) return "artifact";
  return null;
};

const readPassages = (lines: readonly string[]): SentChatCitation[] | null => {
  const citations: SentChatCitation[] = [];
  let index = 0;
  while (index < lines.length) {
    const kind = readPassageKind(lines[index]!);
    const ref = kind ? readRef(kind, lines[index + 1] ?? "") : null;
    if (!ref) return null;
    index += 2;
    const quote: string[] = [];
    const comment: string[] = [];
    for (; index < lines.length && lines[index] !== PASSAGE_CLOSE; index += 1) {
      const line = lines[index]!;
      const quoteLine = comment.length === 0 ? readContentLine(line, QUOTE_PREFIX) : null;
      if (quoteLine !== null) {
        quote.push(quoteLine);
        continue;
      }
      const commentLine = readContentLine(line, COMMENT_PREFIX);
      if (commentLine === null) return null;
      comment.push(commentLine);
    }
    const markdown = quote.join("\n");
    if (index >= lines.length) return null;
    const quoteText = markdownCitationText(markdown);
    if (quoteText.trim().length === 0) return null;
    citations.push({
      source: ref.source,
      selector: { quote: quoteText, occurrence: ref.occurrence },
      markdown,
      comment: comment.join("\n"),
    });
    index += 1;
  }
  return citations.length > 0 ? citations : null;
};

/**
 * The citations block of a sent message, or null when the text has no complete and valid block,
 * so the text shows as it is. `start` is the end of the text before the block without trailing
 * whitespace. Text can follow the block.
 */
export const readSentCitations = (
  text: string,
): { start: number; end: number; items: SentChatCitation[] } | null => {
  // The block comes after the user text and the review comments, so the last opening tag at the
  // start of a line starts it. Earlier text that names the tag cannot hide it.
  const lineStart = text.lastIndexOf(`\n${BLOCK_OPEN}\n`);
  let start: number;
  if (lineStart >= 0) start = lineStart + 1;
  else if (text.startsWith(`${BLOCK_OPEN}\n`)) start = 0;
  else return null;
  const closeIndex = text.indexOf(`\n${BLOCK_CLOSE}`, start);
  if (closeIndex < 0) return null;
  const end = closeIndex + 1 + BLOCK_CLOSE.length;
  const next = text[end];
  if (next !== undefined && next !== "\n" && next !== "\r") return null;
  const [intro, blank, ...lines] = text
    .slice(start + BLOCK_OPEN.length + 1, closeIndex)
    .split("\n");
  if ((intro !== INTRO && intro !== REPLY_ONLY_INTRO) || blank !== "") return null;
  const items = readPassages(lines);
  return items ? { start: text.slice(0, start).trimEnd().length, end, items } : null;
};
