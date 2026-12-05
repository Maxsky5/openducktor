import type { MarkdownChunk } from "@/rich-content/markdown/markdown-chunks";
import type { MarkdownBlock, MarkdownDefinitions } from "@/rich-content/markdown/markdown-view";
import type { TaskImageContext } from "@/rich-content/markdown/markdown-view";
import type { Tone } from "@/ui/tones";

type TaskDocumentKey = string;
/** The documents that the host stores and the view reads again on Retry. */
export type HostDocumentKey = string;

type DocumentSourceInfo = {
  key: TaskDocumentKey;
  title: string;
  empty: string;
  updatedAt: string | null;
  /** The document exists on the host, as the task summary reports. */
  exists: boolean;
  isLoading: boolean;
  error: string | null;
  imageContext: TaskImageContext | null;
  /** A badge next to the title, such as the QA verdict. */
  badge: { label: string; tone: Tone } | null;
};

/** One document as the rows need it. `blocks` is null while its text is not loaded. */
export type DocumentSource = DocumentSourceInfo & {
  blocks: readonly MarkdownBlock[] | null;
  definitions: MarkdownDefinitions;
};

export type ChunkedDocumentSource = DocumentSourceInfo & {
  chunks: readonly MarkdownChunk[];
  revision: string;
};

type DocumentContentRow = {
  key: string;
  document: TaskDocumentKey;
  imageContext: TaskImageContext | null;
  /** The content touches the top or bottom of the description card. */
  first: boolean;
  last: boolean;
};

export type DocumentRow =
  | {
      kind: "doc_header";
      key: string;
      document: TaskDocumentKey;
      title: string;
      updatedAt: string | null;
      badge: DocumentSource["badge"];
    }
  | {
      kind: "doc_state";
      key: string;
      document: TaskDocumentKey;
      title: string;
      /** `empty` and `loading` are normal states; `error` offers Retry for host documents. */
      state: "empty" | "loading" | "error";
      message: string;
    }
  | (DocumentContentRow & {
      kind: "doc_block";
      block: MarkdownBlock;
      definitions: MarkdownDefinitions;
    })
  | (DocumentContentRow & {
      kind: "doc_chunk";
      chunk: MarkdownChunk;
      revision: string;
    });

/**
 * The list rows of task documents: a header for each document, then its top-level Markdown
 * content or one state row. A long description that can split parses as its rows come into view.
 */
export const buildDocumentRows = (
  sources: readonly (DocumentSource | ChunkedDocumentSource)[],
): DocumentRow[] =>
  sources.flatMap((source): DocumentRow[] => {
    const header: DocumentRow = {
      kind: "doc_header",
      key: `${source.key}:header`,
      document: source.key,
      title: source.title,
      updatedAt: source.updatedAt,
      badge: source.badge,
    };
    const state = (kind: "empty" | "loading" | "error", message: string): DocumentRow => ({
      kind: "doc_state",
      key: `${source.key}:state`,
      document: source.key,
      title: source.title,
      state: kind,
      message,
    });
    if (source.error) return [header, state("error", source.error)];
    if (!source.exists) return [header, state("empty", source.empty)];
    if (source.isLoading) {
      return [header, state("loading", `Loading the ${source.title.toLowerCase()}.`)];
    }
    if ("chunks" in source) {
      const lastIndex = source.chunks.length - 1;
      return [
        header,
        ...source.chunks.map((chunk, index): DocumentRow => ({
          kind: "doc_chunk",
          key: `${source.key}:chunk:${chunk.start}`,
          document: source.key,
          chunk,
          revision: source.revision,
          imageContext: source.imageContext,
          first: index === 0,
          last: index === lastIndex,
        })),
      ];
    }
    if (source.blocks === null) {
      return [header, state("loading", `Loading the ${source.title.toLowerCase()}.`)];
    }
    if (source.blocks.length === 0) return [header, state("empty", source.empty)];
    const lastIndex = source.blocks.length - 1;
    return [
      header,
      ...source.blocks.map((block, index): DocumentRow => ({
        kind: "doc_block",
        key: `${source.key}:${block.key}`,
        document: source.key,
        block,
        definitions: source.definitions,
        imageContext: source.imageContext,
        first: index === 0,
        last: index === lastIndex,
      })),
    ];
  });
