import { Loader2, Trash2 } from "lucide-react";
import { type ReactElement, useRef } from "react";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";

const description = (fileCount: number): string =>
  fileCount > 1
    ? `${fileCount} files have unsaved changes. Keep editing or discard the drafts to continue.`
    : "This file has unsaved changes. Keep editing or discard the draft to continue.";

/** Asks before unsaved file edits go, for a closed file tab or for an action that leaves. */
export function FileDiscardDialog({
  open,
  fileCount = 1,
  isApplyingTransition = false,
  onKeepEditing,
  onDiscard,
  onReturnFocus,
}: {
  open: boolean;
  fileCount?: number;
  /** The action runs, so the choice waits. */
  isApplyingTransition?: boolean;
  onKeepEditing: () => void;
  onDiscard: () => void;
  /** Moves focus back into the editor after Keep editing. */
  onReturnFocus?: () => void;
}): ReactElement {
  const shouldRestoreEditorFocusRef = useRef(false);
  const keepEditing = (): void => {
    shouldRestoreEditorFocusRef.current = true;
    onKeepEditing();
  };
  const discard = (): void => {
    shouldRestoreEditorFocusRef.current = false;
    onDiscard();
  };

  return (
    <Dialog
      open={open}
      onOpenChange={(nextOpen) => !nextOpen && !isApplyingTransition && keepEditing()}
    >
      <DialogContent
        closeButton={null}
        onCloseAutoFocus={(event) => {
          if (!shouldRestoreEditorFocusRef.current) return;
          shouldRestoreEditorFocusRef.current = false;
          event.preventDefault();
          onReturnFocus?.();
        }}
      >
        <DialogHeader>
          <DialogTitle>Discard unsaved changes?</DialogTitle>
          <DialogDescription>{description(fileCount)}</DialogDescription>
        </DialogHeader>
        <DialogFooter>
          <Button
            type="button"
            variant="outline"
            disabled={isApplyingTransition}
            onClick={keepEditing}
          >
            Keep editing
          </Button>
          <Button
            type="button"
            variant="destructive"
            disabled={isApplyingTransition}
            onClick={discard}
          >
            {isApplyingTransition ? (
              <Loader2 data-icon="inline-start" className="animate-spin" />
            ) : (
              <Trash2 data-icon="inline-start" />
            )}
            {isApplyingTransition ? "Working…" : "Discard"}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
