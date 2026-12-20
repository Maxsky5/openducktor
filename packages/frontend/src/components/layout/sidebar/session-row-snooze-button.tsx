import {
  SESSION_SNOOZE_LABELS,
  sessionEntrySnoozeAction,
} from "@openducktor/frontend-core/sessions/navigation/session-snooze";
import type { SessionNavigationEntry } from "@openducktor/frontend-core/sessions/navigation/session-navigation-read-model";
import { useSessionSnooze } from "@openducktor/frontend-core/sessions/navigation/use-session-snooze";
import { AlarmClock, AlarmClockOff } from "lucide-react";
import { type ReactElement, useRef, useState } from "react";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { Tooltip, TooltipContent, TooltipProvider, TooltipTrigger } from "@/components/ui/tooltip";
import {
  useCloseSessionPreview,
  useFocusSessionRow,
  useSetSessionRowAside,
} from "./session-entry-preview";
import { useSessionMenu } from "./session-menu-provider";
import { SessionSnoozeChoices } from "./session-snooze-menu";

// The button sits in the time slot of its row and shows while the row is hovered or its menu is
// open. Like the other icon buttons of the sidebar, it changes only its color on hover.
const ROW_BUTTON_CLASS_NAME =
  "pointer-events-none absolute top-1 right-2 flex size-5 cursor-pointer items-center justify-center rounded-sm text-sidebar-muted-foreground opacity-0 transition-colors hover:text-sidebar-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring group-hover/session-row:pointer-events-auto group-hover/session-row:opacity-100 aria-expanded:pointer-events-auto aria-expanded:text-sidebar-foreground aria-expanded:opacity-100";

/**
 * The snooze button that a row shows on hover in place of its time: Snooze session with the same
 * choices as the row menu, or Wake session on a snoozed row. It is no tab stop, because the row
 * menu has the same actions for the keyboard. A row that cannot snooze shows no button. The row
 * is a `group/session-row` that hides its `data-row-meta` slot while the button shows.
 */
export function SessionRowSnoozeButton({
  entry,
}: {
  entry: SessionNavigationEntry;
}): ReactElement | null {
  const snooze = useSessionSnooze();
  const { requestSnoozeCustom } = useSessionMenu();
  const focusRow = useFocusSessionRow();
  const setAside = useSetSessionRowAside();
  const closePreview = useCloseSessionPreview();
  // The choices read the clock when the menu opens.
  const [now, setNow] = useState(Date.now);
  const openingDialog = useRef(false);
  const action = sessionEntrySnoozeAction(entry, snooze.supported);
  if (!action || (action.kind === "snooze" && action.unavailableReason)) return null;
  const { chat } = action;
  const wake = action.kind === "wake";
  const label = wake ? SESSION_SNOOZE_LABELS.wake : SESSION_SNOOZE_LABELS.snooze;
  const button = (
    <button
      type="button"
      tabIndex={-1}
      aria-label={label}
      data-row-snooze=""
      onPointerEnter={() => closePreview(entry.key)}
      className={ROW_BUTTON_CLASS_NAME}
      onClick={
        wake
          ? () => {
              // The button leaves with the row. The focus stays at the place of the row.
              setAside(entry.key);
              focusRow(entry.key);
              void snooze.wake(chat);
            }
          : undefined
      }
    >
      {wake ? (
        <AlarmClockOff className="size-3.5" aria-hidden="true" />
      ) : (
        <AlarmClock className="size-3.5" aria-hidden="true" />
      )}
    </button>
  );
  const withTooltip = (trigger: ReactElement) => (
    <Tooltip>
      <TooltipTrigger asChild>{trigger}</TooltipTrigger>
      <TooltipContent side="right">{label}</TooltipContent>
    </Tooltip>
  );
  if (wake) return <TooltipProvider>{withTooltip(button)}</TooltipProvider>;
  return (
    <TooltipProvider>
      <DropdownMenu
        onOpenChange={(open) => {
          if (open) setNow(Date.now());
        }}
      >
        {withTooltip(<DropdownMenuTrigger asChild>{button}</DropdownMenuTrigger>)}
        <DropdownMenuContent
          align="start"
          side="right"
          className="min-w-56"
          // The button leaves with the hover, so the focus returns to the row, also after it moved.
          onCloseAutoFocus={(event) => {
            event.preventDefault();
            if (!openingDialog.current) focusRow(entry.key);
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
                onCloseAutoFocus: (event) => {
                  event.preventDefault();
                  focusRow(entry.key);
                },
              });
            }}
          />
        </DropdownMenuContent>
      </DropdownMenu>
    </TooltipProvider>
  );
}
