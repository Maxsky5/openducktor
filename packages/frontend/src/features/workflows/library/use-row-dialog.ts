import type { WorkflowLibraryEntry } from "@openducktor/contracts";
import { type RefObject, useState } from "react";
import { useDialogPresence } from "@/components/ui/dialog";
import { useDialogOpener } from "../use-dialog-opener";

/** The dialogs that a row of the workflow list opens. */
export type RowDialogKind = "publish" | "availability" | "default" | "export" | "delete";

/** What each row dialog takes. */
export type RowDialogProps<Entry = WorkflowLibraryEntry> = {
  /** The item of the row as it was when the dialog opened. */
  readonly entry: Entry;
  readonly open: boolean;
  readonly onOpenChange: (open: boolean) => void;
  readonly onCloseAutoFocus: (event: Event) => void;
};

/**
 * The one open dialog of a list of rows, such as the workflows or the roles. The dialog keeps the
 * item of the open, so a command that changes or deletes the item does not change the dialog while
 * it closes. Then the control that opened it takes the focus back, or `fallback` when that control
 * is gone.
 */
export const useRowDialog = <Kind extends string, Entry>(
  fallback: RefObject<HTMLElement | null>,
) => {
  const [shown, setShown] = useState<{ kind: Kind; entry: Entry } | null>(null);
  const [open, setOpen] = useState(false);
  const mounted = useDialogPresence(open);
  const opener = useDialogOpener(fallback);
  const show = (kind: Kind, entry: Entry, element: HTMLElement | null) => {
    opener.remember(element);
    setShown({ kind, entry });
    setOpen(true);
  };
  /** The dialog to show, or null while none is mounted. */
  const current =
    mounted && shown
      ? {
          kind: shown.kind,
          props: {
            entry: shown.entry,
            open,
            onOpenChange: setOpen,
            onCloseAutoFocus: opener.onCloseAutoFocus,
          } satisfies RowDialogProps<Entry>,
        }
      : null;
  return { show, current };
};
