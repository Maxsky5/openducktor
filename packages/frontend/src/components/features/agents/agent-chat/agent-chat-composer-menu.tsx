import { LoaderCircle, Search } from "lucide-react";
import { type ReactElement, type ReactNode, useLayoutEffect, useRef, useState } from "react";
import { cn } from "@/lib/utils";

type AgentChatComposerMenuProps = {
  listboxId: string;
  label: string;
  activeIndex: number;
  items: readonly unknown[];
  /**
   * What the menu reads now, such as `Searching files`, or null. It shows in the header, so the
   * rows of the menu never move while a read runs.
   */
  loading?: string | null | undefined;
  /** Rows can load after others show, so the menu then keeps one height until it closes. */
  keepsHeight?: boolean;
  feedback: ReactNode;
  children: ReactNode;
};

export function AgentChatComposerMenu({
  listboxId,
  label,
  activeIndex,
  items,
  loading = null,
  keepsHeight = false,
  feedback,
  children,
}: AgentChatComposerMenuProps): ReactElement {
  const listRef = useRef<HTMLDivElement>(null);
  const itemCount = items.length;
  const [hasLateRows, setHasLateRows] = useState(false);
  if (keepsHeight && loading !== null && itemCount > 0 && !hasLateRows) setHasLateRows(true);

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
        className={cn(
          "hide-scrollbar flex max-h-[min(16rem,40vh)] flex-col overflow-y-auto overscroll-contain scroll-auto",
          hasLateRows && "min-h-[min(16rem,40vh)]",
        )}
      >
        {children}
      </div>
    </div>
  );
}

export function AgentChatComposerMenuEmptyState({ title }: { title: string }): ReactElement {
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

export function AgentChatComposerMenuSectionHeader({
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

export function AgentChatComposerMenuRow({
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
