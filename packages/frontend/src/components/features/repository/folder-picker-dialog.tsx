import { X } from "lucide-react";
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
import { FolderPickerConfirmAction } from "./folder-picker-actions";
import { FolderPickerContent } from "./folder-picker-content";
import {
  type FolderPickerControllerOptions,
  useFolderPickerController,
} from "./use-folder-picker-controller";

type FolderPickerDialogProps = FolderPickerControllerOptions & {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  title: string;
  description: string;
  confirmLabel: string;
};

/** Each opening, runner, and start folder gets a new session. It stays while the dialog closes. */
export function FolderPickerDialog(props: FolderPickerDialogProps): ReactElement {
  const { open, runnerId, initialPath } = props;
  const target = JSON.stringify([runnerId, initialPath]);
  const [session, setSession] = useState({ id: 0, open, target });
  if (open && (!session.open || session.target !== target))
    setSession({ id: session.id + 1, open, target });
  else if (!open && session.open) setSession({ ...session, open });
  return <FolderPickerDialogSession key={session.id} {...props} />;
}

function FolderPickerDialogSession(props: FolderPickerDialogProps): ReactElement {
  const { open, onOpenChange, title, description, confirmLabel, initialPath } = props;
  const controller = useFolderPickerController(props);
  const { isSubmitting } = controller;

  return (
    <Dialog
      open={open}
      onOpenChange={(nextOpen) => {
        if (nextOpen || !isSubmitting) onOpenChange(nextOpen);
      }}
    >
      <DialogContent
        loading={controller.isInitialLoad && controller.requestedPath === initialPath}
        className="h-[calc(100dvh-2rem)] max-w-4xl p-0 [--dialog-px:1rem] sm:[--dialog-px:1.25rem]"
        closeButton={null}
        onEscapeKeyDown={(event) => {
          if (isSubmitting) event.preventDefault();
        }}
        onPointerDownOutside={(event) => {
          if (isSubmitting) event.preventDefault();
        }}
      >
        <DialogHeader className="border-b border-border p-4 sm:px-5">
          <DialogTitle>{title}</DialogTitle>
          <DialogDescription>{description}</DialogDescription>
        </DialogHeader>

        <DialogBody bleed data-slot="folder-picker-dialog-body" className="mx-0 flex flex-col py-4">
          <FolderPickerContent controller={controller} treeHeight="fill" />
        </DialogBody>

        <DialogFooter className="mt-0 border-t border-border p-4 sm:px-5">
          <Button
            type="button"
            variant="outline"
            disabled={isSubmitting}
            onClick={() => onOpenChange(false)}
          >
            <X /> Cancel
          </Button>
          <FolderPickerConfirmAction controller={controller} confirmLabel={confirmLabel} />
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
