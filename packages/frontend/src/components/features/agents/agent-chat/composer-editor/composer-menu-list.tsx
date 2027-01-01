import { LoaderCircle, Search } from "lucide-react";
import { type ReactElement, type ReactNode, useLayoutEffect, useRef } from "react";
import { Button } from "@/components/ui/button";
import { cn } from "@/lib/utils";

/** The DOM ID of a row, which the editor names as its active descendant. */
export const composerMenuOptionId = (listboxId: string, index: number): string =>
  `${listboxId}-option-${index}`;

type ComposerMenuListProps = {
  listboxId: string;
  label: string;
  activeIndex: number;
  items: readonly unknown[];
  /**
   * What the menu reads now, such as `Searching files`, or null. It shows in the header, so the
   * rows of the menu never move while a read runs.
   */
  loading: string | null;
  /** More rows load after the shown rows. */
  loadsLateRows: boolean;
  /** Names the open menu with its query. */
  menuKey: string;
  feedback: ReactNode;
  children: ReactNode;
};

export function ComposerMenuList({
  listboxId,
  label,
  activeIndex,
  items,
  loading,
  loadsLateRows,
  menuKey,
  feedback,
  children,
}: ComposerMenuListProps): ReactElement {
  const listRef = useRef<HTMLDivElement>(null);
  const itemCount = items.length;
  const lastListRef = useRef({
    menuKey,
    loadsLateRows: false,
    itemCount: 0,
    height: 0,
    keepsHeight: false,
  });

  // The menu grows upward from the composer. When late rows arrive, the list keeps its height until
  // the query changes, so no shown row moves. The user scrolls to the late rows.
  useLayoutEffect(() => {
    const list = listRef.current;
    if (!list) return;
    const last = lastListRef.current;
    const hasLateRows = last.loadsLateRows && last.itemCount > 0 && itemCount > last.itemCount;
    const keepsHeight = last.menuKey === menuKey && (last.keepsHeight || hasLateRows);
    list.style.height = keepsHeight ? `${last.height}px` : "";
    const { height } = list.getBoundingClientRect();
    lastListRef.current = { menuKey, loadsLateRows, itemCount, height, keepsHeight };
  }, [itemCount, items, loadsLateRows, menuKey]);

  useLayoutEffect(() => {
    const list = listRef.current;
    if (!list) {
      return;
    }
    if (activeIndex === 0) {
      list.scrollTop = 0;
      return;
    }
    const activeRow = list.querySelector<HTMLElement>('[aria-selected="true"]');
    if (!activeRow) {
      return;
    }

    // Scroll before paint; scrollIntoView can also move the chat or page.
    const viewport = list.getBoundingClientRect();
    const row = activeRow.getBoundingClientRect();
    const top = viewport.top + list.clientTop;
    const bottom = top + list.clientHeight;
    if (row.top < top || row.height > list.clientHeight) {
      list.scrollTop += row.top - top;
    } else if (row.bottom > bottom) {
      list.scrollTop += row.bottom - bottom;
    }
  }, [activeIndex, items]);

  return (
    <div className="absolute bottom-full left-0 z-20 mb-2 w-full max-w-md overflow-hidden rounded-xl border border-border bg-popover text-popover-foreground shadow-lg">
      <div className="flex items-center justify-between border-b border-border px-3 py-2 text-xs text-muted-foreground">
        <span className="flex min-w-0 items-center gap-2">
          <span className="font-medium">{label}</span>
          {loading ? (
            <span role="status" className="inline-flex min-w-0 items-center gap-1.5">
              <LoaderCircle aria-hidden="true" className="size-3.5 shrink-0 animate-spin" />
              <span className="truncate">{loading}</span>
            </span>
          ) : null}
        </span>
        {itemCount > 0 ? (
          <span>
            {activeIndex + 1} / {itemCount}
          </span>
        ) : null}
      </div>
      {feedback}
      <div
        ref={listRef}
        id={listboxId}
        role="listbox"
        aria-label={label}
        aria-busy={loading !== null || undefined}
        className="hide-scrollbar flex max-h-[min(16rem,40vh)] flex-col overflow-y-auto overscroll-contain scroll-auto"
      >
        {children}
      </div>
    </div>
  );
}

/** A button of a menu notice keeps the focus in the editor, so the menu stays open until the action runs. */
export function ComposerMenuButton({
  label,
  onClick,
}: {
  label: string;
  onClick: () => void;
}): ReactElement {
  return (
    <Button
      type="button"
      size="sm"
      variant="outline"
      className="h-7 shrink-0 px-2"
      onPointerDown={(event) => event.preventDefault()}
      onClick={onClick}
    >
      {label}
    </Button>
  );
}

/** A failed read of the menu rows. */
export function ComposerMenuError({
  message,
  retry,
}: {
  message: string;
  retry: (() => void) | null;
}): ReactElement {
  return (
    <div
      role="alert"
      className="flex items-center justify-between gap-2 border-b border-border px-3 py-2 text-sm text-destructive"
    >
      <span className="min-w-0 wrap-anywhere">{message}</span>
      {retry ? <ComposerMenuButton label="Retry" onClick={retry} /> : null}
    </div>
  );
}

export function ComposerMenuEmptyState({ title }: { title: string }): ReactElement {
  return (
    <div role="status" className="flex items-center gap-3 px-4 py-5">
      <span
        aria-hidden="true"
        className="flex size-9 shrink-0 items-center justify-center rounded-lg bg-muted text-muted-foreground"
      >
        <Search className="size-4" />
      </span>
      <div className="min-w-0">
        <p className="text-sm font-medium">{title}</p>
        <p className="mt-0.5 text-xs text-muted-foreground">
          Try a different name or clear your search.
        </p>
      </div>
    </div>
  );
}

export function ComposerMenuSectionHeader({
  label,
  isFirst,
}: {
  label: string;
  isFirst: boolean;
}): ReactElement {
  return (
    <div
      role="presentation"
      className={cn(
        "px-3 pt-2 pb-1 text-[11px] font-medium uppercase tracking-wide text-muted-foreground",
        !isFirst && "mt-1 border-t border-border/70",
      )}
    >
      {label}
    </div>
  );
}

export function ComposerMenuRow({
  optionId,
  isActive,
  onSelect,
  className,
  children,
}: {
  optionId: string;
  isActive: boolean;
  onSelect: () => void;
  className?: string | undefined;
  children: ReactNode;
}): ReactElement {
  return (
    <button
      id={optionId}
      role="option"
      aria-selected={isActive}
      tabIndex={-1}
      type="button"
      className={cn(
        "flex w-full shrink-0 gap-3 px-3 py-2 text-left",
        isActive ? "bg-selected-surface" : "hover:bg-muted/80",
        className,
      )}
      onPointerDown={(event) => {
        event.preventDefault();
        onSelect();
      }}
    >
      {children}
    </button>
  );
}
