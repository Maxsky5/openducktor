import { createListeners } from "@openducktor/frontend-core/lib/listeners";

/** Every open `Dialog` and `Sheet` root, so a global shortcut can leave an open dialog alone. */
const openDialogRoots = new Map<symbol, boolean>();
const listeners = createListeners();
const focusReleasedListeners = createListeners();
export const subscribeOpenDialogs = listeners.subscribe;
export const openDialogCount = (): number => openDialogRoots.size;

export const hasOpenDialog = (): boolean => openDialogRoots.size > 0;
export const hasOpenModalDialog = (): boolean => {
  for (const modal of openDialogRoots.values()) {
    if (modal) return true;
  }
  return false;
};

/** Closing dialog or sheet content keeps its focus scope until it unmounts. */
const hasMountedModalDialog = (): boolean =>
  hasOpenModalDialog() ||
  document.querySelector(
    '[data-slot="dialog-content"][aria-modal="true"], [data-slot="dialog-positioner"], [data-slot="sheet-content"][data-state="closed"]',
  ) !== null;

export const subscribeDialogFocusReleased = focusReleasedListeners.subscribe;

/** The automatic dialog that React renders now. The others wait until it is open. */
let opening: (() => boolean) | null = null;

/**
 * Queues one automatic dialog after the active modal dialog or sheet releases its focus scope.
 * `show` opens the dialog, or returns false when it needs no dialog any more.
 */
export function afterModalDialogs(show: () => boolean): () => void {
  let pending = true;
  const check = () => {
    if (!pending || opening || hasMountedModalDialog()) return;
    pending = false;
    if (show()) opening = show;
  };
  const offFocus = subscribeDialogFocusReleased(check);
  const offOpen = subscribeOpenDialogs(() => queueMicrotask(check));
  queueMicrotask(check);
  return () => {
    pending = false;
    offFocus();
    offOpen();
    if (opening !== show) return;
    opening = null;
    listeners.notify();
  };
}

export const afterDialogCloseAutoFocus =
  (onCloseAutoFocus: ((event: Event) => void) | undefined) =>
  (event: Event): void => {
    onCloseAutoFocus?.(event);
    // Radix runs its default focus restoration and releases the focus scope after this handler.
    queueMicrotask(focusReleasedListeners.notify);
  };

/** Counts a dialog root as open until the returned cleanup runs. */
export const trackOpenDialog = (root: symbol, modal = true): (() => void) => {
  openDialogRoots.set(root, modal);
  opening = null;
  listeners.notify();
  return () => {
    openDialogRoots.delete(root);
    listeners.notify();
  };
};

const isFocusInOpenDialog = (): boolean =>
  Boolean(document.activeElement?.closest('[role="dialog"][data-state="open"]'));

/** The element that opens a dialog, for `returnFocusOnClose`. */
export const focusedElement = (): HTMLElement | null =>
  document.activeElement instanceof HTMLElement ? document.activeElement : null;

/**
 * A close focus handler that returns the focus to a target without a scroll, as Radix returns it.
 * When a dialog that opened from this one holds the focus, it moves no focus. Do not use it in a
 * nested dialog: its parent dialog is open too, and the closing dialog must return the focus into
 * it.
 */
export const returnFocusOnClose =
  (getTarget: () => HTMLElement | null) =>
  (event: Event): void => {
    // Radix returns the focus only to a dialog trigger.
    event.preventDefault();
    if (!isFocusInOpenDialog()) getTarget()?.focus({ preventScroll: true });
  };
