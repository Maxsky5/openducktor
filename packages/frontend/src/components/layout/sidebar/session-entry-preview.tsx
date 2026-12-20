import type { SessionNavigationTarget } from "@openducktor/frontend-core/sessions/navigation/session-navigation-target";
import {
  createContext,
  use,
  useCallback,
  useEffect,
  useId,
  useLayoutEffect,
  useRef,
  useState,
  useSyncExternalStore,
  type ReactElement,
  type ReactNode,
} from "react";
import { Popover, PopoverAnchor, PopoverContent } from "@/components/ui/popover";
import { ContextMenu, ContextMenuTrigger } from "@/components/ui/context-menu";
import { useSetSessionUnread } from "@openducktor/frontend-core/sessions/navigation/session-read-state";
import { useRequiredContext } from "@openducktor/frontend-core/app-state/app-state-contexts";
import {
  readSessionEntryIdentity,
  type SessionNavigationEntry,
} from "@openducktor/frontend-core/sessions/navigation/session-navigation-read-model";
import { SessionPreviewContent } from "./session-preview-content";
import { SessionEntryMenu } from "./session-entry-menu";
import { SessionHistoryPreloadContext } from "@openducktor/frontend-core/sessions/agent-orchestrator/history/session-history-preload-context";

type PreviewController = {
  isOpen: (key: string) => boolean;
  /** Calls the listener when the open preview changes. Returns the removal. */
  subscribe: (listener: () => void) => () => void;
  open: (key: string, fromKeyboard?: boolean) => void;
  close: (key: string) => void;
  pin: (key: string) => void;
  /** Adds the focus of the row on screen for an entry. Returns the removal. */
  registerRow: (key: string, focus: () => void) => () => void;
  /**
   * Focuses the row on screen for an entry. A row that moves to another group, such as after a
   * snooze, mounts its new row in the same commit, so the focus waits for that commit only.
   */
  focusRow: (key: string) => void;
};

/** The pointer rests on an entry this long before its session history loads. */
const PRELOAD_DELAY_MS = 80;

const PreviewContext = createContext<PreviewController | null>(null);

const createPreviewController = (onRowHidden: (key: string) => void): PreviewController => {
  let activeKey: string | null = null;
  let pinnedKey: string | null = null;
  const listeners = new Set<() => void>();
  const setActiveKey = (next: string | null): void => {
    if (next === activeKey) return;
    activeKey = next;
    for (const listener of listeners) listener();
  };
  const rows = new Map<string, () => void>();
  let pendingFocus: string | null = null;
  return {
    isOpen: (key) => activeKey === key,
    subscribe(listener) {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
    open(key, fromKeyboard = false) {
      if (pinnedKey !== null && pinnedKey !== key && !fromKeyboard) return;
      if (pinnedKey !== key) pinnedKey = null;
      setActiveKey(key);
    },
    close(key) {
      if (pinnedKey === key) pinnedKey = null;
      if (activeKey === key) setActiveKey(null);
    },
    pin(key) {
      pinnedKey = key;
    },
    registerRow(key, focus) {
      rows.set(key, focus);
      if (pendingFocus === key) {
        pendingFocus = null;
        focus();
      }
      return () => {
        if (rows.get(key) === focus) rows.delete(key);
      };
    },
    focusRow(key) {
      const focus = rows.get(key);
      if (focus) {
        focus();
        return;
      }
      pendingFocus = key;
      // The layout effects of one commit run in one task, so the wait ends after it.
      queueMicrotask(() => {
        if (pendingFocus !== key) return;
        pendingFocus = null;
        onRowHidden(key);
      });
    },
  };
};

/** Only one rich preview mounts at a time. An answer stays open until explicitly dismissed. */
export function SessionPreviewProvider({
  children,
  onRowHidden,
}: {
  children: ReactNode;
  /** Takes the focus for a row that the list does not show, such as a row of a folded group. */
  onRowHidden?: (key: string) => void;
}): ReactElement {
  const rowHidden = useRef(onRowHidden);
  useLayoutEffect(() => {
    rowHidden.current = onRowHidden;
  });
  // A store, so a preview that opens or closes renders only its own row.
  const [controller] = useState(() => createPreviewController((key) => rowHidden.current?.(key)));
  return <PreviewContext value={controller}>{children}</PreviewContext>;
}

/** Focuses the row of an entry, also after the row moved to another group. */
export const useFocusSessionRow = (): ((key: string) => void) =>
  useRequiredContext(PreviewContext, "useFocusSessionRow").focusRow;

/** Closes the preview of an entry, so a control beside the row does not share its space. */
export const useCloseSessionPreview = (): ((key: string) => void) =>
  useRequiredContext(PreviewContext, "useCloseSessionPreview").close;

/** Hover shows details; ArrowRight or Tab enters the preview without opening the session. */
export function SessionEntryPreview({
  entry,
  isVisible,
  onOpen,
  children,
}: {
  entry: SessionNavigationEntry;
  isVisible: boolean;
  onOpen: (entry: SessionNavigationEntry, target?: SessionNavigationTarget) => void;
  children: ReactElement;
}): ReactElement {
  const controller = useRequiredContext(PreviewContext, "SessionEntryPreview");
  const {
    open: openPreview,
    close: closePreview,
    pin: pinPreview,
    registerRow,
    focusRow,
  } = controller;
  const previewOpen = useSyncExternalStore(controller.subscribe, () =>
    controller.isOpen(entry.key),
  );
  const preload = use(SessionHistoryPreloadContext);
  const [menuOpen, setMenuOpen] = useState(false);
  const setUnread = useSetSessionUnread();
  const open = !menuOpen && previewOpen;
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const preloadTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const clearPreload = useCallback(() => {
    if (preloadTimer.current !== null) clearTimeout(preloadTimer.current);
    preloadTimer.current = null;
  }, []);
  // The entry on screen already loads its session.
  const preloadEntry = () => {
    if (!preload || isVisible) return;
    const identity = readSessionEntryIdentity(entry);
    if (identity) preload(identity);
  };
  const anchor = useRef<HTMLDivElement | null>(null);
  const content = useRef<HTMLDivElement | null>(null);
  const interacting = useRef(false);
  const keyboard = useRef(false);
  const suppressFocus = useRef(false);
  const pressed = useRef(false);
  const titleId = useId();
  const clearTimer = useCallback(() => {
    if (timer.current !== null) clearTimeout(timer.current);
    timer.current = null;
  }, []);
  const close = useCallback(() => {
    clearTimer();
    interacting.current = false;
    closePreview(entry.key);
  }, [clearTimer, closePreview, entry.key]);
  useEffect(
    () => () => {
      clearTimer();
      clearPreload();
      closePreview(entry.key);
    },
    [clearPreload, clearTimer, closePreview, entry.key],
  );
  const scheduleClose = () => {
    clearTimer();
    // Gives the pointer time to cross the gap between the row and its portal.
    timer.current = setTimeout(() => {
      if (!interacting.current && document.activeElement !== anchor.current) close();
    }, 240);
  };
  const enterFromKeyboard = () => {
    clearTimer();
    keyboard.current = true;
    interacting.current = true;
    openPreview(entry.key, true);
    pinPreview(entry.key);
    content.current?.focus();
  };
  // The menu or dialog of a row that moved returns the focus to the row in its new group.
  const restoreFocus = (event: Event) => {
    event.preventDefault();
    focusRow(entry.key);
  };
  useLayoutEffect(() => {
    const unregister = registerRow(entry.key, () => {
      suppressFocus.current = true;
      anchor.current?.focus();
    });
    const row = anchor.current;
    return () => {
      unregister();
      // A focused row that leaves hands the focus to its row in another group, if one mounts.
      if (row?.contains(document.activeElement)) focusRow(entry.key);
    };
  }, [entry.key, focusRow, registerRow]);
  return (
    <ContextMenu
      onOpenChange={(next) => {
        setMenuOpen(next);
        suppressFocus.current = true;
        if (next) close();
      }}
    >
      <Popover
        open={open}
        onOpenChange={(next) => {
          if (!next) close();
        }}
      >
        <PopoverAnchor
          asChild
          ref={anchor}
          aria-haspopup="dialog"
          aria-expanded={open}
          aria-controls={open ? `${titleId}-preview` : undefined}
          onPointerEnter={(event) => {
            if (event.pointerType === "touch" || menuOpen) return;
            clearPreload();
            preloadTimer.current = setTimeout(preloadEntry, PRELOAD_DELAY_MS);
            clearTimer();
            timer.current = setTimeout(() => {
              keyboard.current = false;
              openPreview(entry.key);
            }, 180);
          }}
          onPointerLeave={() => {
            // A press that leaves the row can end outside it, where the row gets no pointerup.
            pressed.current = false;
            clearPreload();
            scheduleClose();
          }}
          onPointerDown={() => {
            pressed.current = true;
          }}
          onPointerUp={() => {
            pressed.current = false;
          }}
          onPointerCancel={() => {
            pressed.current = false;
          }}
          onFocus={() => {
            if (suppressFocus.current) {
              suppressFocus.current = false;
              return;
            }
            // A press focuses the row to open its session. Hover opens the preview of a pointer.
            if (!menuOpen && !pressed.current) {
              openPreview(entry.key, true);
              clearPreload();
              preloadTimer.current = setTimeout(preloadEntry, PRELOAD_DELAY_MS);
            }
          }}
          onBlur={(event) => {
            if (
              !(event.relatedTarget instanceof Node) ||
              !content.current?.contains(event.relatedTarget)
            ) {
              clearPreload();
              scheduleClose();
            }
          }}
          onKeyDown={(event) => {
            if (menuOpen) return;
            if (event.key === "ArrowRight" || (event.key === "Tab" && open && !event.shiftKey)) {
              event.preventDefault();
              enterFromKeyboard();
            } else if (event.key === "Escape") close();
          }}
          onClickCapture={() => {
            close();
            if (isVisible) setUnread(entry, false);
          }}
        >
          <ContextMenuTrigger asChild>{children}</ContextMenuTrigger>
        </PopoverAnchor>
        <PopoverContent
          ref={content}
          id={`${titleId}-preview`}
          aria-labelledby={titleId}
          side="right"
          align="start"
          sideOffset={12}
          collisionPadding={12}
          className="w-[420px] max-w-[calc(100vw-24px)] max-h-[var(--radix-popover-content-available-height)] overflow-y-auto overscroll-contain break-words rounded-xl p-0 text-popover-foreground shadow-lg"
          onOpenAutoFocus={(event) => {
            event.preventDefault();
            if (keyboard.current) content.current?.focus();
          }}
          onCloseAutoFocus={(event) => {
            event.preventDefault();
            if (keyboard.current) {
              suppressFocus.current = true;
              anchor.current?.focus();
            }
            keyboard.current = false;
          }}
          onPointerEnter={clearTimer}
          onPointerLeave={scheduleClose}
          onPointerDown={() => {
            interacting.current = true;
            pinPreview(entry.key);
          }}
          onFocusCapture={() => {
            clearTimer();
            interacting.current = true;
            pinPreview(entry.key);
          }}
          onFocusOutside={(event) => {
            if (event.target === anchor.current) event.preventDefault();
          }}
          onEscapeKeyDown={close}
        >
          <SessionPreviewContent
            entry={entry}
            titleId={titleId}
            onOpenDialog={() => {
              keyboard.current = false;
              close();
            }}
            onCloseAutoFocus={restoreFocus}
            onOpen={(target) => {
              close();
              if (target) onOpen(entry, target);
              else onOpen(entry);
            }}
          />
        </PopoverContent>
      </Popover>
      <SessionEntryMenu entry={entry} onCloseAutoFocus={restoreFocus} />
    </ContextMenu>
  );
}
