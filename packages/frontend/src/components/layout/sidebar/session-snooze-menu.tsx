import type { AgentChatRef } from "@openducktor/contracts";
import {
  formatSessionWakeTime,
  SESSION_SNOOZE_LABELS,
  sessionEntrySnoozeAction,
  sessionSnoozeChoices,
} from "@openducktor/frontend-core/sessions/navigation/session-snooze";
import type { SessionNavigationEntry } from "@openducktor/frontend-core/sessions/navigation/session-navigation-read-model";
import { useSessionSnooze } from "@openducktor/frontend-core/sessions/navigation/use-session-snooze";
import { AlarmClock, AlarmClockOff } from "lucide-react";
import { type ReactElement, useId, useState } from "react";
import {
  ContextMenuGroup,
  ContextMenuItem,
  ContextMenuSeparator,
  ContextMenuSub,
  ContextMenuSubContent,
  ContextMenuSubTrigger,
} from "@/components/ui/context-menu";

/**
 * Snooze session or Wake session, and the separator under it. A row that needs you shows Snooze
 * session as unavailable with the reason under it. Without host support, the menu has neither.
 */
export function SessionSnoozeMenuItems({
  entry,
  onSnoozeCustom,
}: {
  entry: SessionNavigationEntry;
  onSnoozeCustom: (chat: AgentChatRef) => void;
}): ReactElement | null {
  const snooze = useSessionSnooze();
  const reasonId = useId();
  const action = sessionEntrySnoozeAction(entry);
  const { chat } = entry;
  if (!snooze.supported || !action || !chat) return null;
  let item: ReactElement;
  if (action.kind === "wake") {
    item = (
      <ContextMenuItem className="cursor-pointer" onSelect={() => void snooze.wake(chat)}>
        <AlarmClockOff aria-hidden="true" />
        {SESSION_SNOOZE_LABELS.wake}
      </ContextMenuItem>
    );
  } else if (action.unavailableReason) {
    item = (
      <>
        <ContextMenuItem disabled aria-describedby={reasonId}>
          <AlarmClock aria-hidden="true" />
          {SESSION_SNOOZE_LABELS.snooze}
        </ContextMenuItem>
        <p id={reasonId} className="px-2 pb-1.5 pl-8 text-xs text-muted-foreground">
          {action.unavailableReason}
        </p>
      </>
    );
  } else {
    item = (
      <ContextMenuSub>
        <ContextMenuSubTrigger className="cursor-pointer">
          <AlarmClock aria-hidden="true" />
          {SESSION_SNOOZE_LABELS.snooze}
        </ContextMenuSubTrigger>
        <ContextMenuSubContent className="min-w-56">
          <SessionSnoozeChoices
            onSnooze={(wakeAt) => void snooze.snooze(chat, wakeAt)}
            onCustom={() => onSnoozeCustom(chat)}
          />
        </ContextMenuSubContent>
      </ContextMenuSub>
    );
  }
  return (
    <>
      <ContextMenuGroup>{item}</ContextMenuGroup>
      <ContextMenuSeparator />
    </>
  );
}

/** The choices at the time the submenu opens. A timed choice shows its wake time on the right. */
function SessionSnoozeChoices({
  onSnooze,
  onCustom,
}: {
  onSnooze: (wakeAt: number | null) => void;
  onCustom: () => void;
}): ReactElement {
  const [now] = useState(Date.now);
  return (
    <>
      {sessionSnoozeChoices(now).map((choice) => {
        if (choice.id === "custom") {
          return (
            <ContextMenuItem key={choice.id} className="cursor-pointer" onSelect={onCustom}>
              {choice.label}
            </ContextMenuItem>
          );
        }
        const { wakeAt } = choice;
        return (
          <ContextMenuItem
            key={choice.id}
            className="cursor-pointer"
            onSelect={() => onSnooze(wakeAt)}
          >
            {choice.label}
            {wakeAt === null ? null : (
              <span className="ml-auto whitespace-nowrap pl-4 text-xs tabular-nums text-muted-foreground">
                {formatSessionWakeTime(wakeAt, now)}
              </span>
            )}
          </ContextMenuItem>
        );
      })}
    </>
  );
}
