import { useMinuteClockLabel } from "@openducktor/frontend-core/lib/relative-time";
import { SessionPositionHint } from "@/features/shortcuts/position-hint";
import { CircleAlert } from "lucide-react";
import { memo, type ReactElement, useId, useMemo } from "react";
import { Button } from "@/components/ui/button";
import { Spinner } from "@/components/ui/spinner";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import type { SessionNavigationTarget } from "@openducktor/frontend-core/sessions/navigation/session-navigation-target";
import { useSessionUnread } from "@openducktor/frontend-core/sessions/navigation/session-read-state";
import { cn } from "@/lib/utils";
import type {
  SessionNavigationEntry,
  SessionNavigationGroup,
  SessionNavigationModel,
  SessionNavigationSourceIssue,
} from "@openducktor/frontend-core/sessions/navigation/session-navigation-read-model";
import { SessionEntryPreview, SessionPreviewProvider } from "./session-entry-preview";
import {
  SESSION_GROUP_LABELS,
  sessionEntryAccessibleName,
  sessionSourceIssueText,
  visibleSessionNavigationGroups,
} from "@openducktor/frontend-core/sessions/navigation/session-navigation-entry-labels";
import { sessionEntryIcon } from "./session-navigation-entry-model";
import {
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
  sessionEntryIconClassName,
  sessionEntryIconStrokeWidth,
  sessionEntrySurfaceClassName,
} from "./session-navigation-styles";

type SessionNavigationRailProps = {
  model: SessionNavigationModel;
  onOpen: (entry: SessionNavigationEntry, target?: SessionNavigationTarget) => void;
  onRetry: (issue: SessionNavigationSourceIssue) => void;
};

/**
 * The collapsed session list: one icon per session under the groups of the list, without Snoozed.
 * Its icons read the selection from `SessionSelectionContext`.
 */
export function SessionNavigationRail({
  model,
  onOpen,
  onRetry,
}: SessionNavigationRailProps): ReactElement {
  // The rail leaves out Snoozed. A snoozed session that needs you shows in Needs you.
  const visibleGroups = useMemo(
    () => visibleSessionNavigationGroups(model.groups).filter((group) => group.id !== "snoozed"),
    [model.groups],
  );
  const issueText = model.issues.map(sessionSourceIssueText).join("\n");
  return (
    <SessionPreviewProvider>
      <div className="flex w-full flex-col items-center gap-3">
        <SessionMotionScope
          groups={visibleGroups}
          isLoading={model.isLoading}
          className="flex w-full flex-col"
        >
          {(group) => <SessionRailGroup group={group} onOpen={onOpen} />}
        </SessionMotionScope>
        {model.isLoading ? (
          <Spinner
            role="status"
            label="Loading sessions"
            className="size-4 text-sidebar-muted-foreground"
          />
        ) : null}
        {model.issues.length > 0 ? (
          <Popover>
            <PopoverTrigger asChild>
              <Button
                type="button"
                size="icon"
                variant="ghost"
                className="size-8 text-warning-accent"
                aria-label="Session list is incomplete. Show problems"
                title={issueText}
              >
                <CircleAlert aria-hidden="true" />
              </Button>
            </PopoverTrigger>
            <PopoverContent side="right" align="start" className="w-80 p-3">
              <p className="mb-2 text-sm font-medium">Session list is incomplete.</p>
              <SessionSourceIssues issues={model.issues} onRetry={onRetry} />
            </PopoverContent>
          </Popover>
        ) : null}
      </div>
    </SessionPreviewProvider>
  );
}

function SessionRailEntry({
  entry,
  onOpen,
}: {
  entry: SessionNavigationEntry;
  onOpen: (entry: SessionNavigationEntry, target?: SessionNavigationTarget) => void;
}): ReactElement {
  const { isSelected, isVisible } = useSessionEntrySelection(entry.key);
  return (
    <SessionRailIcon entry={entry} isSelected={isSelected} isVisible={isVisible} onOpen={onOpen} />
  );
}

const SessionRailIcon = memo(function SessionRailIcon({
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
  const Icon = sessionEntryIcon(entry);
  const readStatusId = useId();
  const accessibleName = useMinuteClockLabel((now) => sessionEntryAccessibleName(entry, now));
  return (
    <SessionEntryPreview entry={entry} isVisible={isVisible} onOpen={onOpen}>
      <button
        type="button"
        aria-current={isSelected ? "true" : undefined}
        aria-label={accessibleName ?? undefined}
        aria-describedby={readStatusId}
        onClick={() => onOpen(entry)}
        className={cn(
          // The margin keeps the group label in view when the rail scrolls to this icon.
          "relative flex size-9 shrink-0 scroll-mt-8 items-center justify-center rounded-md outline-none",
          sessionEntrySurfaceClassName(entry, isSelected),
        )}
      >
        <span className="shortcut-position-target grid size-4 place-items-center">
          <Icon
            className={cn(
              "shortcut-position-replaced col-start-1 row-start-1 size-4",
              sessionEntryIconClassName(entry, unread || isSelected),
            )}
            strokeWidth={sessionEntryIconStrokeWidth(unread)}
            aria-hidden="true"
          />
          <SessionPositionHint entryKey={entry.key} className="max-w-8" />
        </span>
        <SessionEntryStatusDot
          entry={entry}
          unread={unread}
          id={readStatusId}
          className="absolute -left-0.5 -top-0.5"
        />
        {isSelected ? <SessionSelectionIndicator className="absolute -right-1 -top-1" /> : null}
      </button>
    </SessionEntryPreview>
  );
});

/** One rail icon and its presence. A list render skips each icon whose entry did not change. */
const SessionRailItem = memo(function SessionRailItem({
  entry,
  onOpen,
}: {
  entry: SessionNavigationEntry;
  onOpen: (entry: SessionNavigationEntry, target?: SessionNavigationTarget) => void;
}): ReactElement {
  return (
    <SessionRowPresence entry={entry}>
      <div className="flex justify-center px-1 pb-1.5 pt-1">
        <SessionRailEntry entry={entry} onOpen={onOpen} />
      </div>
    </SessionRowPresence>
  );
});

function SessionRailGroup({
  group,
  onOpen,
}: {
  group: SessionNavigationGroup;
  onOpen: (entry: SessionNavigationEntry, target?: SessionNavigationTarget) => void;
}): ReactElement {
  const label = SESSION_GROUP_LABELS[group.id];
  return (
    <SessionGroupPresence groupId={group.id} label={label} className="w-full">
      <div className="flex w-full flex-col items-center gap-1 pb-4">
        <SessionGroupHeaderMotion groupId={group.id} className="w-full">
          <p className="flex w-full flex-wrap items-center justify-center gap-1 text-center text-[10px] font-medium leading-tight text-sidebar-foreground">
            <span>{label}</span>
            <span
              className={cn(
                "rounded-full px-1.5 text-[10px] font-semibold tabular-nums",
                SESSION_GROUP_COUNT_CLASSES[group.id],
              )}
            >
              {group.entries.length}
            </span>
          </p>
        </SessionGroupHeaderMotion>
        <SessionRowPresenceList group={group} className="w-full">
          {(entry) => <SessionRailItem entry={entry} onOpen={onOpen} />}
        </SessionRowPresenceList>
      </div>
    </SessionGroupPresence>
  );
}
