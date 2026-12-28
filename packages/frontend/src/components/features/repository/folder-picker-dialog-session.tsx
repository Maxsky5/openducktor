import type { ReactElement } from "react";
import {
  Dialog,
  DialogBody,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { FolderPickerCancelAction, FolderPickerConfirmAction } from "./folder-picker-actions";
import { FolderPickerContent } from "./folder-picker-content";
import {
  type FolderPickerCommonProps,
  useFolderPickerController,
} from "./use-folder-picker-controller";

export function FolderPickerDialogSession({
  open,
  onOpenChange,
  title,
  description,
  confirmLabel,
  runnerId,
  initialPath,
  requireGitRepo = false,
  selectionMode = "directory",
  onConfirm,
}: FolderPickerCommonProps & {
  open: boolean;
  onOpenChange: (open: boolean) => void;
}): ReactElement {
  const controller = useFolderPickerController({
    open,
    onOpenChange,
    runnerId,
    initialPath,
    requireGitRepo,
    selectionMode,
    onConfirm,
  });

  return (
    <Dialog
      open={open}
      onOpenChange={(nextOpen) => {
        if (!controller.canDismiss && !nextOpen) {
          return;
        }
        onOpenChange(nextOpen);
      }}
    >
      <DialogContent
        loading={controller.isInitialLoad && controller.requestedPath === initialPath}
        className="h-[calc(100dvh-2rem)] max-w-4xl overflow-hidden p-0"
        closeButton={null}
        onEscapeKeyDown={(event) => {
          if (!controller.canDismiss) {
            event.preventDefault();
          }
        }}
        onPointerDownOutside={(event) => {
          if (!controller.canDismiss) {
            event.preventDefault();
          }
        }}
      >
        <DialogHeader className="border-b border-border p-4 sm:px-5">
          <DialogTitle>{title}</DialogTitle>
          <DialogDescription className="wrap-anywhere">{description}</DialogDescription>
        </DialogHeader>

        <DialogBody
          data-slot="folder-picker-dialog-body"
          className="flex min-h-0 flex-col overflow-y-auto p-4 sm:px-5"
        >
          <FolderPickerContent controller={controller} treeHeight="fill" />
        </DialogBody>

        <DialogFooter className="mt-0 border-t border-border p-4 sm:px-5">
          <FolderPickerCancelAction controller={controller} />
          <FolderPickerConfirmAction controller={controller} confirmLabel={confirmLabel} />
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
