import type { SessionStoreEntry } from "@anthropic-ai/claude-agent-sdk";
import { claudeProtocolObjectSchema } from "./claude-agent-sdk-ingress-schemas";
import { basename } from "node:path";
import { z } from "zod";
import {
  agentMessagePartsFromText,
  detectAgentFileReferenceKind,
  findAgentMessageTextTokens,
  type AgentFileReference,
  type AgentSessionHistoryMessage,
  type AgentUserMessageDisplayPart,
} from "@openducktor/core";
import type {
  ClaudeHistoryConversationMessage,
  ClaudeHistoryMessage,
} from "./claude-agent-sdk-history-messages";
import type { ClaudeAcceptedUserMessage } from "./claude-agent-sdk-types";
import {
  type ClaudeDecodedToolResult,
  decodeClaudeToolResultValue,
  mergeTopLevelToolUseResult,
} from "./claude-agent-sdk-tool-shapes";

export type ClaudeLiveUserMessage = Omit<ClaudeAcceptedUserMessage, "parts" | "submissionId"> & {
  parts?: ClaudeAcceptedUserMessage["parts"];
};

const claudeHistoryContentBlockSchema = z.looseObject({
  source: z.unknown().optional(),
  text: z.string().optional(),
  title: z.string().optional(),
  type: z.string().optional(),
});
const claudeHistoryMessageContentSchema = z.looseObject({ content: z.unknown() });
const claudeHistorySourceSchema = z.looseObject({ media_type: z.string().optional() });
const claudeHistoryStringSchema = z.string().min(1);
const claudeHistoryStringArraySchema = z.array(claudeHistoryStringSchema);

export const mergeUnmatchedLiveUserMessages = (
  history: AgentSessionHistoryMessage[],
  liveUserMessages: readonly ClaudeLiveUserMessage[],
): AgentSessionHistoryMessage[] => {
  if (liveUserMessages.length === 0) return history;
  const projectedMessageIds = new Set(history.map((message) => message.messageId));
  const unmatched: AgentSessionHistoryMessage[] = [];
  for (const message of liveUserMessages) {
    if (
      message.hidden ||
      message.isManualCompaction ||
      projectedMessageIds.has(message.messageId)
    ) {
      continue;
    }
    const historyMessage: Extract<AgentSessionHistoryMessage, { role: "user" }> = {
      messageId: message.messageId,
      role: "user",
      timestamp: message.timestamp,
      text: message.nativeInput?.text ?? message.text,
      displayParts:
        message.nativeInput?.parts ??
        message.parts ??
        (message.text.length > 0 ? [{ kind: "text", text: message.text }] : []),
      state: "read",
      parts: [],
    };
    if (message.model) {
      historyMessage.model = message.model;
    }
    unmatched.push(historyMessage);
  }
  if (unmatched.length === 0) return history;
  unmatched.sort((left, right) => Date.parse(left.timestamp) - Date.parse(right.timestamp));
  const merged: AgentSessionHistoryMessage[] = [];
  let nextUserIndex = 0;
  for (const message of history) {
    const timestamp = Date.parse(message.timestamp);
    while (nextUserIndex < unmatched.length) {
      const userMessage = unmatched[nextUserIndex]!;
      if (Date.parse(userMessage.timestamp) > timestamp) break;
      merged.push(userMessage);
      nextUserIndex += 1;
    }
    merged.push(message);
  }
  return merged.concat(unmatched.slice(nextUserIndex));
};

const CLAUDE_HISTORY_ATTACHMENT_PATH_PREFIX = "claude-history://attachment/";

const MIME_EXTENSIONS = new Map<string, string>([
  ["application/pdf", ".pdf"],
  ["image/gif", ".gif"],
  ["image/jpeg", ".jpg"],
  ["image/png", ".png"],
  ["image/webp", ".webp"],
]);

const extensionForMime = (mime: string | undefined): string =>
  (mime ? MIME_EXTENSIONS.get(mime) : undefined) ?? "";

const claudeHistoryAttachmentPath = (messageId: string, index: number): string =>
  `${CLAUDE_HISTORY_ATTACHMENT_PATH_PREFIX}${encodeURIComponent(messageId)}/${index}`;

const claudeFileReference = (path: string): AgentFileReference => ({
  id: path,
  path,
  name: basename(path.replaceAll("\\", "/")),
  kind: detectAgentFileReferenceKind({ filePath: path }),
});

/** The `@path` references of Claude prompt text, read with the token grammar of every runtime. */
const readClaudeHistoryTextDisplayParts = (text: string): AgentUserMessageDisplayPart[] =>
  agentMessagePartsFromText(text, findAgentMessageTextTokens(text), (token) =>
    token.kind === "file_reference"
      ? {
          kind: "file_reference",
          file: claudeFileReference(token.path),
          sourceText: {
            value: text.slice(token.start, token.end),
            start: token.start,
            end: token.end,
          },
        }
      : null,
  );

export const readClaudeHistoryDisplayParts = (
  messageId: string,
  message: SessionStoreEntry[string],
): AgentUserMessageDisplayPart[] => {
  const parsedMessage = claudeHistoryMessageContentSchema.safeParse(message);
  if (!parsedMessage.success) {
    return [];
  }
  const content = parsedMessage.data.content;
  const textContent = claudeHistoryStringSchema.safeParse(content);
  if (textContent.success) {
    return readClaudeHistoryTextDisplayParts(textContent.data);
  }
  if (!Array.isArray(content)) {
    return [];
  }

  const parts: AgentUserMessageDisplayPart[] = [];
  let flattenedTextLength = 0;
  for (const [index, block] of content.entries()) {
    const parsedBlock = claudeHistoryContentBlockSchema.safeParse(block);
    if (!parsedBlock.success) {
      continue;
    }
    const blockValue = parsedBlock.data;
    const type = blockValue.type;
    if (type === "text") {
      const text = blockValue.text;
      if (text) {
        const sourceOffset = flattenedTextLength === 0 ? 0 : flattenedTextLength + 1;
        parts.push(
          ...readClaudeHistoryTextDisplayParts(text).map((part) => {
            if (part.kind !== "file_reference" || !part.sourceText) {
              return part;
            }
            return {
              ...part,
              sourceText: {
                ...part.sourceText,
                start: part.sourceText.start + sourceOffset,
                end: part.sourceText.end + sourceOffset,
              },
            };
          }),
        );
        flattenedTextLength = sourceOffset + text.length;
      }
      continue;
    }
    if (type === "image") {
      const source = claudeHistorySourceSchema.safeParse(blockValue.source);
      const mime = source.success ? source.data.media_type : undefined;
      const attachment = {
        id: `${messageId}:attachment:${index}`,
        path: claudeHistoryAttachmentPath(messageId, index),
        name: `Claude image attachment${extensionForMime(mime)}`,
        kind: "image" as const,
        localPreviewAvailable: false,
      };
      parts.push({
        kind: "attachment",
        attachment: mime ? { ...attachment, mime } : attachment,
      });
      continue;
    }
    if (type === "document") {
      const source = claudeHistorySourceSchema.safeParse(blockValue.source);
      const mime = source.success
        ? (source.data.media_type ?? "application/pdf")
        : "application/pdf";
      const title = blockValue.title;
      parts.push({
        kind: "attachment",
        attachment: {
          id: `${messageId}:attachment:${index}`,
          path: claudeHistoryAttachmentPath(messageId, index),
          name: title ?? `Claude document attachment${extensionForMime(mime) || ".pdf"}`,
          kind: "pdf",
          mime,
          localPreviewAvailable: false,
        },
      });
    }
  }
  return parts;
};

export const createLiveUserMessageResolver = (
  liveUserMessages: readonly ClaudeLiveUserMessage[],
) => {
  const consumedIndexes = new Set<number>();
  const findUnconsumedIndex = (predicate: (message: ClaudeLiveUserMessage) => boolean): number =>
    liveUserMessages.findIndex(
      (message, index) => !consumedIndexes.has(index) && predicate(message),
    );
  return (
    fallbackMessageId: string,
    text: string,
    timestamp: string,
  ): ClaudeLiveUserMessage | undefined => {
    let matchingIndex = findUnconsumedIndex((message) => message.messageId === fallbackMessageId);
    if (matchingIndex < 0) {
      matchingIndex = findUnconsumedIndex(
        (message) => message.text === text && message.timestamp === timestamp,
      );
    }
    const liveUserMessage = liveUserMessages[matchingIndex];
    if (!liveUserMessage) {
      return undefined;
    }
    consumedIndexes.add(matchingIndex);
    return liveUserMessage;
  };
};

export const readHistoryToolResults = (message: ClaudeHistoryConversationMessage) => {
  const readTopLevelToolUseResult = (): ClaudeDecodedToolResult["raw"] | null => {
    const camelCase = claudeProtocolObjectSchema.safeParse(message.toolUseResult);
    if (camelCase.success) {
      return camelCase.data;
    }
    const snakeCase = claudeProtocolObjectSchema.safeParse(message.tool_use_result);
    return snakeCase.success ? snakeCase.data : null;
  };
  const direct = decodeClaudeToolResultValue(message.tool_use_result, message.parent_tool_use_id, {
    allowNonToolResultType: true,
  });
  if (direct) {
    return [mergeTopLevelToolUseResult(direct, readTopLevelToolUseResult())];
  }
  const parsedMessage = claudeHistoryMessageContentSchema.safeParse(message.message);
  const content = parsedMessage.success ? parsedMessage.data.content : undefined;
  if (Array.isArray(content)) {
    const results: ClaudeDecodedToolResult[] = [];
    for (const block of content) {
      const result = decodeClaudeToolResultValue(block, message.parent_tool_use_id);
      if (result) {
        results.push(mergeTopLevelToolUseResult(result, readTopLevelToolUseResult()));
      }
    }
    if (results.length > 0) {
      return results;
    }
  }
  const camelCaseResult = decodeClaudeToolResultValue(
    message.toolUseResult,
    message.parent_tool_use_id,
    { allowNonToolResultType: true },
  );
  return camelCaseResult ? [camelCaseResult] : [];
};

const readStringArrayProp = (
  value: ClaudeHistoryMessage,
  key: "retracted_message_uuids" | "supersedes",
): string[] => {
  const parsed = claudeHistoryStringArraySchema.safeParse(value[key]);
  return parsed.success ? parsed.data : [];
};

export const retractedHistoryMessageIds = (entry: ClaudeHistoryMessage): string[] => [
  ...readStringArrayProp(entry, "supersedes"),
  ...readStringArrayProp(entry, "retracted_message_uuids"),
];

export const hasFinalStopStep = (message: Pick<AgentSessionHistoryMessage, "parts">): boolean =>
  message.parts.some(
    (part) => part.kind === "step" && part.phase === "finish" && part.reason === "stop",
  );
