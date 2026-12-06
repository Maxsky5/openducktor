import { ShortcutButton } from "@/features/shortcuts/shortcut-controls";
import { AlertTriangle, LoaderCircle, SendHorizontal } from "lucide-react";
import { memo, type ReactElement } from "react";
import type { AgentChatPendingSendGroup } from "@openducktor/frontend-core/sessions/send/agent-chat.types";
import type { AgentChatComposerModel } from "./agent-chat.types";

/** The Send button. The feedback row of the composer shows what the message carries. */
export const AgentChatComposerSendControl = memo(function AgentChatComposerSendControl({
  sendDisabled,
  showSubmittingState,
}: {
  sendDisabled: boolean;
  showSubmittingState: boolean;
}): ReactElement {
  return (
    <ShortcutButton
      shortcutId="session-send"
      type="submit"
      size="icon"
      className="size-8 rounded-lg"
      aria-label={showSubmittingState ? "Preparing message" : "Send message"}
      disabled={sendDisabled}
    >
      {showSubmittingState ? (
        <LoaderCircle className="size-3.5 animate-spin" />
      ) : (
        <SendHorizontal className="size-3.5" />
      )}
    </ShortcutButton>
  );
});

/** Warnings of pending items, and the reason when they block Send. */
export function AgentChatComposerPendingNotices({
  pendingSendItems,
  pendingSendBlockedReason,
}: {
  pendingSendItems: AgentChatComposerModel["pendingSendItems"];
  pendingSendBlockedReason: string | null;
}): ReactElement | null {
  const warnings = visiblePendingSendGroups(pendingSendItems).flatMap((group) =>
    group.warning ? [{ key: group.key, warning: group.warning }] : [],
  );
  if (warnings.length === 0 && pendingSendBlockedReason === null) return null;
  return (
    <div className="flex flex-col gap-1 px-3 pt-2.5 text-[11px]">
      {warnings.map(({ key, warning }) => (
        <div
          key={key}
          className="flex items-start gap-1.5 text-amber-700 dark:text-amber-300"
          data-testid="agent-chat-pending-items-warning"
          role="status"
        >
          <AlertTriangle className="mt-px size-3.5 shrink-0" />
          <span>{warning}</span>
        </div>
      ))}
      {pendingSendBlockedReason !== null ? (
        <div
          className="flex items-start gap-1.5 text-destructive"
          data-testid="agent-chat-pending-items-blocked"
          role="alert"
        >
          <AlertTriangle className="mt-px size-3.5 shrink-0" />
          <span>{pendingSendBlockedReason}</span>
        </div>
      ) : null}
    </div>
  );
}

const visiblePendingSendGroups = (
  pendingSendItems: AgentChatComposerModel["pendingSendItems"],
): AgentChatPendingSendGroup[] => (pendingSendItems ?? []).filter((group) => group.count > 0);
