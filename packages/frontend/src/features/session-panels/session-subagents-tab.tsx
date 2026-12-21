import {
  type SubagentTreeCounts,
  type SubagentTreeRoot,
  type SubagentTreeRow,
  useSubagentTree,
} from "@openducktor/frontend-core/sessions/session-view/use-subagent-tree";
import {
  type KeyboardEvent,
  type ReactElement,
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import { List, type RowComponentProps, useListRef } from "react-window";
import { Button } from "@/components/ui/button";
import { Spinner } from "@/components/ui/spinner";
import type { PanelId } from "./panel-tab-kinds";
import { SessionChildRowButton } from "./session-child-list";
import {
  childState,
  nativeRowWithPending,
  type NativeRow,
  type SessionChildRow,
} from "./session-child-rows";
import { useChildTabs } from "./session-child-tabs";

const ROW_HEIGHT = 34;
/** The y position of the status dot of a row, where its connector line turns to it. */
const DOT_Y = 16;
const INDENT = 16;
/** Deeper levels keep the indent of this level. */
const MAX_INDENT_LEVEL = 3;

type SubagentTreeItem = Extract<SubagentTreeRow, { kind: "subagent" }>;

const nativeRows = new WeakMap<SubagentTreeItem, NativeRow>();

const nativeRowOf = (row: SubagentTreeItem): NativeRow => {
  let native = nativeRows.get(row);
  if (!native) {
    native = nativeRowWithPending(row.meta, row.parent, row.pendingCount);
    nativeRows.set(row, native);
  }
  return native;
};

const indentOf = (depth: number) => Math.min(depth, MAX_INDENT_LEVEL) * INDENT;

/** The left padding of a row, before its indent. */
const ROW_PADDING = 8;

/**
 * The x position of the connector line of a level, below the status dot of its parent row. Deeper
 * levels share the column of level 3, because they keep its indent.
 */
const guideX = (level: number) =>
  ROW_PADDING + indentOf(Math.min(level, MAX_INDENT_LEVEL) - 1) + 15;

type Guides = { continues: boolean; ancestors: readonly number[] };

/** The connector lines of a row: vertical lines, each full or to the middle, and its elbow. */
export const treeConnectors = (depth: number, guide: Guides) => {
  if (depth === 0) return { lines: [], elbow: null };
  const own = guideX(depth);
  const columns = new Set(guide.ancestors.map(guideX));
  const lines = [...columns].filter((left) => left !== own).map((left) => ({ left, full: true }));
  lines.push({ left: own, full: guide.continues || columns.has(own) });
  return { lines, elbow: { left: own, width: ROW_PADDING + indentOf(depth) - own + 4 } };
};

/**
 * For each row: whether a later sibling follows it, and the levels of the ancestors whose
 * siblings follow them. These rows draw their connector lines through this row.
 */
const treeGuides = (rows: readonly SubagentTreeRow[]): Guides[] => {
  const continues: boolean[] = [];
  const seen: boolean[] = [];
  for (let index = rows.length - 1; index >= 0; index -= 1) {
    const { depth } = rows[index]!;
    continues[index] = seen[depth] === true;
    seen[depth] = true;
    seen.length = depth + 1;
  }
  const open: boolean[] = [];
  return rows.map((row, index) => {
    const ancestors: number[] = [];
    for (let level = 1; level < row.depth; level += 1) if (open[level]) ancestors.push(level);
    open[row.depth] = continues[index]!;
    open.length = row.depth + 1;
    return { continues: continues[index]!, ancestors };
  });
};

type RowProps = {
  rows: readonly SubagentTreeRow[];
  guides: readonly Guides[];
  focusIndex: number;
  /** The row that takes the focus when it renders, after a key moved the focus to it. */
  focusRequest: number | null;
  onFocusRow: (index: number) => void;
  onOpen: (row: SessionChildRow) => void;
};

function TreeRow({
  index,
  style,
  rows,
  guides,
  focusIndex,
  focusRequest,
  onFocusRow,
  onOpen,
}: RowComponentProps<RowProps>): ReactElement {
  const row = rows[index]!;
  const button = useRef<HTMLButtonElement>(null);
  // A row far from the visible area renders after the list scrolls to it.
  useEffect(() => {
    if (focusRequest === index) button.current?.focus();
  }, [focusRequest, index]);
  const connectors = treeConnectors(row.depth, guides[index]!);
  const indent = indentOf(row.depth);
  return (
    <div style={style} className="relative px-2 pb-0.5" role="none">
      {connectors.lines.map((line) => (
        <span
          key={line.left}
          aria-hidden="true"
          className="absolute top-0 w-px bg-muted-foreground/40"
          style={{ left: line.left, height: line.full ? "100%" : DOT_Y }}
        />
      ))}
      {connectors.elbow && (
        <span
          aria-hidden="true"
          className="absolute h-px bg-muted-foreground/40"
          style={{ ...connectors.elbow, top: DOT_Y }}
        />
      )}
      <div style={{ paddingLeft: indent }}>
        {row.kind === "subagent" ? (
          <SessionChildRowButton
            row={nativeRowOf(row)}
            onOpen={onOpen}
            compact
            role="treeitem"
            aria-level={row.depth + 1}
            tabIndex={index === focusIndex ? 0 : -1}
            ref={button}
            onFocus={() => onFocusRow(index)}
          />
        ) : (
          <div
            role="alert"
            className="flex h-8 min-w-0 items-center gap-2 rounded-lg bg-destructive/10 px-2.5 text-[12px] text-destructive"
          >
            <span className="min-w-0 flex-1 truncate" title={row.reason}>
              Could not load subagents. {row.reason}
            </span>
            <Button type="button" variant="ghost" size="xs" onClick={row.retry}>
              Retry
            </Button>
          </div>
        )}
      </div>
    </div>
  );
}

const rowKey = (index: number, { rows }: RowProps) => rows[index]?.key ?? index;

const COUNT_ORDER = [
  "running",
  "waiting_for_input",
  "done",
  "failed",
  "cancelled",
  "unknown",
] as const;

/** The counts by state and the total, such as "2 running · 48 done · 50 subagents". */
export const formatSubagentCounts = (counts: SubagentTreeCounts): string =>
  [
    ...COUNT_ORDER.filter((state) => counts[state] > 0).map(
      (state) => `${counts[state]} ${childState[state].label.toLowerCase()}`,
    ),
    `${counts.total} ${counts.total === 1 ? "subagent" : "subagents"}`,
  ].join(" · ");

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

/**
 * The Subagents tab: the subagents of the session that the page shows, and their subagents at all
 * depths. A row opens its subagent in the panel of this tab. It renders only the rows near its
 * visible area.
 */
export function SessionSubagentsTab({ panel }: { panel: PanelId }): ReactElement | null {
  const tabs = useChildTabs();
  const open = tabs?.open;
  const onOpen = useCallback((row: SessionChildRow) => open?.(row, { panel }), [open, panel]);
  if (!tabs) return null;
  return <SubagentTreeView root={tabs.subagentRoot} onOpen={onOpen} />;
}

/** The subagent tree of a session. It renders only the rows near its visible area. */
export function SubagentTreeView({
  root,
  onOpen,
}: {
  root: SubagentTreeRoot | null;
  onOpen: (row: SessionChildRow) => void;
}): ReactElement {
  const tree = useSubagentTree(root);
  const listRef = useListRef(null);
  const [focusIndex, setFocusIndex] = useState(0);
  const [focusRequest, setFocusRequest] = useState<number | null>(null);
  const guides = useMemo(() => treeGuides(tree.rows), [tree.rows]);
  const onFocusRow = useCallback((index: number) => {
    setFocusIndex(index);
    setFocusRequest(null);
  }, []);
  // The focus stays on a subagent row, also when rows leave or a failure row comes first.
  const shownFocusIndex =
    tree.rows[focusIndex]?.kind === "subagent" ? focusIndex : nextTreeItem(tree.rows, -1, 1);
  const moveFocus = (index: number) => {
    if (index === shownFocusIndex) return;
    setFocusRequest(index);
    setFocusIndex(index);
    listRef.current?.scrollToRow({ index, align: "smart" });
  };
  const onKeyDown = (event: KeyboardEvent) => {
    const next = keyTarget(tree.rows, shownFocusIndex, event.key);
    if (next === null) return;
    event.preventDefault();
    moveFocus(next);
  };

  if (tree.status.kind === "loading") {
    return (
      <div
        role="status"
        className="flex h-full items-center justify-center gap-2 text-sm text-muted-foreground"
      >
        <Spinner className="size-4" />
        Loading subagents…
      </div>
    );
  }
  if (tree.status.kind === "failed") {
    return (
      <div className="flex h-full flex-col items-center justify-center gap-3 p-6 text-center">
        <p role="alert" className="max-w-80 text-sm text-destructive">
          Could not load the subagents. {tree.status.reason}
        </p>
        <Button type="button" variant="outline" size="sm" onClick={tree.status.retry}>
          Retry
        </Button>
      </div>
    );
  }
  return (
    <div className="flex h-full min-h-0 flex-col">
      {tree.notice && (
        <p className="shrink-0 border-b border-border px-3 py-2 text-xs text-muted-foreground">
          {tree.notice}
        </p>
      )}
      {tree.rows.length === 0 ? (
        <p className="flex flex-1 items-center justify-center text-sm text-muted-foreground">
          No subagents yet
        </p>
      ) : (
        <>
          <List
            role="tree"
            aria-label="Subagents"
            className="h-0 min-h-0 flex-1 py-1.5"
            listRef={listRef}
            defaultHeight={400}
            rowComponent={TreeRow}
            rowCount={tree.rows.length}
            rowHeight={ROW_HEIGHT}
            rowKey={rowKey}
            rowProps={{
              rows: tree.rows,
              guides,
              focusIndex: shownFocusIndex,
              focusRequest,
              onFocusRow,
              onOpen,
            }}
            overscanCount={8}
            onKeyDown={onKeyDown}
          />
          <p className="shrink-0 border-t border-border px-3 py-1.5 text-[11px] tabular-nums text-muted-foreground">
            {formatSubagentCounts(tree.counts)}
          </p>
        </>
      )}
    </div>
  );
}
