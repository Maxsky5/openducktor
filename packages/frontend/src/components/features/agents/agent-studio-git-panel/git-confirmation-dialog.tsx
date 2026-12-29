import type { LucideIcon } from "lucide-react";
import { LoaderCircle } from "lucide-react";
import { memo, type ReactElement, type ReactNode } from "react";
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

type GitConfirmationDialogProps = {
  open: boolean;
  title: string;
  description: ReactNode;
  children: ReactNode;
  closeLabel?: string;
  closeDisabled: boolean;
  onClose: () => void;
  closeTestId: string;
  confirmLabel: string;
  confirmPendingLabel: string;
  confirmPending: boolean;
  confirmDisabled: boolean;
  onConfirm: () => void;
  confirmTestId: string;
  confirmIcon: LucideIcon;
  contentTestId: string;
  loading?: boolean;
  confirmVariant?: "default" | "warning" | "destructive";
};

export const GitConfirmationDialog = memo(function GitConfirmationDialog({
  open,
  title,
  description,
  children,
  closeLabel = "Close",
  closeDisabled,
  onClose,
  closeTestId,
  confirmLabel,
  confirmPendingLabel,
  confirmPending,
  confirmDisabled,
  onConfirm,
  confirmTestId,
  confirmIcon: ConfirmIcon,
  contentTestId,
  loading,
  confirmVariant = "default",
}: GitConfirmationDialogProps): ReactElement {
  return (
    <Dialog
      open={open}
      onOpenChange={(nextOpen) => {
        if (!nextOpen && !closeDisabled) onClose();
      }}
    >
      <DialogContent
        loading={loading}
        loadingLabel="Loading task details…"
        className="max-w-2xl overflow-hidden border border-border bg-card p-0 shadow-2xl"
        data-testid={contentTestId}
      >
        <DialogHeader className="gap-2 px-6 py-5 pr-14">
          <DialogTitle>{title}</DialogTitle>
          <DialogDescription>{description}</DialogDescription>
        </DialogHeader>

        <DialogBody className="min-h-0 overflow-y-auto px-6 pb-6 sm:px-8 sm:pb-8">
          {children}
        </DialogBody>

        <DialogFooter className="mt-0 flex flex-col-reverse gap-3 border-t border-border px-6 py-4 sm:flex-row sm:items-center sm:px-8 sm:py-5">
          <Button
            type="button"
            variant="outline"
            onClick={onClose}
            disabled={closeDisabled}
            data-testid={closeTestId}
          >
            {closeLabel}
          </Button>
          <div className="flex w-full items-center justify-end gap-2 [&>button]:w-full sm:w-auto sm:[&>button]:w-auto">
            <Button
              type="button"
              variant={confirmVariant}
              aria-busy={confirmPending}
              onClick={onConfirm}
              disabled={confirmDisabled}
              data-testid={confirmTestId}
            >
              {confirmPending ? (
                <LoaderCircle className="size-4 animate-spin" />
              ) : (
                <ConfirmIcon className="size-4" />
              )}
              {confirmPending ? confirmPendingLabel : confirmLabel}
            </Button>
          </div>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
});
