import type { PendingDiscardIntent } from "@openducktor/frontend-core/tasks/create/task-create-modal-state";
import { Trash2 } from "lucide-react";
import { type ReactElement, useState } from "react";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogBody,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";

type TaskCreateDiscardDialogProps = {
  /** What the discard does next. Null closes the dialog. */
  intent: PendingDiscardIntent | null;
  onOpenChange: (open: boolean) => void;
  onKeepEditing: () => void;
  onDiscardChanges: () => void;
};

export function TaskCreateDiscardDialog({
  intent,
  onOpenChange,
  onKeepEditing,
  onDiscardChanges,
}: TaskCreateDiscardDialogProps): ReactElement {
  // The dialog keeps its text while it closes.
  const [shownIntent, setShownIntent] = useState(intent);
  if (intent !== null && intent !== shownIntent) setShownIntent(intent);
  return (
    <Dialog open={intent !== null} onOpenChange={onOpenChange}>
      <DialogContent className="max-w-md">
        <DialogHeader>
          <DialogTitle>Discard unsaved changes?</DialogTitle>
        </DialogHeader>

        <DialogBody bleed className="pt-2">
          <DialogDescription>
            {shownIntent?.type === "close-modal"
              ? "Your changes have not been saved."
              : "Your changes to this document have not been saved."}
          </DialogDescription>
        </DialogBody>

        <DialogFooter className="mt-0 flex-row flex-wrap gap-2 border-t border-border pt-5">
          <Button type="button" variant="outline" onClick={onKeepEditing}>
            Keep editing
          </Button>
          <Button type="button" variant="destructive" onClick={onDiscardChanges}>
            <Trash2 data-icon="inline-start" />
            Discard changes
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
