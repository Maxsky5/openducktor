import type { FileEditData } from "@openducktor/frontend-core/sessions/messages/file-edit-tool";
import { languageForFilePath } from "@/rich-content/code/highlight";
import {
  buildDiffRows,
  buildFileDiffRows,
  buildReplacementDiffRows,
  type DiffRow,
} from "@/rich-content/diff/diff-row-model";
import type { TranscriptFullView } from "../transcript-rows-context";
import { previewLines, truncateForDisplay } from "../transcript-text";

/**
 * What an open file edit card shows, as the desktop `AgentChatFileEditCard`: diff rows for a
 * diff or an edit fragment, or the text of a new file or a write input. `label` names a body
 * that is not an applied change yet.
 */
export type FileEditBody =
  | { kind: "diff"; label: string | null; rows: readonly DiffRow[] }
  | { kind: "content"; label: string | null; content: string };

/** The body of an open card, or null for a card that has only a path. */
export const fileEditBody = (data: FileEditData): FileEditBody | null => {
  switch (data.kind) {
    case "diff":
      return {
        kind: "diff",
        label: null,
        rows: buildFileDiffRows(data.diff, data.filePath) ?? buildDiffRows(data.diff),
      };
    case "replacement":
      return {
        kind: "diff",
        label: "Edit fragment",
        rows: buildReplacementDiffRows(data.oldContent, data.newContent, data.filePath),
      };
    case "content":
      return { kind: "content", label: null, content: data.content };
    case "write-input":
      return { kind: "content", label: "Write input", content: data.content };
    case "path":
      return null;
  }
};

/** The start of a new file that its card shows, and the whole file that its sheet shows. */
export type NewFileView = {
  preview: string;
  hiddenLines: number;
  /** False when the card leaves out a part of the file. */
  complete: boolean;
  fullView: Extract<TranscriptFullView, { kind: "content" }>;
};

export const newFileView = (filePath: string, content: string): NewFileView => {
  const { preview, hiddenLines } = previewLines(content);
  const shown = truncateForDisplay(preview);
  return {
    preview: shown.text,
    hiddenLines,
    complete: hiddenLines === 0 && !shown.truncated,
    fullView: {
      kind: "content",
      title: filePath,
      code: content,
      language: languageForFilePath(filePath),
    },
  };
};
