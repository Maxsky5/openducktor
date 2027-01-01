import {
  appendAttachmentsToDraft,
  removeAttachmentFromDraft,
} from "@openducktor/frontend-core/drafts/agent-chat-composer-draft";
import { type RefObject, useCallback, useRef } from "react";
import { buildComposerAttachmentsFromFiles } from "./agent-chat-attachment-intake";
import type { ComposerDraft } from "./use-composer-draft";

export type ComposerAttachments = {
  inputRef: RefObject<HTMLInputElement | null>;
  /** The composer takes no files now. */
  isDisabled: boolean;
  addFiles: (files: File[]) => void;
  remove: (attachmentId: string) => void;
  openPicker: () => void;
};

/** Adds files to the draft and removes them. An empty `accept` means that no file type fits. */
export function useComposerAttachments({
  accept,
  isInputDisabled,
  draft: { latestRef, change },
}: {
  accept: string;
  isInputDisabled: boolean;
  draft: ComposerDraft;
}): ComposerAttachments {
  const inputRef = useRef<HTMLInputElement | null>(null);
  // A send clears the draft at once, so the user can write the next message while it runs.
  const isDisabled = !accept || isInputDisabled;
  const addFiles = useCallback(
    (files: File[]): void => {
      if (isDisabled) return;
      const attachments = buildComposerAttachmentsFromFiles(files);
      if (attachments.length > 0) change(appendAttachmentsToDraft(latestRef.current, attachments));
    },
    [change, isDisabled, latestRef],
  );
  const remove = useCallback(
    (attachmentId: string): void =>
      change(removeAttachmentFromDraft(latestRef.current, attachmentId)),
    [change, latestRef],
  );
  const openPicker = useCallback((): void => {
    if (!isDisabled) inputRef.current?.click();
  }, [isDisabled]);
  return { inputRef, isDisabled, addFiles, remove, openPicker };
}
