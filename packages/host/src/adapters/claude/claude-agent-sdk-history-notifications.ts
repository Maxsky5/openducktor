import { readHistorySessionId } from "./claude-agent-sdk-history-entry";
import type { ClaudeHistoryMessage } from "./claude-agent-sdk-history-messages";
import {
  appendClaudeHistorySubagentSystemMessage,
  type ClaudeHistoryToolResultState,
  skipsClaudeHistoryNotification,
} from "./claude-agent-sdk-history-tool-results";
import {
  type ClaudeTaskNotification,
  parseClaudeTaskNotifications,
  readClaudeTaskNotificationText,
} from "./claude-agent-sdk-runtime-messages";
import type { ClaudeHistoryTaskNotificationMessage } from "./claude-agent-sdk-subagents";

type ClaudeTaskNotificationMessage = ClaudeHistoryTaskNotificationMessage;

const toClaudeTaskNotificationMessage = (
  entry: ClaudeHistoryMessage,
  notification: ClaudeTaskNotification,
): ClaudeTaskNotificationMessage => {
  const message: ClaudeTaskNotificationMessage = {
    type: "system",
    subtype: "task_notification",
    session_id: readHistorySessionId(entry),
    task_id: notification.taskId,
    status: notification.status,
  };
  if (entry.uuid) {
    message.uuid = entry.uuid;
  }
  if (notification.toolUseId) {
    message.tool_use_id = notification.toolUseId;
  }
  if (notification.outputFile) {
    message.output_file = notification.outputFile;
  }
  if (notification.summary) {
    message.summary = notification.summary;
  }
  if (notification.result) message.result = notification.result;
  return message;
};

/** Returns true when the entry is a delivered notification, which has no message of its own. */
export const applyClaudeHistoryTaskNotifications = (
  state: ClaudeHistoryToolResultState,
  entry: ClaudeHistoryMessage,
  timestamp: string,
): boolean => {
  const text = readClaudeTaskNotificationText(entry);
  if (!text) return false;
  const notifications = parseClaudeTaskNotifications(text);
  for (const notification of notifications) {
    if (skipsClaudeHistoryNotification(state, entry, notification, text)) continue;
    appendClaudeHistorySubagentSystemMessage({
      entry,
      message: toClaudeTaskNotificationMessage(entry, notification),
      state,
      timestamp,
    });
  }
  return entry.type === "user" && notifications.length > 0;
};
