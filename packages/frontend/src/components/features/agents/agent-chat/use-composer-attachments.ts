import {
  type AgentChatComposerDraft,
  appendAttachmentsToDraft,
  removeAttachmentFromDraft,
} from "@openducktor/frontend-core/drafts/agent-chat-composer-draft";
import { type RefObject, useCallback, useRef } from "react";
import { buildComposerAttachmentsFromFiles } from "./agent-chat-attachment-intake";

export type ComposerAttachments = {
  inputRef: RefObject<HTMLInputElement | null>;
  accept: string;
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
  draftRef,
  onDraftChange,
}: {
  accept: string;
  isInputDisabled: boolean;
  draftRef: RefObject<AgentChatComposerDraft>;
  onDraftChange: (draft: AgentChatComposerDraft) => void;
}): ComposerAttachments {
  const inputRef = useRef<HTMLInputElement | null>(null);
  // A send clears the draft at once, so the user can write the next message while it runs.
  const isDisabled = !accept || isInputDisabled;
  const addFiles = useCallback(
    (files: File[]): void => {
      if (isDisabled) return;
      const attachments = buildComposerAttachmentsFromFiles(files);
      if (attachments.length > 0)
        onDraftChange(appendAttachmentsToDraft(draftRef.current, attachments));
    },
    [draftRef, isDisabled, onDraftChange],
  );
  const remove = useCallback(
    (attachmentId: string): void =>
      onDraftChange(removeAttachmentFromDraft(draftRef.current, attachmentId)),
    [draftRef, onDraftChange],
  );
  const openPicker = useCallback((): void => {
    if (!isDisabled) inputRef.current?.click();
  }, [isDisabled]);
  return { inputRef, accept, isDisabled, addFiles, remove, openPicker };
}
