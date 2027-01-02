import type { NotificationOccurrence, WorkspaceSession } from "@openducktor/contracts";
import { handoffChatKey } from "../../domain/handoff-chat-key";
import { displayTitle } from "../../domain/workspace-sessions/workspace-session-title";
import type { SnoozeEnded } from "../agent-sessions/session-snooze-service";
import type { NotificationWorkspace } from "./workspace-notification-observer";

/** **Snooze ended** names the task, or the chat title as the session label. */
export const snoozeEndedOccurrence = (
  { workspaceId, workspaceName }: NotificationWorkspace,
  { chat, wakeAt, session }: SnoozeEnded,
  owner: { taskTitle?: string | undefined; record?: WorkspaceSession | undefined },
): NotificationOccurrence => {
  const occurrence: NotificationOccurrence = {
    occurrenceId: `session.snooze_ended:${workspaceId}:${handoffChatKey(chat)}:${wakeAt}`,
    kind: "session.snooze_ended",
    workspaceId,
    repositoryLabel: workspaceName,
    status: `Back in the session list of ${workspaceName}.`,
    navigationTarget:
      chat.kind === "task_session"
        ? { type: "agent_session", workspaceId, taskId: chat.taskId, session }
        : { type: "agent_session", workspaceId, session },
  };
  if (chat.kind === "task_session") {
    occurrence.task = owner.taskTitle
      ? { id: chat.taskId, title: owner.taskTitle }
      : { id: chat.taskId };
    occurrence.role = chat.role;
  } else if (owner.record) occurrence.sessionLabel = displayTitle(owner.record);
  return occurrence;
};
