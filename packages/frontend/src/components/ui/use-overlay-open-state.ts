import { useState } from "react";
import {
  useOnSessionViewHide,
  useSessionViewShownReader,
} from "@openducktor/frontend-core/sessions/navigation/session-view-context";

type UseOverlayOpenStateOptions = {
  open: boolean | undefined;
  defaultOpen?: boolean | undefined;
  onOpenChange: ((open: boolean) => void) | undefined;
  /** Ignore open requests triggered while the enclosing view is hidden (e.g. pending hover timers). */
  blockOpenWhileHidden?: boolean;
};

type OverlayOpenState = {
  isOpen: boolean;
  mounted: boolean;
  handleOpenChange: (next: boolean) => void;
};

/**
 * Shared controlled/uncontrolled open state for overlay primitives (`DialogRoot`, `Popover`,
 * `DropdownMenu`, `ContextMenu`, `Tooltip`). Lazily mounts content on first open and closes open
 * overlays on view hide without subscribing closed overlays to view-visibility re-renders.
 */
export function useOverlayOpenState({
  open,
  defaultOpen,
  onOpenChange,
  blockOpenWhileHidden = false,
}: UseOverlayOpenStateOptions): OverlayOpenState {
  const [internalOpen, setInternalOpen] = useState(Boolean(defaultOpen));
  const isOpen = open ?? internalOpen;
  const [opened, setOpened] = useState(Boolean(defaultOpen || open));
  if (isOpen && !opened) setOpened(true);
  const isViewShown = useSessionViewShownReader();
  useOnSessionViewHide(
    () => {
      if (!isOpen) return;
      if (open === undefined) setInternalOpen(false);
      onOpenChange?.(false);
    },
    { onUnmount: false },
  );
  const handleOpenChange = (next: boolean): void => {
    if (next && blockOpenWhileHidden && !isViewShown()) return;
    if (next) setOpened(true);
    if (open === undefined) setInternalOpen(next);
    onOpenChange?.(next);
  };
  return { isOpen, mounted: opened || isOpen, handleOpenChange };
}
