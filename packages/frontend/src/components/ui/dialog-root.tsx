import * as DialogPrimitive from "@radix-ui/react-dialog";
import { createContext, use, useContext, useEffect, useState } from "react";
import type * as React from "react";
import { SessionViewShownContext } from "@openducktor/frontend-core/sessions/navigation/session-view-context";
import { trackOpenDialog } from "./open-dialogs";
import { DialogEnabledContext } from "./dialog-enabled-context";
import { useOverlayOpenState } from "./use-overlay-open-state";

const DialogOpenContext = createContext<boolean | null>(null);
const DialogMountedContext = createContext(true);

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
  const [registration] = useState(() => Symbol("dialog-root"));
  const {
    isOpen: wantsOpen,
    mounted,
    handleOpenChange,
  } = useOverlayOpenState({ open, defaultOpen, onOpenChange });
  // Read visibility contexts only while open so closed dialogs never subscribe or re-render.
  const isOpen = wantsOpen ? use(DialogEnabledContext) && use(SessionViewShownContext) : false;
  const trackedAsModal = trackModal ?? modal;
  useEffect(() => {
    if (!isOpen) return;
    return trackOpenDialog(registration, trackedAsModal);
  }, [isOpen, trackedAsModal, registration]);
  return (
    <DialogOpenContext.Provider value={isOpen}>
      <DialogMountedContext.Provider value={mounted}>
        <DialogPrimitive.Root
          {...props}
          modal={modal}
          open={isOpen}
          onOpenChange={handleOpenChange}
        />
      </DialogMountedContext.Provider>
    </DialogOpenContext.Provider>
  );
}

export function useDialogOpen(component: string, root: string): boolean {
  const isOpen = useContext(DialogOpenContext);
  if (isOpen === null) throw new Error(`${component} must be used within ${root}.`);
  return isOpen;
}

export function useDialogMounted(): boolean {
  return useContext(DialogMountedContext);
}
