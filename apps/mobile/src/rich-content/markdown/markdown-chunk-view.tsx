import { memo, type ReactElement } from "react";
import { View, type ViewStyle } from "react-native";
import type { CitationRange } from "./citation-text";
import type { MarkdownChunkRow } from "./markdown-chunks";
import { readMarkdownChunk } from "./markdown-document";
import { markdownBlockGap } from "./markdown-spacing";
import { MarkdownBlocks } from "./markdown-view";

/** Parse a list row with the same spacing it would have in the whole document. */
export const MarkdownChunkView = memo(function MarkdownChunkView({
  row,
  revision,
  selectable,
  styleForGap,
  highlight = null,
}: {
  row: MarkdownChunkRow;
  revision: string;
  selectable: boolean;
  styleForGap: (gap: number) => ViewStyle;
  /** The range of a cited passage in the citation text of this chunk, or null. */
  highlight?: CitationRange | null;
}): ReactElement {
  const document = readMarkdownChunk(row.chunk, revision, row.hasFollowingBlocks);
  const before = row.previous && readMarkdownChunk(row.previous, revision, true).blocks.at(-1);
  const first = document.blocks[0];
  const gap = first ? markdownBlockGap(before, first, "document") : 0;
  return (
    <View style={styleForGap(gap)}>
      <MarkdownBlocks document={document} selectable={selectable} highlight={highlight} />
    </View>
  );
});
