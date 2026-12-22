import type { WorkspaceSession } from "@openducktor/contracts";
import { type ComponentProps, type ReactElement, useLayoutEffect, useState } from "react";
import {
  List,
  type RowComponentProps,
  useDynamicRowHeight,
  useListCallbackRef,
} from "react-window";
import { ArchivedSessionRow } from "./workspace-session-archived-row";

/** The tallest list. The first render uses it, before the list is measured. */
const MAX_HEIGHT_PX = 544;
/** The height of a row without a restore failure. */
const ROW_HEIGHT_PX = 61;

type RowProps = Omit<ComponentProps<typeof ArchivedSessionRow>, "record"> & {
  sessions: readonly WorkspaceSession[];
  /** The session that gets the pulse, until the pulse ends. */
  markedSessionId: string | undefined;
  onPulseEnd: () => void;
};

/** The archived sessions. Only the rows in view are in the page. */
export function ArchivedSessionList({
  markedSessionId: initialMarkedSessionId,
  ...props
}: Omit<RowProps, "onPulseEnd">): ReactElement {
  const { sessions } = props;
  const [list, listRef] = useListCallbackRef();
  const [markedSessionId, setMarkedSessionId] = useState(initialMarkedSessionId);
  // A restore failure makes its row taller.
  const rowHeight = useDynamicRowHeight({ defaultRowHeight: ROW_HEIGHT_PX });
  // Shows the marked session when the list first renders.
  const [initialIndex] = useState(() =>
    sessions.findIndex((record) => record.id === initialMarkedSessionId),
  );
  useLayoutEffect(() => {
    if (initialIndex >= 0) list?.scrollToRow({ index: initialIndex });
  }, [initialIndex, list]);
  return (
    <List
      listRef={listRef}
      tagName="ul"
      aria-label="Archived sessions"
      // The right margin takes in the scrollbar gutter, so Restore ends in line with the filter.
      // A restore disables every row. The rows fade only when it takes long, so they do not flash.
      className="-mr-4.5 -ml-2 overflow-x-hidden overflow-y-auto [&_button]:transition-opacity [&_button:disabled]:delay-300"
      style={{ maxHeight: `min(60vh, ${MAX_HEIGHT_PX}px)` }}
      defaultHeight={MAX_HEIGHT_PX}
      overscanCount={8}
      rowComponent={ArchivedSessionListRow}
      rowCount={sessions.length}
      rowHeight={rowHeight}
      rowKey={rowKey}
      rowProps={{ ...props, markedSessionId, onPulseEnd: () => setMarkedSessionId(undefined) }}
    />
  );
}

const rowKey = (index: number, { sessions }: RowProps): string => sessions[index]?.id ?? `${index}`;

function ArchivedSessionListRow({
  index,
  style,
  ariaAttributes,
  sessions,
  markedSessionId,
  onPulseEnd,
  ...props
}: RowComponentProps<RowProps>): ReactElement | null {
  const record = sessions[index];
  if (!record) return null;
  const marked = record.id === markedSessionId;
  return (
    <li
      {...ariaAttributes}
      style={style}
      data-session-marked={marked || undefined}
      // A row mounts again when it scrolls back into view. Its pulse must not run again.
      onAnimationEnd={marked ? onPulseEnd : undefined}
      className="px-2"
    >
      <div className={index === 0 ? undefined : "border-t border-border"}>
        <ArchivedSessionRow record={record} {...props} />
      </div>
    </li>
  );
}
