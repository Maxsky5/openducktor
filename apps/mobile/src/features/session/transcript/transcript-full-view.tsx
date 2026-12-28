import { type ListRenderItem } from "@shopify/flash-list";
import { FlashList } from "@/ui/flash-list";
import type { ReactElement } from "react";
import { CodeLines } from "@/features/files/file-viewer";
import { InPlaceSheet } from "@/ui/in-place-sheet";
import { CodeHeader } from "@/rich-content/code/code-block";
import type { DiffRow } from "@/rich-content/diff/diff-row-model";
import { diffRowType } from "@/rich-content/diff/diff-row-model";
import { DiffRowView } from "@/rich-content/diff/diff-rows";
import type { TranscriptFullView } from "./transcript-rows-context";

/**
 * The full diff or file text of a file edit in a sheet over the transcript. The list renders it
 * beside its rows, so the sheet stays open while new content scrolls the row away. The details of
 * a call open on the tool call screen instead.
 */
export function TranscriptFullViewSheet({
  view,
  onClose,
}: {
  view: TranscriptFullView;
  onClose: () => void;
}): ReactElement | null {
  if (view.kind === "tool" || view.kind === "html_preview") return null;
  return (
    <InPlaceSheet visible title={view.title} onClose={onClose} scrolls={false}>
      {view.kind === "diff" ? (
        <FlashList
          data={view.rows}
          renderItem={renderDiffRow}
          keyExtractor={diffRowKey}
          getItemType={diffRowType}
        />
      ) : (
        <>
          <CodeHeader code={view.code} language={view.language} />
          <CodeLines path={view.title} contents={view.code} />
        </>
      )}
    </InPlaceSheet>
  );
}

const renderDiffRow: ListRenderItem<DiffRow> = ({ item }) => <DiffRowView row={item} />;
const diffRowKey = (row: DiffRow): string => row.key;
