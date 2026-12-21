import { ArrowUpRight } from "lucide-react";
import { type ReactElement, useState } from "react";
import { List, type RowComponentProps } from "react-window";
import { SessionDetailsSectionHeader } from "@/components/features/agents/session-details-section-header";
import { SessionChildRowButton } from "./session-child-list";
import type { NativeRow, SessionChildRow } from "./session-child-rows";

/** The rows that the section shows when the overlay opens. */
const FIRST_SUBAGENT_ROWS = 5;
/** The rows that each "Show more" press adds. */
const MORE_SUBAGENT_ROWS = 20;
const ROW_HEIGHT = 34;
/** The list scrolls past this height, so the sections below it stay close. */
const MAX_LIST_HEIGHT = ROW_HEIGHT * 8;

type RowProps = {
  rows: readonly NativeRow[];
  onOpen: ((row: SessionChildRow) => void) | undefined;
};

function SubagentRow({
  index,
  style,
  ariaAttributes,
  rows,
  onOpen,
}: RowComponentProps<RowProps>): ReactElement {
  const row = rows[index]!;
  return (
    <div style={style} {...ariaAttributes} className="px-1.5 pb-0.5">
      <SessionChildRowButton row={row} onOpen={onOpen} compact />
    </div>
  );
}

const rowKey = (index: number, { rows }: RowProps) => rows[index]?.key ?? index;

/**
 * The direct subagents of a session in the session details overlay. It shows the first rows and
 * adds more at each press. It renders only the rows near its visible area.
 */
export function SessionSubagentDetails({
  rows,
  onOpen,
  onOpenTab,
}: {
  rows: readonly NativeRow[];
  onOpen: ((row: SessionChildRow) => void) | undefined;
  /** Opens the Subagents tab, or undefined when the page has no panels. */
  onOpenTab: (() => void) | undefined;
}): ReactElement | null {
  const [expanded, setExpanded] = useState(true);
  const [shownCount, setShownCount] = useState(FIRST_SUBAGENT_ROWS);
  if (!rows.length) return null;
  const running = rows.filter((row) => row.state === "running").length;
  const shown = rows.slice(0, shownCount);
  const more = Math.min(MORE_SUBAGENT_ROWS, rows.length - shown.length);
  return (
    <section aria-label="Subagents" className="py-1.5">
      <SessionDetailsSectionHeader
        title="Subagents"
        summary={running ? `${running} running` : rows.length}
        expanded={expanded}
        onToggleExpanded={() => setExpanded((previous) => !previous)}
        {...(onOpenTab && {
          action: (
            <button
              type="button"
              onClick={onOpenTab}
              className="inline-flex h-7 shrink-0 items-center gap-1 rounded-lg px-2.5 text-[11px] font-medium leading-none text-muted-foreground transition-colors hover:bg-accent/55 hover:text-foreground focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-ring/60"
            >
              Open Subagents tab
              <ArrowUpRight className="size-3 opacity-75" aria-hidden="true" />
            </button>
          ),
        })}
      />
      {expanded && (
        <>
          <List
            aria-label="Subagents"
            style={{ height: Math.min(shown.length * ROW_HEIGHT, MAX_LIST_HEIGHT) }}
            className="overscroll-contain"
            rowComponent={SubagentRow}
            rowCount={shown.length}
            rowHeight={ROW_HEIGHT}
            rowKey={rowKey}
            rowProps={{ rows: shown, onOpen }}
            overscanCount={4}
          />
          {more > 0 && (
            <div className="px-1.5 pt-0.5">
              <button
                type="button"
                onClick={() => setShownCount((count) => count + MORE_SUBAGENT_ROWS)}
                className="flex h-7 w-full items-center rounded-lg px-2.5 text-[11px] font-medium text-muted-foreground transition-colors hover:bg-accent/55 hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
              >
                Show {more} more
              </button>
            </div>
          )}
        </>
      )}
    </section>
  );
}
