import type { SubagentTreeRow } from "@openducktor/frontend-core/sessions/session-view/use-subagent-tree";
import { type FocusEvent, type KeyboardEvent, useCallback, useRef, useState } from "react";
import { useListRef } from "react-window";

export const ROW_HEIGHT = 34;
/** The rows that the list renders before and after its visible rows. */
export const OVERSCAN_ROWS = 8;

const nextTreeItem = (rows: readonly SubagentTreeRow[], from: number, step: 1 | -1): number => {
  for (let index = from + step; index >= 0 && index < rows.length; index += step) {
    if (rows[index]!.kind === "subagent") return index;
  }
  return from;
};

/** The row that a tree key moves the focus to, or null for another key. */
const keyTarget = (rows: readonly SubagentTreeRow[], from: number, key: string): number | null => {
  if (key === "ArrowDown") return nextTreeItem(rows, from, 1);
  if (key === "ArrowUp") return nextTreeItem(rows, from, -1);
  if (key === "Home") return nextTreeItem(rows, -1, 1);
  if (key === "End") return nextTreeItem(rows, rows.length, -1);
  return null;
};

/** The subagent row that is nearest to the index, among the rows from `first` to `last`. */
const nearestTreeItem = (
  rows: readonly SubagentTreeRow[],
  index: number,
  first: number,
  last: number,
): SubagentTreeRow | undefined => {
  const from = Math.min(Math.max(index, first), last);
  return rows
    .slice(first, last + 1)
    .map((row, offset) => ({ row, distance: Math.abs(first + offset - from) }))
    .filter(({ row }) => row.kind === "subagent")
    .toSorted((left, right) => left.distance - right.distance)[0]?.row;
};

/**
 * Moves the focus between the subagent rows of a tree. One row at a time, the entry row, takes part
 * in Tab. The list renders only the rows near its visible area, so the nearest visible row becomes
 * the entry row when a reorder or a scroll takes the last one away.
 */
export const useSubagentTreeFocus = (rows: readonly SubagentTreeRow[]) => {
  const listRef = useListRef(null);
  const [focusedKey, setFocusedKey] = useState<string | null>(null);
  /** True until the focus leaves the tree for another element. A row that leaves keeps it true. */
  const hasFocus = useRef(false);
  const lastIndex = useRef(0);
  const focusedIndex = focusedKey === null ? -1 : rows.findIndex(({ key }) => key === focusedKey);
  const focusIndex = focusedIndex >= 0 ? focusedIndex : nextTreeItem(rows, -1, 1);
  const focusKey = rows[focusIndex]?.key ?? null;
  const onFocusRow = useCallback((key: string) => setFocusedKey(key), []);

  const onKeyDown = (event: KeyboardEvent) => {
    const index = keyTarget(rows, focusIndex, event.key);
    if (index === null) return;
    event.preventDefault();
    if (index === focusIndex) return;
    hasFocus.current = true;
    setFocusedKey(rows[index]!.key);
    listRef.current?.scrollToRow({ index, align: "smart" });
  };

  // The list calls this after each render of the tree, and after each scroll that changes its rows.
  const onRowsRendered = () => {
    const list = listRef.current?.element;
    if (!list) return;
    // Read the scroll position. The list reports old rows until it makes room for added rows.
    const first = Math.floor(list.scrollTop / ROW_HEIGHT);
    const last = Math.floor((list.scrollTop + list.clientHeight) / ROW_HEIGHT);
    // One row less than the list renders, because its height leaves out its padding.
    const margin = OVERSCAN_ROWS - 1;
    if (focusIndex < first - margin || focusIndex > last + margin) {
      const entry = nearestTreeItem(rows, lastIndex.current, first, last);
      if (entry) setFocusedKey(entry.key);
      return;
    }
    lastIndex.current = focusIndex;
    // A key press or a new entry row moves the focus to it. Never take the focus from a control
    // outside the rows.
    const active = document.activeElement;
    const isFree = active === document.body || active?.getAttribute("role") === "treeitem";
    if (!hasFocus.current || !isFree) return;
    const entry = list.querySelector<HTMLElement>('[role="treeitem"][tabindex="0"]');
    if (entry !== active) entry?.focus({ preventScroll: true });
  };

  const listProps = {
    onKeyDown,
    onRowsRendered,
    onFocus: () => {
      hasFocus.current = true;
    },
    // An inactive window also sends a blur, and the row stays the active element.
    onBlur: (event: FocusEvent) => {
      hasFocus.current = event.target === document.activeElement;
    },
  };
  return { listRef, focusKey, onFocusRow, listProps };
};
