import { type MarkdownChunkRow, markdownChunkRows } from "@/rich-content/markdown/markdown-chunks";
import {
  readMarkdownChunk,
  readMarkdownDocument,
  splitCompleteMarkdown,
} from "@/rich-content/markdown/markdown-document";
import { markdownBlockGap } from "@/rich-content/markdown/markdown-spacing";
import type { MarkdownBlock, MarkdownDefinitions } from "@/rich-content/markdown/markdown-view";
import type { Tone } from "@/theme/tokens";
import type { DocumentSource } from "./document-rows";

export type WorkflowDocumentSource = Omit<
  DocumentSource,
  "blocks" | "definitions" | "imageContext"
> & {
  /** Null until the host has loaded the document. */
  markdown: string | null;
  revision: string;
  updatedAt: string | null;
  isLoading: boolean;
  error: string | null;
  /** A badge next to the title, such as the QA verdict. */
  badge: { label: string; tone: Tone } | null;
};

const MONTHS = [
  "Jan",
  "Feb",
  "Mar",
  "Apr",
  "May",
  "Jun",
  "Jul",
  "Aug",
  "Sep",
  "Oct",
  "Nov",
  "Dec",
] as const;

const twoDigits = (value: number): string => String(value).padStart(2, "0");

/**
 * The desktop date of a document change in local time, such as "Sep 19, 04:59 PM", or null
 * without one. The text does not come from `Intl`, because each JavaScript engine joins the
 * date parts in its own way.
 */
export const formatDocumentUpdatedAt = (iso: string | null): string | null => {
  if (!iso) return null;
  const value = new Date(iso);
  if (Number.isNaN(value.getTime())) return null;
  const hours = value.getHours();
  const time = `${twoDigits(hours % 12 === 0 ? 12 : hours % 12)}:${twoDigits(value.getMinutes())}`;
  return `${MONTHS[value.getMonth()]} ${twoDigits(value.getDate())}, ${time} ${hours < 12 ? "AM" : "PM"}`;
};

/** One Markdown block of a document, with the space above it. */
export type DocumentBlockRow = {
  key: string;
  block: MarkdownBlock;
  definitions: MarkdownDefinitions;
  /** The collapsed desktop margin between this block and the block above it. */
  gap: number;
};

/** What the body of the Documents view shows for the selected document. */
export type DocumentPanelState =
  | { kind: "loading" }
  | { kind: "error"; message: string }
  | { kind: "empty" }
  | {
      kind: "ready";
      rows: DocumentBlockRow[];
      /** The Markdown of the document for Copy, one blank line between top-level blocks. */
      markdown: string;
    }
  | { kind: "chunked"; rows: MarkdownChunkRow[]; revision: string };

export type ReadableDocument = Extract<DocumentPanelState, { kind: "ready" | "chunked" }>;

/** Parse the selected document when it is ready to show. */
export const documentPanelState = (source: WorkflowDocumentSource): DocumentPanelState => {
  if (source.error) return { kind: "error", message: source.error };
  if (!source.exists) return { kind: "empty" };
  if (source.markdown === null || source.isLoading) return { kind: "loading" };
  const chunks = splitCompleteMarkdown(source.markdown, source.revision);
  if (chunks.length > 1) {
    return { kind: "chunked", rows: markdownChunkRows(chunks), revision: source.revision };
  }
  const { blocks, definitions } = readMarkdownDocument(source.markdown, source.revision);
  if (blocks.length === 0) return { kind: "empty" };
  return {
    kind: "ready",
    rows: blocks.map((block, index) => ({
      key: `${source.key}:${block.key}`,
      block,
      definitions,
      gap: markdownBlockGap(blocks[index - 1], block, "document"),
    })),
    markdown: blocks.map((block) => block.source).join("\n\n"),
  };
};

const COPY_PARSE_BUDGET_MS = 4;

/** Copy the same Markdown blocks as a full parse, with time for input between batches. */
export async function documentCopyText(
  document: ReadableDocument,
  signal: AbortSignal,
): Promise<string> {
  if (document.kind === "ready") return document.markdown;
  const blockSources: string[] = [];
  let until = 0;
  for (const { chunk, hasFollowingBlocks } of document.rows) {
    if (Date.now() >= until) {
      await new Promise<void>((resolve) => requestAnimationFrame(() => resolve()));
      signal.throwIfAborted();
      until = Date.now() + COPY_PARSE_BUDGET_MS;
    }
    const parsed = readMarkdownChunk(chunk, document.revision, hasFollowingBlocks);
    for (const block of parsed.blocks) blockSources.push(block.source);
  }
  return blockSources.join("\n\n");
}

export const documentMenuItems = (
  sources: ReadonlyMap<string, WorkflowDocumentSource>,
  selected: string,
) =>
  Array.from(sources.values(), (source) => ({
    id: source.key,
    title: source.title,
    detail: formatDocumentUpdatedAt(source.updatedAt) ?? "Not set",
    checked: source.key === selected,
  }));
