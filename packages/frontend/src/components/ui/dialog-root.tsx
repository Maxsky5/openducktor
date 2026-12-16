import * as DialogPrimitive from "@radix-ui/react-dialog";
import { createContext, useContext, useEffect, useState } from "react";
import type * as React from "react";
import { trackOpenDialog } from "./open-dialogs";
import { DialogEnabledContext } from "./dialog-enabled-context";

const DialogOpenContext = createContext<boolean | null>(null);

/** Shares the Radix Dialog open state with plain elements that need `data-state`. */
export function DialogRoot({
  open,
  defaultOpen,
  modal = true,
  trackModal,
  onOpenChange,
  ...props
}: React.ComponentProps<typeof DialogPrimitive.Root> & {
  /** Overrides whether `trackOpenDialog` treats this dialog as modal when `modal={false}` skips body scroll/pointer locking. */
  trackModal?: boolean;
}) {
  const [internalOpen, setInternalOpen] = useState(defaultOpen ?? false);
  const [registration] = useState(() => Symbol("dialog-root"));
  const isOpen = useContext(DialogEnabledContext) && (open ?? internalOpen);
  const trackedAsModal = trackModal ?? modal;
  useEffect(() => {
    if (!isOpen) return;
    return trackOpenDialog(registration, trackedAsModal);
  }, [isOpen, trackedAsModal, registration]);
  return (
    <DialogOpenContext.Provider value={isOpen}>
      <DialogPrimitive.Root
        {...props}
        modal={modal}
        open={isOpen}
        onOpenChange={(nextOpen) => {
          if (open === undefined) setInternalOpen(nextOpen);
          onOpenChange?.(nextOpen);
        }}
      />
    </DialogOpenContext.Provider>
  );
}

export function useDialogOpen(component: string, root: string): boolean {
  const isOpen = useContext(DialogOpenContext);
  if (isOpen === null) throw new Error(`${component} must be used within ${root}.`);
  return isOpen;
}
