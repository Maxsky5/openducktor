import type { MarkdownChunk } from "@/rich-content/markdown/markdown-chunks";
import type { MarkdownBlock, MarkdownDefinitions } from "@/rich-content/markdown/markdown-view";
import type { TaskImageContext } from "@/rich-content/markdown/markdown-view";

/** The documents that the host stores and the view reads again on Retry. */
export type HostDocumentKey = string;

type DocumentSourceInfo = {
  key: string;
  title: string;
  empty: string;
  /** The document exists on the host, as the task summary reports. */
  exists: boolean;
  imageContext: TaskImageContext | null;
};

export type DocumentSource = DocumentSourceInfo & {
  blocks: readonly MarkdownBlock[];
  definitions: MarkdownDefinitions;
};

export type ChunkedDocumentSource = DocumentSourceInfo & {
  chunks: readonly MarkdownChunk[];
  revision: string;
};

type DocumentContentRow = {
  key: string;
  imageContext: TaskImageContext | null;
  /** The content touches the top or bottom of the description card. */
  first: boolean;
  last: boolean;
};

export type DocumentRow =
  | { kind: "doc_header"; key: string; title: string }
  /** The line of a document without content. */
  | { kind: "doc_state"; key: string; message: string }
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
 * content, or one line when it has none. A long description that can split parses as its rows
 * come into view.
 */
export const buildDocumentRows = (
  sources: readonly (DocumentSource | ChunkedDocumentSource)[],
): DocumentRow[] =>
  sources.flatMap((source): DocumentRow[] => {
    const header: DocumentRow = {
      kind: "doc_header",
      key: `${source.key}:header`,
      title: source.title,
    };
    const empty: DocumentRow = {
      kind: "doc_state",
      key: `${source.key}:state`,
      message: source.empty,
    };
    if (!source.exists) return [header, empty];
    if ("chunks" in source) {
      const lastIndex = source.chunks.length - 1;
      return [
        header,
        ...source.chunks.map((chunk, index): DocumentRow => ({
          kind: "doc_chunk",
          key: `${source.key}:chunk:${chunk.start}`,
          chunk,
          revision: source.revision,
          imageContext: source.imageContext,
          first: index === 0,
          last: index === lastIndex,
        })),
      ];
    }
    if (source.blocks.length === 0) return [header, empty];
    const lastIndex = source.blocks.length - 1;
    return [
      header,
      ...source.blocks.map((block, index): DocumentRow => ({
        kind: "doc_block",
        key: `${source.key}:${block.key}`,
        block,
        definitions: source.definitions,
        imageContext: source.imageContext,
        first: index === 0,
        last: index === lastIndex,
      })),
    ];
  });
