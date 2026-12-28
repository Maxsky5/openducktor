import type { WorkspaceSession } from "@openducktor/contracts";
import {
  ARCHIVED_CHATS_TEXT,
  filterWorkspaceSessions,
} from "@openducktor/frontend-core/workspace-sessions/archived-workspace-sessions";
import {
  type ComponentProps,
  type ReactElement,
  use,
  useLayoutEffect,
  useRef,
  useState,
} from "react";
import { DialogLoadingContext } from "@/components/ui/dialog-loading-context";
import { ArchivedSessionRow } from "./workspace-session-archived-row";

const ROW_HEIGHT_PX = 61;
const MAX_HEIGHT_PX = 544;

/**
 * The archived sessions. Every row is in the page, because the host returns at most
 * `WORKSPACE_SESSION_ARCHIVE_LIMIT` sessions. The browser scrolls without waiting for React, so a
 * virtual list shows blank areas in a fast scroll.
 */
export function ArchivedSessionList({
  sessions,
  filter,
  settled,
  initialSessionId,
  restoreTarget,
  ...rowProps
}: Pick<ComponentProps<typeof ArchivedSessionRow>, "restoringId" | "onRestore"> & {
  restoreTarget: (
    record: WorkspaceSession,
  ) => Pick<
    ComponentProps<typeof ArchivedSessionRow>,
    "runner" | "blocked" | "defaultTarget" | "branches"
  >;
  sessions: readonly WorkspaceSession[];
  filter: string;
  /** False while a read runs or after it failed, because that read can still add a match. */
  settled: boolean;
  /** The session that the list shows first, with one pulse. */
  initialSessionId: string | undefined;
}): ReactElement | null {
  const [markedSessionId, setMarkedSessionId] = useState(initialSessionId);
  const list = useRef<HTMLUListElement>(null);
  const hidden = use(DialogLoadingContext)?.loading === true;
  // A new filter shows its results from the first one.
  useLayoutEffect(() => {
    if (filter !== "" && list.current) list.current.scrollTop = 0;
  }, [filter]);
  // A list under the loader of the dialog cannot scroll to the marked session.
  if (hidden) return null;
  const matches = filterWorkspaceSessions(sessions, filter);
  const shown = new Set(matches);
  return (
    // The list keeps its height while the user filters.
    <div
      className="relative min-h-0 max-h-[60vh]"
      style={{ height: Math.min(sessions.length * ROW_HEIGHT_PX, MAX_HEIGHT_PX) }}
    >
      <ul
        ref={list}
        aria-label={ARCHIVED_CHATS_TEXT.title}
        // The right margin takes in the scrollbar gutter, so Restore ends in line with the filter.
        // A restore disables every row. The rows fade only when it takes long, so they do not flash.
        className="-mr-4.5 -ml-2 h-full overflow-y-auto overscroll-contain [&_button]:transition-opacity [&_button:disabled]:delay-300"
      >
        {sessions.map((record) => {
          const marked = record.id === markedSessionId;
          return (
            <li
              key={record.id}
              ref={marked ? scrollIntoViewOnce : undefined}
              style={{ height: ROW_HEIGHT_PX }}
              // The filter hides a row and keeps it mounted, so each key press stays fast.
              hidden={!shown.has(record)}
              data-first={record === matches[0] || undefined}
              data-session-marked={marked || undefined}
              // A hidden row runs its animation again when it shows. The pulse runs once.
              onAnimationEnd={marked ? () => setMarkedSessionId(undefined) : undefined}
              className="group px-2"
            >
              <ArchivedSessionRow record={record} {...rowProps} {...restoreTarget(record)} />
            </li>
          );
        })}
      </ul>
      {settled && matches.length === 0 ? (
        <p
          role="status"
          className="absolute inset-0 flex items-center justify-center text-sm text-muted-foreground"
        >
          {ARCHIVED_CHATS_TEXT.noMatch}
        </p>
      ) : null}
    </div>
  );
}

/** Shows the marked session when the list first renders it. */
const scrollIntoViewOnce = (element: HTMLLIElement | null): void => {
  element?.scrollIntoView({ block: "center" });
};
