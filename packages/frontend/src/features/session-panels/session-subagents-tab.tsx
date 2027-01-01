import { sameItems } from "@openducktor/frontend-core/lib/same-items";
import type { SubagentTreeItem } from "@openducktor/frontend-core/sessions/session-view/subagent-tree";
import {
  type SubagentTreeRoot,
  type SubagentTreeRow,
  useSubagentTree,
} from "@openducktor/frontend-core/sessions/session-view/use-subagent-tree";
import {
  type FocusEvent,
  type KeyboardEvent,
  memo,
  type ReactElement,
  useCallback,
  useMemo,
  useReducer,
  useRef,
  useState,
} from "react";
import { List, type RowComponentProps, useListRef } from "react-window";
import { Button } from "@/components/ui/button";
import { Spinner } from "@/components/ui/spinner";
import type { PanelId } from "./panel-tab-kinds";
import { SessionChildRowButton } from "./session-child-list";
import { nativeRow, type SessionChildRow } from "./session-child-rows";
import { useChildTabs } from "./session-child-tabs";
import {
  DOT_Y,
  formatSubagentCounts,
  type Guides,
  indentOf,
  treeConnectors,
  treeGuides,
} from "./subagent-tree-layout";

const ROW_HEIGHT = 34;

type RowProps = {
  rows: readonly SubagentTreeRow[];
  guides: readonly Guides[];
  /** The row that takes part in Tab. */
  focusKey: string | null;
  onFocusRow: (key: string) => void;
  onOpen: (row: SessionChildRow) => void;
};

type ConnectorProps = { depth: number; guide: Guides };

// Each change of the tree builds new guides, and most rows keep the same lines.
const sameConnector = (previous: ConnectorProps, next: ConnectorProps): boolean =>
  previous.depth === next.depth &&
  previous.guide.continues === next.guide.continues &&
  sameItems(previous.guide.ancestors, next.guide.ancestors);

const TreeConnectorLines = memo(function TreeConnectorLines({
  depth,
  guide,
}: ConnectorProps): ReactElement {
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
}, sameConnector);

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
      className="ml-1.5 flex h-8 min-w-0 items-center gap-2 rounded-lg bg-destructive/10 pr-2.5 pl-2 text-[12px] text-destructive"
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

/**
 * One subagent. The list renders all its rows for each change of the tree, so a row renders its
 * content again only when its own subagent or its own focus changed.
 */
const SubagentTreeRowButton = memo(function SubagentTreeRowButton({
  row,
  isFocusTarget,
  onFocusRow,
  onOpen,
}: {
  row: SubagentTreeItem;
  isFocusTarget: boolean;
  onFocusRow: (key: string) => void;
  onOpen: (row: SessionChildRow) => void;
}): ReactElement {
  return (
    <SessionChildRowButton
      row={nativeRow(row.meta, row.parent, () => row.pendingCount)}
      onOpen={onOpen}
      compact
      role="treeitem"
      aria-level={row.depth + 1}
      tabIndex={isFocusTarget ? 0 : -1}
      onFocus={() => onFocusRow(row.key)}
    />
  );
});

function TreeRow({
  index,
  style,
  rows,
  guides,
  focusKey,
  onFocusRow,
  onOpen,
}: RowComponentProps<RowProps>): ReactElement {
  const row = rows[index]!;
  return (
    <div style={style} className="relative px-2 pb-0.5" role="none">
      <TreeConnectorLines depth={row.depth} guide={guides[index]!} />
      <div style={{ paddingLeft: indentOf(row.depth) }}>
        {row.kind === "subagent" ? (
          <SubagentTreeRowButton
            row={row}
            isFocusTarget={row.key === focusKey}
            onFocusRow={onFocusRow}
            onOpen={onOpen}
          />
        ) : (
          <ChildrenFailedRow reason={row.reason} onRetry={row.retry} />
        )}
      </div>
    </div>
  );
}

const rowKey = (index: number, { rows }: RowProps) => rows[index]?.key ?? index;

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

type RowRange = { startIndex: number; stopIndex: number };

/** The subagent row in the range that is nearest to the index, or -1 without one. */
const nearestTreeItem = (
  rows: readonly SubagentTreeRow[],
  index: number,
  { startIndex, stopIndex }: RowRange,
): number => {
  const from = Math.min(Math.max(index, startIndex), stopIndex);
  for (let step = 0; step <= stopIndex - startIndex; step += 1) {
    for (const near of [from + step, from - step]) {
      if (near >= startIndex && near <= stopIndex && rows[near]?.kind === "subagent") return near;
    }
  }
  return -1;
};

/**
 * Moves the focus between the subagent rows of a tree. One row at a time takes part in Tab. The
 * list renders only the rows near its visible area, so another visible row takes over when that
 * row leaves it.
 */
const useTreeFocus = (rows: readonly SubagentTreeRow[]) => {
  const listRef = useListRef(null);
  const [focusedKey, setFocusedKey] = useState<string | null>(null);
  /** A key press moved the focus to a row that can still be outside the rendered rows. */
  const isMoving = useRef(false);
  /** True until the focus leaves the tree for another element. A row that leaves keeps it true. */
  const hasFocus = useRef(false);
  const lastIndex = useRef(0);
  const missingKey = useRef<string | null>(null);
  const [, checkAgain] = useReducer((count: number) => count + 1, 0);
  const focusedIndex = focusedKey === null ? -1 : rows.findIndex(({ key }) => key === focusedKey);
  const focusIndex = focusedIndex >= 0 ? focusedIndex : nextTreeItem(rows, -1, 1);
  const focusKey = rows[focusIndex]?.key ?? null;
  const onFocusRow = useCallback((key: string) => setFocusedKey(key), []);
  const onKeyDown = (event: KeyboardEvent) => {
    const index = keyTarget(rows, focusIndex, event.key);
    if (index === null) return;
    event.preventDefault();
    if (index === focusIndex) return;
    isMoving.current = true;
    setFocusedKey(rows[index]!.key);
    listRef.current?.scrollToRow({ index, align: "smart" });
  };
  // The list calls a new callback after each render, and the same one after each scroll.
  const onRowsRendered = (visible: RowRange, rendered: RowRange) => {
    const isRendered = focusIndex >= rendered.startIndex && focusIndex <= rendered.stopIndex;
    const isMovingToRow = isMoving.current && focusedIndex >= 0;
    if (!isRendered && !isMovingToRow) {
      // The list reports its last range before it makes room for new rows, so look again first.
      if (missingKey.current !== focusKey) {
        missingKey.current = focusKey;
        checkAgain();
        return;
      }
      const next = nearestTreeItem(rows, lastIndex.current, visible);
      if (next >= 0) setFocusedKey(rows[next]!.key);
      return;
    }
    missingKey.current = null;
    lastIndex.current = focusIndex;
    if (!isRendered) return;
    // The focused row can leave the page with the focus. Never take it from another element.
    const lostFocus = hasFocus.current && document.activeElement === document.body;
    if (isMoving.current || lostFocus) {
      listRef.current?.element
        ?.querySelector<HTMLElement>('[role="treeitem"][tabindex="0"]')
        ?.focus({ preventScroll: lostFocus });
    }
    isMoving.current = false;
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
  const { listRef, listProps, focusKey, onFocusRow } = useTreeFocus(tree.rows);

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
              focusKey,
              onFocusRow,
              onOpen,
            }}
            overscanCount={8}
            {...listProps}
          />
          <p className="shrink-0 border-t border-border px-3 py-1.5 text-[11px] tabular-nums text-muted-foreground">
            {formatSubagentCounts(tree.counts)}
          </p>
        </>
      )}
    </div>
  );
}
