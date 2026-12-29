import {
  SESSION_SNOOZE_LABELS,
  sessionEntrySnoozeAction,
} from "@openducktor/frontend-core/sessions/navigation/session-snooze";
import type { SessionNavigationEntry } from "@openducktor/frontend-core/sessions/navigation/session-navigation-read-model";
import { useSessionSnooze } from "@openducktor/frontend-core/sessions/navigation/use-session-snooze";
import { SESSION_MENU_LABELS } from "@openducktor/frontend-core/workspace-sessions/workspace-session-menu";
import { AlarmClock, AlarmClockOff, Archive, type LucideIcon } from "lucide-react";
import { type ReactElement, useRef, useState } from "react";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip";
import {
  type RowActionEvents,
  useFocusSessionRow,
  useSetSessionRowAside,
} from "./session-entry-preview";
import { useSessionMenu } from "./session-menu-provider";
import { SessionSnoozeChoices } from "./session-snooze-menu";

// The row menu provides the same actions for the keyboard. Keep the row as the only tab stop.
const ROW_BUTTON_CLASS_NAME =
  "pointer-events-none flex size-5 cursor-pointer items-center justify-center rounded-sm text-sidebar-muted-foreground opacity-0 transition-colors hover:text-sidebar-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring group-hover/session-row:pointer-events-auto group-hover/session-row:opacity-100 aria-expanded:pointer-events-auto aria-expanded:text-sidebar-foreground aria-expanded:opacity-100";

export function useSessionRowActions(entry: SessionNavigationEntry) {
  const snooze = useSessionSnooze();
  const candidate = sessionEntrySnoozeAction(entry, snooze.supported);
  const snoozeAction =
    candidate?.kind === "snooze" && candidate.unavailableReason ? null : candidate;
  const archiveRecord = entry.context.kind === "workspace" ? entry.context.session : null;
  return { snoozeAction, archiveRecord, snooze };
}

type SessionRowActionsProps = RowActionEvents &
  ReturnType<typeof useSessionRowActions> & {
    entry: SessionNavigationEntry;
  };

export function SessionRowActions({
  entry,
  archiveRecord,
  snoozeAction,
  snooze,
  onActivate,
  onEscapeKeyDown,
  onCancelAutoFocus,
}: SessionRowActionsProps): ReactElement {
  const { requestDialog, requestSnoozeCustom } = useSessionMenu();
  const focusRow = useFocusSessionRow();
  const setAside = useSetSessionRowAside();
  const [now, setNow] = useState(Date.now);
  const openingDialog = useRef(false);

  // The Snooze menu handles its own activation through DropdownMenuTrigger.
  const button = (label: string, Icon: LucideIcon, onClick?: () => void) => {
    const trigger = (
      <button
        type="button"
        tabIndex={-1}
        aria-label={label}
        data-row-action=""
        className={ROW_BUTTON_CLASS_NAME}
        onClick={onClick}
      >
        <Icon className="size-3.5" aria-hidden="true" />
      </button>
    );
    return (
      <Tooltip>
        <TooltipTrigger asChild>
          {onClick ? trigger : <DropdownMenuTrigger asChild>{trigger}</DropdownMenuTrigger>}
        </TooltipTrigger>
        <TooltipContent
          side="top"
          align="end"
          className="pointer-events-none"
          onEscapeKeyDown={onEscapeKeyDown}
        >
          {label}
        </TooltipContent>
      </Tooltip>
    );
  };

  const snoozeButton = () => {
    if (!snoozeAction) return null;
    const { chat } = snoozeAction;
    if (snoozeAction.kind === "wake") {
      return button(SESSION_SNOOZE_LABELS.wake, AlarmClockOff, () => {
        onActivate();
        setAside(entry.key);
        focusRow(entry.key);
        void snooze.wake(chat);
      });
    }
    return (
      <DropdownMenu
        onOpenChange={(open) => {
          if (open) {
            onActivate();
            setNow(Date.now());
          }
        }}
      >
        {button(SESSION_SNOOZE_LABELS.snooze, AlarmClock)}
        <DropdownMenuContent
          align="start"
          side="right"
          className="min-w-56"
          // The button leaves with the hover, so the focus returns to the row, also after it moved.
          onCloseAutoFocus={(event) => {
            if (openingDialog.current) event.preventDefault();
            else onCancelAutoFocus(event);
            openingDialog.current = false;
          }}
        >
          <SessionSnoozeChoices
            menu="dropdown"
            now={now}
            onSnooze={(wakeAt) => {
              setAside(entry.key);
              void snooze.snooze(chat, wakeAt);
            }}
            onCustom={() => {
              openingDialog.current = true;
              setAside(entry.key);
              requestSnoozeCustom({
                chat,
                title: entry.title,
                onCloseAutoFocus: onCancelAutoFocus,
              });
            }}
          />
        </DropdownMenuContent>
      </DropdownMenu>
    );
  };

  return (
    <div className="pointer-events-none absolute top-1 right-3 flex gap-1">
      {snoozeButton()}
      {archiveRecord &&
        button(SESSION_MENU_LABELS.archive, Archive, () => {
          onActivate();
          requestDialog({
            action: "archive",
            source: "row",
            workspace: entry.workspace,
            record: archiveRecord,
            onCancelAutoFocus,
          });
        })}
    </div>
  );
}
