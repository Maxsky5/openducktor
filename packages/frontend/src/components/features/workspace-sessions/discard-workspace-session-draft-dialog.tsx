import { Trash2 } from "lucide-react";
import type { ReactElement } from "react";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { Spinner } from "@/components/ui/spinner";
import { focusDialogContent } from "@/lib/focus-dialog-content";

type DiscardWorkspaceSessionDraftDialogProps = {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  /** Names what the user loses. */
  description: string;
  /** The terminals and the web pages of the draft close now. */
  isDiscarding: boolean;
  /** Why the draft could not end, or null. */
  error: string | null;
  onConfirm: () => void;
  onCloseAutoFocus?: ((event: Event) => void) | undefined;
};

export function DiscardWorkspaceSessionDraftDialog({
  open,
  onOpenChange,
  description,
  isDiscarding,
  error,
  onConfirm,
  onCloseAutoFocus,
}: DiscardWorkspaceSessionDraftDialogProps): ReactElement {
  return (
    <Dialog open={open} onOpenChange={(next) => !isDiscarding && onOpenChange(next)}>
      <DialogContent
        className="max-w-md overflow-hidden p-0"
        onOpenAutoFocus={focusDialogContent}
        onCloseAutoFocus={(event) => onCloseAutoFocus?.(event)}
      >
        <DialogHeader className="px-6 pb-5 pt-6 pr-14">
          <div className="flex items-start gap-3">
            <span className="flex size-9 shrink-0 items-center justify-center rounded-lg bg-muted text-muted-foreground">
              <Trash2 className="size-4" aria-hidden="true" />
            </span>
            <div className="flex min-w-0 flex-col gap-1">
              <DialogTitle>Discard draft session?</DialogTitle>
              <DialogDescription className="leading-5">{description}</DialogDescription>
              {error ? (
                <p role="alert" className="mt-2 text-sm leading-5 text-destructive">
                  Could not discard the draft: {error}
                </p>
              ) : null}
            </div>
          </div>
        </DialogHeader>
        <DialogFooter className="mt-0 flex-row border-t border-border px-6 py-4">
          <Button
            type="button"
            variant="outline"
            disabled={isDiscarding}
            onClick={() => onOpenChange(false)}
          >
            Cancel
          </Button>
          <Button type="button" variant="destructive" disabled={isDiscarding} onClick={onConfirm}>
            {isDiscarding ? (
              <Spinner data-icon="inline-start" />
            ) : (
              <Trash2 data-icon="inline-start" aria-hidden="true" />
            )}
            Discard draft
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
