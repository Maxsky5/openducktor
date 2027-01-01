import type { SubagentTreeRow } from "@openducktor/frontend-core/sessions/session-view/use-subagent-tree";
import {
  type FocusEvent,
  type KeyboardEvent,
  type RefObject,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import { useListRef } from "react-window";
import { useStore } from "zustand";
import { createStore, type StoreApi } from "zustand/vanilla";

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

type RowRange = { startIndex: number; stopIndex: number };

/** The focus of a tree. Its rows read it, so a change renders only the rows that it touches. */
export type SubagentTreeFocus = {
  /** The key of the entry row, the one row that takes part in Tab. */
  entryKey: StoreApi<string | null>;
  /** True until the focus leaves the tree for another element. A row that leaves keeps it true. */
  hasFocus: RefObject<boolean>;
};

/**
 * Makes a row the entry row when it takes the focus, and gives it the focus of the tree when it
 * becomes the entry row, or renders as the entry row after the list scrolled to it.
 */
export const useSubagentRowFocus = ({ entryKey, hasFocus }: SubagentTreeFocus, key: string) => {
  const ref = useRef<HTMLButtonElement>(null);
  const isEntry = useStore(entryKey, (entry) => entry === key);
  useLayoutEffect(() => {
    if (!isEntry || !hasFocus.current) return;
    // The last entry row can leave the page with the focus. Never take the focus from a control
    // outside the rows.
    const active = document.activeElement;
    if (active === document.body || active?.getAttribute("role") === "treeitem") {
      ref.current?.focus({ preventScroll: true });
    }
  }, [hasFocus, isEntry]);
  return { ref, tabIndex: isEntry ? 0 : -1, onFocus: () => entryKey.setState(key, true) };
};

/**
 * Moves the focus between the subagent rows of a tree. The list renders only the rows near its
 * visible area, so the nearest visible row becomes the entry row when a reorder or a scroll takes
 * the last one away.
 */
export const useSubagentTreeFocus = (rows: readonly SubagentTreeRow[]) => {
  const listRef = useListRef(null);
  const [entryKey] = useState(() => createStore<string | null>(() => null));
  const hasFocus = useRef(false);
  const focus = useMemo<SubagentTreeFocus>(() => ({ entryKey, hasFocus }), [entryKey]);
  const lastIndex = useRef(0);
  const entryIndex = () => rows.findIndex(({ key }) => key === entryKey.getState());

  const onKeyDown = (event: KeyboardEvent) => {
    const from = entryIndex();
    const index = keyTarget(rows, from, event.key);
    if (index === null) return;
    event.preventDefault();
    if (index === from) return;
    hasFocus.current = true;
    entryKey.setState(rows[index]!.key, true);
    listRef.current?.scrollToRow({ index, align: "smart" });
  };

  // The list calls this after each change of the rows, and after each scroll that changes its range.
  const onRowsRendered = (_visible: RowRange, rendered: RowRange) => {
    const index = entryIndex();
    let isRendered = index >= rendered.startIndex && index <= rendered.stopIndex;
    const list = listRef.current?.element;
    if (!isRendered && list) {
      // The list reports its old range until it makes room for added rows, so read its position.
      const first = Math.floor(list.scrollTop / ROW_HEIGHT);
      const last = Math.floor((list.scrollTop + list.clientHeight) / ROW_HEIGHT);
      // One row less than the list renders, because its height leaves out its padding.
      const margin = OVERSCAN_ROWS - 1;
      isRendered = index >= 0 && index >= first - margin && index <= last + margin;
      if (!isRendered) {
        const entry = nearestTreeItem(rows, lastIndex.current, first, last);
        if (entry) entryKey.setState(entry.key, true);
      }
    }
    if (isRendered) lastIndex.current = index;
  };

  const listProps = {
    listRef,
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
  return { focus, listProps };
};
