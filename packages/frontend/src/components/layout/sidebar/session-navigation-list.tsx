import {
  sessionEntryRunnerId,
  type SessionNavigationEntry,
  type SessionNavigationGroup,
  type SessionNavigationModel,
  type SessionNavigationSourceIssue,
} from "@openducktor/frontend-core/sessions/navigation/session-navigation-read-model";
import { RunnerName } from "@/components/features/runners/runner-owner";
import { useRunnerIdentity, type RunnerIdentity } from "@openducktor/frontend-core/queries/runners";
import { useMinuteClockLabel } from "@openducktor/frontend-core/lib/relative-time";
import { SessionPositionHint } from "@/features/shortcuts/position-hint";
import { AlarmClock, ChevronDown } from "lucide-react";
import {
  memo,
  type ReactElement,
  useCallback,
  useId,
  useLayoutEffect,
  useMemo,
  useRef,
} from "react";
import { Badge } from "@/components/ui/badge";
import { Spinner } from "@/components/ui/spinner";
import { statusBadgeClassName, toneBadgeClassName } from "@/lib/task-status-presentation";
import type { SessionNavigationTarget } from "@openducktor/frontend-core/sessions/navigation/session-navigation-target";
import { useSessionUnread } from "@openducktor/frontend-core/sessions/navigation/session-read-state";
import { sessionEntryTitleTone } from "@openducktor/frontend-core/sessions/navigation/session-entry-presentation";
import { cn } from "@/lib/utils";
import { SessionEntryPreview, SessionPreviewProvider } from "./session-entry-preview";
import { SessionRowSnoozeButton } from "./session-row-snooze-button";
import {
  SESSION_GROUP_LABELS,
  sessionEntryAccessibleName,
  isSessionEntryStartTime,
  sessionEntryShortTime,
  visibleSessionNavigationGroups,
} from "@openducktor/frontend-core/sessions/navigation/session-navigation-entry-labels";
import { SESSION_GROUP_ICONS, sessionEntryIcon } from "./session-navigation-entry-model";
import {
  AttentionBadges,
  SessionEntryIssueIcon,
  SessionEntryRuntimeIcon,
  SessionEntryStatusDot,
  SessionSelectionIndicator,
  SessionSourceIssues,
} from "./session-navigation-parts";
import {
  SessionGroupHeaderMotion,
  SessionGroupPresence,
  SessionRowPresence,
  SessionRowPresenceList,
} from "./session-navigation-presence";
import { SessionMotionScope } from "./session-motion-scope";
import { useSessionEntrySelection } from "./session-navigation-selection";
import {
  SESSION_GROUP_COUNT_CLASSES,
  SESSION_GROUP_ICON_CLASSES,
  SESSION_TITLE_CLASSES,
  sessionEntryIconClassName,
  sessionEntryIconStrokeWidth,
  sessionEntryTitleWeightClassName,
  sessionEntryWorkspaceClassName,
  sessionRowClassName,
} from "./session-navigation-styles";
import { useSessionCommands } from "@/features/session-navigation/use-session-commands";
import { SessionCommandIcon } from "./session-command-activity";

type SessionNavigationListProps = {
  model: SessionNavigationModel;
  collapsedGroups: ReadonlySet<string>;
  onToggleGroup: (id: string) => void;
  onOpen: (entry: SessionNavigationEntry, target?: SessionNavigationTarget) => void;
  onRetry: (issue: SessionNavigationSourceIssue) => void;
  footer?: ReactElement | null;
};

/**
 * The expanded session list: Needs you, Running, Recent, and Snoozed in one scrollable column. Its
 * rows read the selection from `SessionSelectionContext`.
 */
export function SessionNavigationList({
  model,
  collapsedGroups,
  onToggleGroup,
  onOpen,
  onRetry,
  footer = null,
}: SessionNavigationListProps): ReactElement {
  const visibleGroups = useMemo(() => visibleSessionNavigationGroups(model.groups), [model.groups]);
  const list = useRef<HTMLDivElement>(null);
  const groups = useRef(model.groups);
  useLayoutEffect(() => {
    groups.current = model.groups;
  });
  // A row that moved into a folded group, such as Snoozed, gives the focus to the group header.
  const focusGroupOf = useCallback((key: string) => {
    const group = groups.current.find(({ entries }) => entries.some((entry) => entry.key === key));
    if (group)
      list.current
        ?.querySelector<HTMLElement>(`[data-session-group="${group.id}"]`)
        ?.focus({ preventScroll: true });
  }, []);
  return (
    <SessionPreviewProvider onRowHidden={focusGroupOf}>
      <div ref={list} className="flex flex-col gap-3">
        {model.issues.length > 0 ? (
          <p className="px-1 text-xs text-warning-muted">Session list is incomplete.</p>
        ) : null}
        <SessionMotionScope
          groups={visibleGroups}
          isLoading={model.isLoading}
          collapsedGroups={collapsedGroups}
          className="flex flex-col"
        >
          {(group) => (
            <SessionGroupSection
              group={group}
              collapsed={collapsedGroups.has(group.id)}
              onToggle={() => onToggleGroup(group.id)}
              onOpen={onOpen}
            />
          )}
        </SessionMotionScope>
        {model.isLoading ? (
          <p
            className="flex items-center gap-2 px-1 text-xs text-sidebar-muted-foreground"
            role="status"
          >
            <Spinner className="size-3.5" />
            {model.entryCount === 0 ? "Loading sessions…" : "Loading more sessions…"}
          </p>
        ) : null}
        {!model.isLoading && model.issues.length === 0 && model.entryCount === 0 ? (
          <p className="px-1 text-sm text-sidebar-muted-foreground">
            No sessions yet. Start with New task or New session.
          </p>
        ) : null}
        <SessionSourceIssues issues={model.issues} onRetry={onRetry} />
        {footer}
      </div>
    </SessionPreviewProvider>
  );
}

function SessionRowMetadata({
  entry,
  sampleNow,
  runnerProblem,
}: {
  entry: SessionNavigationEntry;
  sampleNow: number | undefined;
  /** The runner line of the row already tells why the status is unavailable. */
  runnerProblem: boolean;
}): ReactElement | null {
  // Each row follows the minute clock itself, so a tick renders only the rows whose time changed.
  const liveTime = useMinuteClockLabel((now) => sessionEntryShortTime(entry, now));
  const shortTime = sampleNow === undefined ? liveTime : sessionEntryShortTime(entry, sampleNow);
  if (entry.attention.length > 0) return <AttentionBadges entry={entry} />;
  return (
    <span className="flex shrink-0 items-center gap-1">
      {runnerProblem && entry.status.kind === "unavailable" ? null : (
        <SessionEntryIssueIcon entry={entry} />
      )}
      {entry.snooze ? (
        <AlarmClock className="size-3 shrink-0 text-sidebar-muted-foreground" aria-hidden="true" />
      ) : null}
      {shortTime ? (
        <span
          className={cn(
            "text-[10px] font-medium leading-4 tabular-nums text-sidebar-muted-foreground",
            isSessionEntryStartTime(entry) && "italic",
          )}
        >
          {shortTime}
        </span>
      ) : null}
    </span>
  );
}

/**
 * The content of a session row: the status, workspace, task status, and time, then the role icon,
 * title, and runtime. It reads no context, so the feature tour shows the same row.
 */
export function SessionRowContent({
  entry,
  runner,
  unread,
  readStatusId,
  commandCount,
  isSelected,
  positionHint,
  sampleNow,
}: {
  entry: SessionNavigationEntry;
  runner?: RunnerIdentity | undefined;
  unread: boolean;
  readStatusId: string;
  commandCount: number;
  isSelected: boolean;
  positionHint?: ReactElement;
  /** The fixed time of sample rows, such as in the feature tour. Live rows follow the clock. */
  sampleNow?: number;
}): ReactElement {
  // The title and icon of the viewed row read at full strength, also when its session is read.
  const fullStrength = unread || isSelected;
  const titleClassName = SESSION_TITLE_CLASSES[sessionEntryTitleTone(entry, fullStrength)];
  const task = entry.context.kind === "task" ? entry.context.task : null;
  const draft = entry.context.kind === "workspace_draft" ? entry.context : null;
  const isSavedWorkspaceStarting =
    entry.context.kind === "workspace" && entry.context.isStarting === true;
  const Icon = sessionEntryIcon(entry);
  return (
    <>
      <span className="flex w-full min-w-0 items-center gap-2">
        <SessionEntryStatusDot entry={entry} unread={unread} id={readStatusId} />
        <span
          className={cn(
            "min-w-0 flex-1 truncate text-[11px] font-medium leading-4",
            sessionEntryWorkspaceClassName(entry),
          )}
        >
          {entry.workspace.workspaceName}
        </span>
        {task && (
          <Badge
            variant="outline"
            className={cn(
              "h-4 shrink-0 px-1.5 py-0 text-[10px] leading-none",
              statusBadgeClassName(task.sharedState),
            )}
          >
            {task.sharedState.shortLabel}
          </Badge>
        )}
        {(draft || isSavedWorkspaceStarting) && (
          <Badge
            variant="outline"
            className={cn(
              "h-4 shrink-0 px-1.5 py-0 text-[10px] leading-none",
              toneBadgeClassName(
                isSavedWorkspaceStarting || draft?.isStarting ? "info" : "neutral",
              ),
            )}
          >
            {isSavedWorkspaceStarting || draft?.isStarting ? "Starting" : "Draft"}
          </Badge>
        )}
        {/* The slot fits the snooze button that a hovered row shows in place of the time. */}
        <span data-row-meta="" className="flex min-w-5 shrink-0 justify-end">
          <SessionRowMetadata
            entry={entry}
            sampleNow={sampleNow}
            runnerProblem={!!runner?.problem}
          />
        </span>
      </span>
      <span className="flex w-full min-w-0 items-center gap-2">
        <span className="shortcut-position-target grid h-4 min-w-4 shrink-0 place-items-center">
          <Icon
            className={cn(
              "shortcut-position-replaced col-start-1 row-start-1 size-4",
              sessionEntryIconClassName(entry, fullStrength),
            )}
            strokeWidth={sessionEntryIconStrokeWidth(unread)}
            aria-hidden="true"
          />
          {positionHint}
        </span>
        <span
          className={cn(
            "min-w-0 flex-1 truncate text-[13px] leading-5",
            sessionEntryTitleWeightClassName(unread),
            titleClassName,
          )}
        >
          {entry.title}
        </span>
        <SessionCommandIcon count={commandCount} />
        <SessionEntryRuntimeIcon entry={entry} />
      </span>
      {runner && (
        <RunnerName identity={runner} className="mt-0.5 w-full gap-2.5 text-[11px] leading-4" />
      )}
      {isSelected ? <SessionSelectionIndicator className="absolute -right-1 -top-1" /> : null}
    </>
  );
}

/** The classes of a session group header. */
export const SESSION_GROUP_HEADER_CLASS_NAME =
  "flex h-8 w-full items-center gap-2 rounded-md bg-muted/60 px-2.5 text-left outline-none hover:bg-muted focus-visible:ring-2 focus-visible:ring-sidebar-ring";

/** The content of a session group header. It reads no context, so the feature tour shows it too. */
export function SessionGroupHeaderContent({
  groupId,
  count,
  collapsed,
}: {
  groupId: SessionNavigationGroup["id"];
  count: number;
  collapsed: boolean;
}): ReactElement {
  const Icon = SESSION_GROUP_ICONS[groupId];
  return (
    <>
      <Icon
        className={cn("size-4 shrink-0", SESSION_GROUP_ICON_CLASSES[groupId])}
        aria-hidden="true"
      />
      <span className="text-[13px] font-semibold text-sidebar-foreground">
        {SESSION_GROUP_LABELS[groupId]}
      </span>
      <span
        className={cn(
          "ml-auto min-w-5 rounded-full px-1.5 text-center text-xs font-medium tabular-nums",
          SESSION_GROUP_COUNT_CLASSES[groupId],
        )}
        aria-label={`${count} ${count === 1 ? "session" : "sessions"}`}
      >
        {count}
      </span>
      <ChevronDown
        className={cn(
          "size-3 shrink-0 text-sidebar-muted-foreground dark:text-sidebar-foreground",
          collapsed && "-rotate-90",
        )}
        aria-hidden="true"
      />
    </>
  );
}

/** One row and its presence. A list render skips each row whose entry did not change. */
const SessionListItem = memo(function SessionListItem({
  entry,
  onOpen,
}: {
  entry: SessionNavigationEntry;
  onOpen: (entry: SessionNavigationEntry, target?: SessionNavigationTarget) => void;
}): ReactElement {
  return (
    <SessionRowPresence entry={entry}>
      <div className="py-0.5">
        <SessionListRow entry={entry} onOpen={onOpen} />
      </div>
    </SessionRowPresence>
  );
});

function SessionListRow({
  entry,
  onOpen,
}: {
  entry: SessionNavigationEntry;
  onOpen: (entry: SessionNavigationEntry, target?: SessionNavigationTarget) => void;
}): ReactElement {
  const { isSelected, isVisible } = useSessionEntrySelection(entry.key);
  return <SessionRow entry={entry} isSelected={isSelected} isVisible={isVisible} onOpen={onOpen} />;
}

const SessionRow = memo(function SessionRow({
  entry,
  isSelected,
  isVisible,
  onOpen,
}: {
  entry: SessionNavigationEntry;
  isSelected: boolean;
  isVisible: boolean;
  onOpen: (entry: SessionNavigationEntry, target?: SessionNavigationTarget) => void;
}): ReactElement {
  const unread = useSessionUnread(entry);
  const readStatusId = useId();
  const commands = useSessionCommands(entry);
  const runner = useRunnerIdentity(sessionEntryRunnerId(entry));
  const commandCount = commands.status === "ready" ? commands.commands.length : 0;
  const accessibleName = useMinuteClockLabel((now) => sessionEntryAccessibleName(entry, now));
  return (
    <div
      className={cn(
        "group/session-row relative",
        // A hovered row, or a row with an open snooze menu, shows the snooze button in its time slot.
        "[&:has([data-row-snooze]):hover_[data-row-meta]]:invisible",
        "[&:has([data-row-snooze][aria-expanded=true])_[data-row-meta]]:invisible",
      )}
    >
      <SessionEntryPreview entry={entry} isVisible={isVisible} onOpen={onOpen}>
        <button
          type="button"
          aria-current={isSelected ? "true" : undefined}
          aria-label={
            (accessibleName ?? "") +
            (runner ? `, ${runner.label}` : "") +
            (commandCount > 0
              ? `, ${commandCount} active ${commandCount === 1 ? "command" : "commands"}`
              : "")
          }
          aria-describedby={readStatusId}
          onClick={() => onOpen(entry)}
          className={cn(
            // The margin keeps the group header in view when the list scrolls to this row.
            "scroll-mt-10",
            sessionRowClassName(entry, isSelected),
          )}
        >
          <SessionRowContent
            runner={runner}
            entry={entry}
            unread={unread}
            readStatusId={readStatusId}
            commandCount={commandCount}
            isSelected={isSelected}
            positionHint={<SessionPositionHint entryKey={entry.key} />}
          />
        </button>
      </SessionEntryPreview>
      <SessionRowSnoozeButton entry={entry} />
    </div>
  );
});

function SessionGroupSection({
  group,
  collapsed,
  onToggle,
  onOpen,
}: {
  group: SessionNavigationGroup;
  collapsed: boolean;
  onToggle: () => void;
  onOpen: (entry: SessionNavigationEntry, target?: SessionNavigationTarget) => void;
}): ReactElement {
  const listId = `${useId()}-session-group`;
  const label = SESSION_GROUP_LABELS[group.id];
  return (
    <SessionGroupPresence groupId={group.id} label={label}>
      <div className="flex flex-col gap-1 pb-4">
        <SessionGroupHeaderMotion groupId={group.id}>
          <button
            type="button"
            data-session-group={group.id}
            aria-expanded={!collapsed}
            aria-controls={listId}
            onClick={onToggle}
            className={SESSION_GROUP_HEADER_CLASS_NAME}
          >
            <SessionGroupHeaderContent
              groupId={group.id}
              count={group.entries.length}
              collapsed={collapsed}
            />
          </button>
        </SessionGroupHeaderMotion>
        {collapsed ? null : (
          <SessionRowPresenceList group={group} id={listId}>
            {(entry) => <SessionListItem entry={entry} onOpen={onOpen} />}
          </SessionRowPresenceList>
        )}
      </div>
    </SessionGroupPresence>
  );
}
