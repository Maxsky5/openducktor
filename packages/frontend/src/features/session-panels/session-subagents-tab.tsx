import { sameItems } from "@openducktor/frontend-core/lib/same-items";
import type { SubagentTreeItem } from "@openducktor/frontend-core/sessions/session-view/subagent-tree";
import {
  type SubagentTreeRoot,
  type SubagentTreeRow,
  useSubagentTree,
} from "@openducktor/frontend-core/sessions/session-view/use-subagent-tree";
import { memo, type ReactElement, useCallback, useMemo } from "react";
import { List, type RowComponentProps } from "react-window";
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
import { OVERSCAN_ROWS, ROW_HEIGHT, useSubagentTreeFocus } from "./use-subagent-tree-focus";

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
  const { listRef, listProps, focusKey, onFocusRow } = useSubagentTreeFocus(tree.rows);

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
            overscanCount={OVERSCAN_ROWS}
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
