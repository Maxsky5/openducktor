import type { WorkspaceSession } from "@openducktor/contracts";
import { ARCHIVED_CHATS_TEXT } from "@openducktor/frontend-core/workspace-sessions/archived-workspace-sessions";
import { type ComponentProps, type ReactElement, use } from "react";
import { List, type RowComponentProps } from "react-window";
import { DialogLoadingContext } from "@/components/ui/dialog-loading-context";
import { ArchivedSessionRow } from "./workspace-session-archived-row";

/** Every row has this height, so the list never measures a row or moves one while it scrolls. */
const ROW_HEIGHT_PX = 61;
const MAX_HEIGHT_PX = 544;

type RowProps = Pick<
  ComponentProps<typeof ArchivedSessionRow>,
  "defaultTarget" | "branches" | "restoringId" | "onRestore"
> & {
  /** The sessions that match the filter. */
  sessions: readonly WorkspaceSession[];
  /** The session that gets the pulse, until the pulse ends. */
  markedSessionId: string | undefined;
  onPulseEnd: () => void;
};

/** The archived sessions. Only the rows in view are in the page. */
export function ArchivedSessionList({
  total,
  settled,
  ...rowProps
}: RowProps & {
  /** The number of sessions without a filter. It sets the height, which a filter keeps. */
  total: number;
  /** False while a read runs or after it failed, because that read can still add a match. */
  settled: boolean;
}): ReactElement | null {
  const { sessions, markedSessionId } = rowProps;
  const hidden = use(DialogLoadingContext)?.loading === true;
  // A list under the loader of the dialog cannot scroll to the marked session.
  if (hidden) return null;
  const height = Math.min(total * ROW_HEIGHT_PX, MAX_HEIGHT_PX);
  if (sessions.length === 0) {
    return (
      <div style={{ height }} className="flex max-h-[60vh] items-center justify-center">
        {settled ? (
          <p role="status" className="text-sm text-muted-foreground">
            {ARCHIVED_CHATS_TEXT.noMatch}
          </p>
        ) : null}
      </div>
    );
  }
  const markedIndex = sessions.findIndex((record) => record.id === markedSessionId);
  return (
    <List
      tagName="ul"
      aria-label={ARCHIVED_CHATS_TEXT.title}
      // The right margin takes in the scrollbar gutter, so Restore ends in line with the filter.
      // A restore disables every row. The rows fade only when it takes long, so they do not flash.
      className="-mr-4.5 -ml-2 overflow-x-hidden overflow-y-auto overscroll-contain [&_button]:transition-opacity [&_button:disabled]:delay-300"
      style={{ height, maxHeight: "60vh" }}
      // One row above the marked session shows that the list goes on.
      defaultScrollOffset={Math.max(0, (markedIndex - 1) * ROW_HEIGHT_PX)}
      overscanCount={8}
      rowComponent={ArchivedSessionListRow}
      rowCount={sessions.length}
      rowHeight={ROW_HEIGHT_PX}
      rowKey={rowKey}
      rowProps={rowProps}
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
      <ArchivedSessionRow record={record} first={index === 0} {...props} />
    </li>
  );
}
