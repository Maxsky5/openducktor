import type { SessionNavigationTarget } from "@openducktor/frontend-core/sessions/navigation/session-navigation-target";
import {
  createContext,
  use,
  useCallback,
  useEffect,
  useId,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  useSyncExternalStore,
  type PointerEvent,
  type ReactElement,
  type ReactNode,
} from "react";
import { Popover, PopoverAnchor, PopoverContent } from "@/components/ui/popover";
import { TooltipProvider } from "@/components/ui/tooltip";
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
  setHovered: (key: string | null) => void;
  cancelHover: () => void;
  dismissActive: (returnFocus: boolean) => void;
  /** Adds the row on screen for an entry. Returns the removal. */
  registerRow: (key: string, row: RowHandle) => () => void;
  /** Marks a row that the user sets aside, such as with a snooze, so the focus keeps its place. */
  setAside: (key: string) => void;
  /** Records the place of a row that leaves, when it has the focus or the user set it aside. */
  leaveRow: (key: string, element: HTMLElement) => void;
  /**
   * Focuses the row on screen for an entry. A row that moves to another group, such as after a
   * snooze, mounts its new row in the same commit, so the focus waits for that commit only. A row
   * that moved out of view leaves the focus at its last place. The sidebar never scrolls for it.
   */
  focusRow: (key: string) => void;
};

type RowHandle = {
  focus: () => void;
  element: () => HTMLElement | null;
  cancelHover: () => void;
  dismiss: (returnFocus: boolean) => void;
};

export type RowActionEvents = {
  onActivate: () => void;
  onEscapeKeyDown: () => void;
  onCancelAutoFocus: (event: Event) => void;
};

/** The rows beside a row that left, and the header of its group. */
type RowPlace = { keys: string[]; header: HTMLElement | null };

/** Names the element of a row, with the key of its entry. */
const ROW_ATTRIBUTE = "data-session-row";

const placeOf = (element: HTMLElement): RowPlace => {
  const item = element.closest("li");
  const keys: string[] = [];
  for (const sibling of [item?.nextElementSibling, item?.previousElementSibling]) {
    const key = sibling?.querySelector(`[${ROW_ATTRIBUTE}]`)?.getAttribute(ROW_ATTRIBUTE);
    if (key) keys.push(key);
  }
  return {
    keys,
    header: element.closest("section")?.querySelector<HTMLElement>("[data-session-group]") ?? null,
  };
};

/**
 * Reports whether an element shows in its scroll container at the end of its move, so a focus on
 * it scrolls nothing. An element outside a scroll container shows.
 */
const isInView = (element: HTMLElement): boolean => {
  const box = element.getBoundingClientRect();
  const moving = element.closest<HTMLElement>("[data-session-motion]");
  const transform = moving ? getComputedStyle(moving).transform : "none";
  const shift = transform && transform !== "none" ? new DOMMatrixReadOnly(transform).m42 : 0;
  for (let parent = element.parentElement; parent; parent = parent.parentElement) {
    const { overflowY } = getComputedStyle(parent);
    if (overflowY !== "auto" && overflowY !== "scroll") continue;
    const view = parent.getBoundingClientRect();
    return box.top - shift >= view.top && box.bottom - shift <= view.bottom;
  }
  return true;
};

/** The pointer rests on an entry this long before its session history loads. */
const PRELOAD_DELAY_MS = 80;

const PreviewContext = createContext<PreviewController | null>(null);

const createPreviewController = (onRowHidden: (key: string) => void): PreviewController => {
  let activeKey: string | null = null;
  let pinnedKey: string | null = null;
  let hoveredKey: string | null = null;
  const listeners = new Set<() => void>();
  const setActiveKey = (next: string | null): void => {
    if (next === activeKey) return;
    activeKey = next;
    for (const listener of listeners) listener();
  };
  const rows = new Map<string, RowHandle>();
  const aside = new Set<string>();
  const places = new Map<string, RowPlace>();
  let pendingFocus: string | null = null;
  const focusIfInView = (row: RowHandle | undefined): boolean => {
    const element = row?.element();
    if (!row || !element || !isInView(element)) return false;
    row.focus();
    return true;
  };
  const focusPlace = (place: RowPlace | undefined): boolean => {
    if (!place) return false;
    for (const key of place.keys) if (focusIfInView(rows.get(key))) return true;
    const { header } = place;
    if (!header?.isConnected || !isInView(header)) return false;
    header.focus({ preventScroll: true });
    return true;
  };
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
    setHovered(key) {
      hoveredKey = key;
    },
    cancelHover() {
      if (hoveredKey !== null) rows.get(hoveredKey)?.cancelHover();
    },
    dismissActive(returnFocus) {
      if (activeKey !== null) rows.get(activeKey)?.dismiss(returnFocus);
    },
    registerRow(key, row) {
      rows.set(key, row);
      // The row that moved mounts in the commit that moved it, so it takes the focus at once.
      if (pendingFocus === key && focusIfInView(row)) pendingFocus = null;
      return () => {
        if (rows.get(key) !== row) return;
        rows.delete(key);
        if (hoveredKey === key) hoveredKey = null;
      };
    },
    setAside(key) {
      aside.add(key);
    },
    leaveRow(key, element) {
      if (aside.has(key) || element.contains(document.activeElement)) {
        places.set(key, placeOf(element));
      }
    },
    focusRow(key) {
      const place = places.get(key);
      places.delete(key);
      aside.delete(key);
      const row = rows.get(key);
      // A row that did not leave keeps the focus where it is.
      if (row && !place) {
        row.focus();
        return;
      }
      pendingFocus = key;
      // The layout effects of one commit run in one task, so the wait ends after it.
      queueMicrotask(() => {
        if (pendingFocus !== key) return;
        pendingFocus = null;
        const moved = rows.get(key);
        if (focusIfInView(moved) || focusPlace(place)) return;
        if (moved) moved.focus();
        else onRowHidden(key);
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

/** Keeps the focus at the place of a row that the user sets aside, such as with a snooze. */
export const useSetSessionRowAside = (): ((key: string) => void) =>
  useRequiredContext(PreviewContext, "useSetSessionRowAside").setAside;

function useRowHistoryPreload(entry: SessionNavigationEntry, isVisible: boolean) {
  const preload = use(SessionHistoryPreloadContext);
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
  const schedulePreload = () => {
    clearPreload();
    preloadTimer.current = setTimeout(preloadEntry, PRELOAD_DELAY_MS);
  };
  return { schedulePreload, clearPreload };
}

/** Mount actions on first hover or focus. Keep them mounted while the pointer moves into Snooze. */
function SessionRowSurface({
  children,
  actions,
  tooltipKey,
  ...hover
}: {
  children: ReactElement;
  actions: ReactElement | null;
  tooltipKey: number;
  onPointerEnter: (event: PointerEvent) => void;
  onPointerLeave: () => void;
}): ReactElement {
  const [showActions, setShowActions] = useState(false);
  const mountActions = showActions ? undefined : () => setShowActions(true);
  return (
    <div
      className="group/session-row relative"
      {...hover}
      onPointerOver={mountActions}
      onFocus={mountActions}
    >
      {children}
      {showActions && actions && (
        <TooltipProvider key={tooltipKey} disableHoverableContent>
          {actions}
        </TooltipProvider>
      )}
    </div>
  );
}

/** Hover shows details; ArrowRight or Tab enters the preview without opening the session. */
export function SessionEntryPreview({
  entry,
  isVisible,
  onOpen,
  renderActions,
  children,
}: {
  entry: SessionNavigationEntry;
  isVisible: boolean;
  onOpen: (entry: SessionNavigationEntry, target?: SessionNavigationTarget) => void;
  renderActions?: (events: RowActionEvents) => ReactElement | null;
  children: ReactElement;
}): ReactElement {
  const controller = useRequiredContext(PreviewContext, "SessionEntryPreview");
  const {
    open: openPreview,
    close: closePreview,
    pin: pinPreview,
    registerRow,
    leaveRow,
    focusRow,
  } = controller;
  const previewOpen = useSyncExternalStore(controller.subscribe, () =>
    controller.isOpen(entry.key),
  );
  const { schedulePreload, clearPreload } = useRowHistoryPreload(entry, isVisible);
  const [menuOpen, setMenuOpen] = useState(false);
  const [tooltipKey, setTooltipKey] = useState(0);
  const setUnread = useSetSessionUnread();
  const open = !menuOpen && previewOpen;
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);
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
  const clearTimers = useCallback(() => {
    clearTimer();
    clearPreload();
  }, [clearPreload, clearTimer]);
  const close = useCallback(() => {
    clearTimers();
    interacting.current = false;
    closePreview(entry.key);
  }, [clearTimers, closePreview, entry.key]);
  const escape = () => {
    // The pointer can be over a different row from the one with keyboard focus.
    controller.cancelHover();
    close();
  };
  useEffect(() => close, [close]);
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
  const restoreFocus = useCallback(
    (event: Event) => {
      event.preventDefault();
      focusRow(entry.key);
    },
    [entry.key, focusRow],
  );
  useLayoutEffect(() => {
    const unregister = registerRow(entry.key, {
      focus: () => {
        clearTimers();
        suppressFocus.current = true;
        anchor.current?.focus({ preventScroll: true });
      },
      element: () => anchor.current,
      cancelHover: () => {
        clearTimers();
        // Reset the Radix provider to cancel a pending tooltip as well as a visible one.
        setTooltipKey((key) => key + 1);
      },
      dismiss: (returnFocus) => {
        if (!returnFocus) keyboard.current = false;
        close();
      },
    });
    const row = anchor.current;
    return () => {
      unregister();
      if (!row) return;
      const focused = row.contains(document.activeElement);
      leaveRow(entry.key, row);
      // A focused row that leaves hands the focus to its row in another group, or to its place.
      if (focused) focusRow(entry.key);
    };
  }, [clearTimers, close, entry.key, focusRow, leaveRow, registerRow]);
  const hover = {
    onPointerEnter(event: PointerEvent) {
      if (event.pointerType === "touch" || menuOpen) return;
      // React also sends enter events from the Snooze menu in its portal.
      if (!(event.target instanceof Node) || !event.currentTarget.contains(event.target)) return;
      if (renderActions) controller.setHovered(entry.key);
      clearTimer();
      // Closing a modal can expose a row under a stationary pointer after focus returns.
      if (
        open ||
        (renderActions &&
          event.nativeEvent.relatedTarget === document.body &&
          document.activeElement === anchor.current)
      )
        return;
      schedulePreload();
      timer.current = setTimeout(() => {
        keyboard.current = false;
        openPreview(entry.key);
      }, 180);
    },
    onPointerLeave() {
      if (renderActions) controller.setHovered(null);
      clearPreload();
      scheduleClose();
    },
  };
  const actions = useMemo(() => {
    if (!renderActions) return null;
    // A different row can own a pinned preview while this row waits to open.
    const dismiss = (returnFocus: boolean) => {
      clearTimers();
      controller.dismissActive(returnFocus);
    };
    return renderActions({
      onActivate: () => dismiss(false),
      onEscapeKeyDown: () => dismiss(true),
      onCancelAutoFocus: restoreFocus,
    });
  }, [clearTimers, controller, renderActions, restoreFocus]);
  const navigation = (
    <PopoverAnchor
      asChild
      ref={anchor}
      data-session-row={entry.key}
      aria-haspopup="dialog"
      aria-expanded={open}
      aria-controls={open ? `${titleId}-preview` : undefined}
      onPointerEnter={renderActions ? undefined : hover.onPointerEnter}
      onPointerLeave={() => {
        pressed.current = false;
        if (!renderActions) hover.onPointerLeave();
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
          schedulePreload();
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
        } else if (event.key === "Escape") escape();
      }}
      onClickCapture={() => {
        close();
        if (isVisible) setUnread(entry, false);
      }}
    >
      <ContextMenuTrigger asChild>{children}</ContextMenuTrigger>
    </PopoverAnchor>
  );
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
        {renderActions ? (
          <SessionRowSurface actions={actions} tooltipKey={tooltipKey} {...hover}>
            {navigation}
          </SessionRowSurface>
        ) : (
          navigation
        )}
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
          onPointerDownOutside={(event) => {
            // Radix can dismiss on pointerdown before the action receives its click.
            if (event.target instanceof Element && event.target.closest("[data-row-action]"))
              keyboard.current = false;
          }}
          onFocusOutside={(event) => {
            if (event.target === anchor.current) event.preventDefault();
          }}
          onEscapeKeyDown={escape}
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
