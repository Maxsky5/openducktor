import { classifyAttachment } from "@openducktor/frontend-core/drafts/agent-chat-attachments";
import {
  convertPastedSessionLinks,
  SESSION_LINK_CHECK_FAILED_TITLE,
  sessionLinkCheckFailedDescription,
} from "@openducktor/frontend-core/drafts/session-link-paste";
import type { SessionMentionSource } from "@openducktor/frontend-core/sessions/composer/session-mentions";
import { sessionChipDisplayOf } from "@openducktor/frontend-core/sessions/session-directory-presentation";
import type { Editor } from "@tiptap/core";
import type { Slice } from "@tiptap/pm/model";
import type { EditorProps, EditorView } from "@tiptap/pm/view";
import { useMemo } from "react";
import { toast } from "sonner";
import { useStableCallback } from "@/lib/use-stable-callback";
import {
  dispatchUndoStep,
  mapChips,
  selectPosition,
  sliceToText,
  textToSlice,
} from "./composer-document";
import type { ShownDraft } from "./use-shown-draft";

const isImageFile = (file: File, mime?: string): boolean =>
  classifyAttachment({ name: file.name, mime: mime || file.type }) === "image";

/** The images of a paste. Some browsers give them only as items, and others only as files. */
const readPastedImages = (clipboardData: DataTransfer): File[] => {
  const itemFiles = Array.from(clipboardData.items).flatMap((item) => {
    const file = item.getAsFile();
    return file && isImageFile(file, item.type) ? [file] : [];
  });
  return itemFiles.length > 0
    ? itemFiles
    : Array.from(clipboardData.files).filter((file) => isImageFile(file));
};

/** The IDs of a draft are unique, so a dropped copy of a chip gets its own. */
const withNewChipIds = (slice: Slice): Slice =>
  mapChips(slice, (segment) => ({ ...segment, id: crypto.randomUUID() }));

/** What goes in and out of the editor by copy, paste, and drop. Only plain text and images go in. */
export const useComposerClipboard = ({
  editor,
  shown,
  closeMenu,
  onAddFiles,
  mentions: { resolvePastedText, chipDisplays },
}: {
  editor: Editor;
  shown: ShownDraft;
  closeMenu: () => void;
  onAddFiles: (files: File[]) => void;
  mentions: SessionMentionSource;
}): EditorProps => {
  /**
   * Turns the session links of text that the user just pasted into the chips that the host
   * confirms. The text is already in the draft, so a send during the check sends it as text.
   */
  const convertPastedText = (text: string): void => {
    const caretAtPaste = shown.readCaret();
    if (!caretAtPaste || !resolvePastedText) return;
    const pastedIn = shown.readKey();
    void convertPastedSessionLinks({
      text,
      draftAtPaste: shown.read(),
      caretAtPaste,
      resolve: resolvePastedText,
      readCurrent: () => ({ draft: shown.read(), caret: shown.readCaret() }),
    }).then(
      (result) => {
        if (result && !editor.isDestroyed && shown.readKey() === pastedIn) shown.show(result);
      },
      (error) => {
        toast.error(SESSION_LINK_CHECK_FAILED_TITLE, {
          description: sessionLinkCheckFailedDescription(error),
        });
      },
    );
  };

  const insertText = (view: EditorView, text: string): void => {
    const normalized = text.replace(/\r\n?/g, "\n");
    const { schema, tr } = view.state;
    dispatchUndoStep(view, tr.replaceSelection(textToSlice(schema, normalized)));
    convertPastedText(normalized);
  };

  const handlePaste = useStableCallback((view: EditorView, event: ClipboardEvent): boolean => {
    const { clipboardData } = event;
    if (!clipboardData) return false;
    const images = readPastedImages(clipboardData);
    if (images.length > 0) {
      closeMenu();
      onAddFiles(images);
    } else {
      const text = clipboardData.getData("text/plain");
      if (text) insertText(view, text);
    }
    return true;
  });
  /** Dropped files go to the chat around the editor, and dropped text goes in as plain text. */
  const handleDrop = useStableCallback((view: EditorView, event: DragEvent): boolean => {
    if (view.dragging || !event.dataTransfer) return false;
    const text = event.dataTransfer.types.includes("Files")
      ? ""
      : event.dataTransfer.getData("text/plain");
    const position = view.posAtCoords({ left: event.clientX, top: event.clientY })?.pos;
    if (text && position !== undefined) {
      view.dispatch(selectPosition(view.state.tr, position));
      insertText(view, text);
      view.focus();
    }
    return true;
  });
  /** A session chip shows the current title of its session, so a copy takes that title too. */
  const transformCopied = useStableCallback((slice: Slice): Slice =>
    mapChips(slice, (segment) =>
      segment.kind === "session_mention"
        ? { ...segment, label: sessionChipDisplayOf(segment, chipDisplays).label }
        : segment,
    ),
  );

  return useMemo(
    () => ({
      handlePaste,
      handleDrop,
      transformCopied,
      transformPasted: withNewChipIds,
      clipboardTextSerializer: sliceToText,
    }),
    [handleDrop, handlePaste, transformCopied],
  );
};
