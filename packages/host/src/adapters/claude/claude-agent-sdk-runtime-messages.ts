import type { ClaudeHistoryMessage } from "./claude-agent-sdk-history-messages";
import { parseClaudeHistoryConversationEntry } from "./claude-agent-sdk-ingress-schemas";
import { readClaudeQueueEntry } from "./claude-agent-sdk-local-commands";
import { z } from "zod";

export type ClaudeTaskNotification = {
  outputFile?: string;
  result?: string;
  status: "completed" | "failed" | "stopped";
  summary?: string;
  taskId: string;
  toolUseId?: string;
};

export type ClaudeBackgroundAgentLaunch = {
  agentId: string;
  outputFile?: string;
  status: "async_launched";
};

const taskNotificationContentSchema = z.string();

const readXmlElement = (xml: string, name: string): string | undefined => {
  const openingTag = `<${name}>`;
  const closingTag = `</${name}>`;
  const valueStart = xml.indexOf(openingTag);
  if (valueStart < 0) {
    return undefined;
  }
  const contentStart = valueStart + openingTag.length;
  const valueEnd = xml.indexOf(closingTag, contentStart);
  if (valueEnd < 0) {
    return undefined;
  }
  const value = xml.slice(contentStart, valueEnd).trim();
  return value.length > 0 ? value : undefined;
};

const readXmlElements = (xml: string, name: string): string[] => {
  const values: string[] = [];
  const openingTag = `<${name}>`;
  const closingTag = `</${name}>`;
  let searchFrom = 0;
  while (searchFrom < xml.length) {
    const valueStart = xml.indexOf(openingTag, searchFrom);
    if (valueStart < 0) {
      break;
    }
    const contentStart = valueStart + openingTag.length;
    const valueEnd = xml.indexOf(closingTag, contentStart);
    if (valueEnd < 0) {
      break;
    }
    const value = xml.slice(contentStart, valueEnd).trim();
    if (value.length > 0) {
      values.push(value);
    }
    searchFrom = valueEnd + closingTag.length;
  }
  return values;
};

/** The text of a task notification. Claude queues it when the task ends, then delivers a copy. */
export const readClaudeTaskNotificationText = (entry: ClaudeHistoryMessage): string | null => {
  let content = readClaudeQueueEntry(entry);
  if (entry.type === "user") {
    const messageContent = parseClaudeHistoryConversationEntry(entry).message.content;
    const parsedContent = taskNotificationContentSchema.safeParse(messageContent);
    content = parsedContent.success ? parsedContent.data.trim() : null;
  }
  return content?.startsWith("<task-notification>") && content.endsWith("</task-notification>")
    ? content
    : null;
};

export const parseClaudeTaskNotifications = (content: string): ClaudeTaskNotification[] => {
  const taskIds = readXmlElements(content, "task-id");
  const toolUseId = readXmlElement(content, "tool-use-id");
  const nativeStatus = readXmlElement(content, "status");
  // Claude writes "killed" for some stopped tasks, such as a command that reached its time limit.
  const status = nativeStatus === "killed" ? "stopped" : nativeStatus;
  if (
    taskIds.length === 0 ||
    (status !== "completed" && status !== "failed" && status !== "stopped")
  ) {
    return [];
  }
  const outputFile = readXmlElement(content, "output-file");
  const summary = readXmlElement(content, "summary");
  const result = taskIds.length === 1 ? readXmlElement(content, "result") : undefined;
  return taskIds
    .filter((taskId) => !taskId.startsWith("__orphan_summary__"))
    .map((taskId) => {
      const notification: ClaudeTaskNotification = { taskId, status };
      if (toolUseId) {
        notification.toolUseId = toolUseId;
      }
      if (outputFile) {
        notification.outputFile = outputFile;
      }
      if (summary) {
        notification.summary = summary;
      }
      if (result) notification.result = result;
      return notification;
    });
};

export const readClaudeBackgroundAgentLaunch = (
  resultText: string,
): ClaudeBackgroundAgentLaunch | null => {
  const lines = resultText.trim().split(/\r?\n/);
  if (!lines[0]?.startsWith("Async agent launched successfully.")) {
    return null;
  }
  const agentIdLine = lines.find((line) => line.startsWith("agentId: "));
  const agentId = agentIdLine?.slice("agentId: ".length).trim().split(/\s/, 1)[0];
  if (!agentId) {
    return null;
  }
  const outputFileLine = lines.find((line) => line.startsWith("output_file: "));
  const outputFile = outputFileLine?.slice("output_file: ".length).trim();
  const launch: ClaudeBackgroundAgentLaunch = {
    agentId,
    status: "async_launched",
  };
  if (outputFile) {
    launch.outputFile = outputFile;
  }
  return launch;
};
