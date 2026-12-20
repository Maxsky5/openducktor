import type { AgentChatRef } from "@openducktor/contracts";
import {
  formatSessionWakeTime,
  SESSION_SNOOZE_LABELS,
  sessionEntrySnoozeAction,
  sessionSnoozeChoices,
  sessionSnoozeText,
} from "@openducktor/frontend-core/sessions/navigation/session-snooze";
import type { SessionNavigationEntry } from "@openducktor/frontend-core/sessions/navigation/session-navigation-read-model";
import { useSessionSnooze } from "@openducktor/frontend-core/sessions/navigation/use-session-snooze";
import { AlarmClock, AlarmClockOff } from "lucide-react";
import { Fragment, type ReactElement, useId, useState } from "react";
import {
  ContextMenuItem,
  ContextMenuSeparator,
  ContextMenuSub,
  ContextMenuSubContent,
  ContextMenuSubTrigger,
} from "@/components/ui/context-menu";
import { DropdownMenuItem, DropdownMenuSeparator } from "@/components/ui/dropdown-menu";
import { useSetSessionRowAside } from "./session-entry-preview";

/**
 * Snooze session or Wake session, in the group of the triage actions of the row. A row that needs
 * you shows Snooze session as unavailable with the reason in the item, so keyboard and screen
 * reader users reach it too. Without host support, the menu has neither.
 */
export function SessionSnoozeMenuItem({
  entry,
  onSnoozeCustom,
}: {
  entry: SessionNavigationEntry;
  onSnoozeCustom: (chat: AgentChatRef) => void;
}): ReactElement | null {
  const snooze = useSessionSnooze();
  // The row leaves with a snooze or a wake, so the focus stays at its place.
  const setAside = useSetSessionRowAside();
  // The item keeps its action as its name; the reason or the wake time describes it.
  const labelId = useId();
  const detailId = useId();
  // The menu mounts when it opens, so the wake time reads the clock of that moment.
  const [now] = useState(Date.now);
  const action = sessionEntrySnoozeAction(entry, snooze.supported);
  if (!action) return null;
  const { chat } = action;
  if (action.kind === "wake") {
    // The current snooze shows as a second line, in the words of the preview card, so it does not
    // read as the time that the action sets, as the times of the snooze choices do.
    return (
      <ContextMenuItem
        className="cursor-pointer items-start"
        aria-labelledby={labelId}
        aria-describedby={detailId}
        onSelect={() => {
          setAside(entry.key);
          void snooze.wake(chat);
        }}
      >
        <AlarmClockOff aria-hidden="true" className="mt-0.5" />
        <span className="flex min-w-0 flex-col">
          <span id={labelId}>{SESSION_SNOOZE_LABELS.wake}</span>
          <span id={detailId} className="text-xs text-muted-foreground">
            {sessionSnoozeText(action.snooze, now)}
          </span>
        </span>
      </ContextMenuItem>
    );
  }
  if (action.unavailableReason) {
    return (
      <ContextMenuItem
        aria-disabled="true"
        aria-labelledby={labelId}
        aria-describedby={detailId}
        className="items-start text-muted-foreground focus:text-muted-foreground"
        onSelect={(event) => event.preventDefault()}
      >
        <AlarmClock aria-hidden="true" className="mt-0.5" />
        <span className="flex min-w-0 flex-col">
          <span id={labelId}>{SESSION_SNOOZE_LABELS.snooze}</span>
          <span id={detailId} className="text-xs">
            {action.unavailableReason}
          </span>
        </span>
      </ContextMenuItem>
    );
  }
  return (
    <ContextMenuSub>
      <ContextMenuSubTrigger className="cursor-pointer">
        <AlarmClock aria-hidden="true" />
        {SESSION_SNOOZE_LABELS.snooze}
      </ContextMenuSubTrigger>
      <ContextMenuSubContent className="min-w-56">
        <SessionSnoozeChoices
          menu="context"
          now={now}
          onSnooze={(wakeAt) => {
            setAside(entry.key);
            void snooze.snooze(chat, wakeAt);
          }}
          onCustom={() => {
            setAside(entry.key);
            onSnoozeCustom(chat);
          }}
        />
      </ContextMenuSubContent>
    </ContextMenuSub>
  );
}

const WAKE_TIME_CLASS_NAME =
  "ml-auto whitespace-nowrap pl-4 text-xs tabular-nums text-muted-foreground";

const MENU_PARTS = {
  context: { Item: ContextMenuItem, Separator: ContextMenuSeparator },
  dropdown: { Item: DropdownMenuItem, Separator: DropdownMenuSeparator },
} as const;

/**
 * The choices at the time the menu opens. A timed choice shows its wake time on the right. A
 * separator keeps the timed choices apart from the choices without a preset time.
 */
export function SessionSnoozeChoices({
  menu,
  now,
  onSnooze,
  onCustom,
}: {
  /** The row menu or the menu of the snooze button of the row. */
  menu: keyof typeof MENU_PARTS;
  now: number;
  onSnooze: (wakeAt: number | null) => void;
  onCustom: () => void;
}): ReactElement {
  const { Item, Separator } = MENU_PARTS[menu];
  return (
    <>
      {sessionSnoozeChoices(now).map((choice) => {
        if (choice.id === "indefinite") {
          return (
            <Fragment key={choice.id}>
              <Separator />
              <Item className="cursor-pointer" onSelect={() => onSnooze(null)}>
                {choice.label}
              </Item>
            </Fragment>
          );
        }
        if (choice.id === "custom") {
          return (
            <Item key={choice.id} className="cursor-pointer" onSelect={onCustom}>
              {choice.label}
            </Item>
          );
        }
        const { wakeAt } = choice;
        return (
          <Item key={choice.id} className="cursor-pointer" onSelect={() => onSnooze(wakeAt)}>
            {choice.label}
            <span className={WAKE_TIME_CLASS_NAME}>{formatSessionWakeTime(wakeAt, now)}</span>
          </Item>
        );
      })}
    </>
  );
}
