import { plural } from "@openducktor/frontend-core/lib/plural";
import {
  SUBAGENT_ROW_STATES,
  subagentIndentLevel,
} from "@openducktor/frontend-core/sessions/session-view/subagent-list";
import type { SubagentTreeItem } from "@openducktor/frontend-core/sessions/session-view/subagent-tree";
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
import { childState, nativeRow, type NativeRow, type SessionChildRow } from "./session-child-rows";
import { useChildTabs } from "./session-child-tabs";

const ROW_HEIGHT = 34;
/** The left padding of a row, before its indent. */
const ROW_PADDING = 8;
const INDENT = 16;
/** The center of the status dot of a row, from its indent and from its top. */
const DOT_X = 15;
const DOT_Y = 16;
/** An elbow ends this far after the indent of its row, before the dot. */
const ELBOW_END = 4;

const nativeRows = new WeakMap<SubagentTreeItem, NativeRow>();

const nativeRowOf = (row: SubagentTreeItem): NativeRow => {
  let native = nativeRows.get(row);
  if (!native) {
    native = nativeRow(row.meta, row.parent, () => row.pendingCount);
    nativeRows.set(row, native);
  }
  return native;
};

const indentOf = (depth: number) => subagentIndentLevel(depth) * INDENT;

/**
 * The x position of the connector line of a level, below the status dot of its parent row. Deeper
 * levels share the column of level 3, because they keep its indent.
 */
const guideX = (level: number) => ROW_PADDING + (subagentIndentLevel(level) - 1) * INDENT + DOT_X;

type Guides = { continues: boolean; ancestors: readonly number[] };

/** The connector lines of a row: vertical lines, each full or to the middle, and its elbow. */
export const treeConnectors = (depth: number, guide: Guides) => {
  if (depth === 0) return { lines: [], elbow: null };
  const own = guideX(depth);
  const columns = new Set(guide.ancestors.map(guideX));
  const lines = [...columns].filter((left) => left !== own).map((left) => ({ left, full: true }));
  lines.push({ left: own, full: guide.continues || columns.has(own) });
  return { lines, elbow: { left: own, width: ROW_PADDING + indentOf(depth) + ELBOW_END - own } };
};

/**
 * For each row: whether a later sibling follows it, and the levels of the ancestors whose
 * siblings follow them. These rows draw their connector lines through this row.
 */
const treeGuides = (rows: readonly SubagentTreeRow[]): Guides[] => {
  const guides: Guides[] = [];
  // The levels that have a later sibling below the current row.
  const later: boolean[] = [];
  for (let index = rows.length - 1; index >= 0; index -= 1) {
    const { depth } = rows[index]!;
    const ancestors: number[] = [];
    for (let level = 1; level < depth; level += 1) if (later[level]) ancestors.push(level);
    guides[index] = { continues: later[depth] === true, ancestors };
    later[depth] = true;
    later.length = depth + 1;
  }
  return guides;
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

function TreeConnectorLines({ depth, guide }: { depth: number; guide: Guides }): ReactElement {
  const { lines, elbow } = treeConnectors(depth, guide);
  return (
    <>
      {lines.map((line) => (
        <span
          key={line.left}
          aria-hidden="true"
          className="absolute top-0 w-px bg-muted-foreground/40"
          style={{ left: line.left, height: line.full ? "100%" : DOT_Y }}
        />
      ))}
      {elbow && (
        <span
          aria-hidden="true"
          className="absolute h-px bg-muted-foreground/40"
          style={{ ...elbow, top: DOT_Y }}
        />
      )}
    </>
  );
}

/** The subagents of one subagent did not load. */
function ChildrenFailedRow({
  reason,
  onRetry,
}: {
  reason: string;
  onRetry: () => void;
}): ReactElement {
  return (
    <div
      role="alert"
      className="flex h-8 min-w-0 items-center gap-2 rounded-lg bg-destructive/10 px-2.5 text-[12px] text-destructive"
    >
      <span className="min-w-0 flex-1 truncate" title={reason}>
        Could not load subagents. {reason}
      </span>
      <Button type="button" variant="ghost" size="xs" onClick={onRetry}>
        Retry
      </Button>
    </div>
  );
}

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
  return (
    <div style={style} className="relative px-2 pb-0.5" role="none">
      <TreeConnectorLines depth={row.depth} guide={guides[index]!} />
      <div style={{ paddingLeft: indentOf(row.depth) }}>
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
          <ChildrenFailedRow reason={row.reason} onRetry={row.retry} />
        )}
      </div>
    </div>
  );
}

const rowKey = (index: number, { rows }: RowProps) => rows[index]?.key ?? index;

/** The counts by state and the total, such as "2 running · 48 done · 50 subagents". */
export const formatSubagentCounts = (counts: SubagentTreeCounts): string =>
  [
    ...SUBAGENT_ROW_STATES.filter((state) => counts[state] > 0).map(
      (state) => `${counts[state]} ${childState[state].label.toLowerCase()}`,
    ),
    plural(counts.total, "subagent"),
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

/** Moves the focus between the subagent rows of a tree. One row at a time takes part in Tab. */
const useTreeFocus = (rows: readonly SubagentTreeRow[]) => {
  const listRef = useListRef(null);
  const [focusedIndex, setFocusedIndex] = useState(0);
  const [focusRequest, setFocusRequest] = useState<number | null>(null);
  // The focus stays on a subagent row, also when rows leave or a failure row comes first.
  const focusIndex =
    rows[focusedIndex]?.kind === "subagent" ? focusedIndex : nextTreeItem(rows, -1, 1);
  const onFocusRow = useCallback((index: number) => {
    setFocusedIndex(index);
    setFocusRequest(null);
  }, []);
  const onKeyDown = (event: KeyboardEvent) => {
    const index = keyTarget(rows, focusIndex, event.key);
    if (index === null) return;
    event.preventDefault();
    if (index === focusIndex) return;
    setFocusRequest(index);
    setFocusedIndex(index);
    listRef.current?.scrollToRow({ index, align: "smart" });
  };
  return { listRef, focusIndex, focusRequest, onFocusRow, onKeyDown };
};

/**
 * The Subagents tab: the subagents of the session that the page shows, and their subagents at all
 * depths. A row opens its subagent in the panel of this tab. It renders only the rows near its
 * visible area.
 */
export function SessionSubagentsTab({ panel }: { panel: PanelId }): ReactElement | null {
  const tabs = useChildTabs();
  const open = tabs?.open;
  const onOpen = useCallback((row: SessionChildRow) => open?.(row, panel), [open, panel]);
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
  const guides = useMemo(() => treeGuides(tree.rows), [tree.rows]);
  const { listRef, onKeyDown, ...focus } = useTreeFocus(tree.rows);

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
              ...focus,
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
