import type { AgentSessionHistoryMessage, AgentStreamPart } from "@openducktor/core";
import { z } from "zod";
import { readHistoryAssistantModel } from "./claude-agent-sdk-history-entry";
import type { ClaudeHistoryMessage } from "./claude-agent-sdk-history-messages";
import { parseClaudeHistoryAssistantEntry } from "./claude-agent-sdk-ingress-schemas";
import { isClaudeSyntheticAssistantMessage } from "./claude-agent-sdk-local-commands";
import { finishReasonForClaudeStopReason } from "./claude-agent-sdk-result-lifecycle";
import {
  createClaudeRunningToolPart,
  decodeClaudeToolUseBlock,
  isClaudeToolUseBlockType,
  timestampMs,
} from "./claude-agent-sdk-tool-shapes";
import {
  createClaudeFinishStepPart,
  createClaudeAssistantTextPart,
  projectClaudeAssistantBlock,
} from "./claude-agent-sdk-transcript-parts";
import type { ClaudeToolInput } from "./claude-agent-sdk-types";
import { historyMessageText, readStringProp } from "./claude-agent-sdk-utils";

export type MutableAssistantHistoryMessage = Extract<
  AgentSessionHistoryMessage,
  { role: "assistant" }
>;

// Claude writes reset times in Unix seconds. The SDK types do not declare these transcript fields.
const resetSecondsSchema = z.number().nonnegative();
const quotaLimitsResetSchema = z.object({
  quotaLimits: z.object({ resetsAt: resetSecondsSchema }),
});
const apiErrorResetSchema = z.object({
  apiErrorParams: z.object({ rate_limit_info: z.object({ resetsAt: resetSecondsSchema }) }),
});

/**
 * The reset time that Claude Code saves on the `rate_limit` error entry of a usage limit. It
 * writes `quotaLimits`, and also `apiErrorParams.rate_limit_info` for `usage_limit_reached`. One
 * runtime path writes neither, and the entry then has no reset time.
 */
export const readClaudeUsageLimitResetEpochMs = (
  entry: ClaudeHistoryMessage,
): number | undefined => {
  const quota = quotaLimitsResetSchema.safeParse(entry);
  if (quota.success) return quota.data.quotaLimits.resetsAt * 1000;
  const apiError = apiErrorResetSchema.safeParse(entry);
  return apiError.success
    ? apiError.data.apiErrorParams.rate_limit_info.resetsAt * 1000
    : undefined;
};

type SystemMessage = Extract<AgentSessionHistoryMessage, { role: "system" }>;
type ErrorNotice = SystemMessage & {
  notice: Extract<NonNullable<SystemMessage["notice"]>, { reason: "session_error" }>;
};

export const redactHistoryErrorText = (text: string, redact?: (value: string) => string): string =>
  redact ? redact(text) : text;

export const toAssistantErrorNotice = (
  entry: ClaudeHistoryMessage,
  timestamp: string,
  redact?: (value: string) => string,
): ErrorNotice | null => {
  const error = readStringProp(entry, "error");
  if (entry.type !== "assistant" || !error) return null;
  const assistant = parseClaudeHistoryAssistantEntry(entry).message;
  const rawText = historyMessageText(assistant) || `Claude API error: ${error}`;
  const message: ErrorNotice = {
    messageId: readStringProp(assistant, "id") ?? entry.uuid,
    role: "system",
    timestamp,
    text: redactHistoryErrorText(rawText, redact),
    notice: { tone: "error", reason: "session_error", title: "Error" },
    parts: [],
  };
  if (error === "rate_limit") {
    const resetsAtEpochMs = readClaudeUsageLimitResetEpochMs(entry);
    message.notice.usageLimit = resetsAtEpochMs === undefined ? {} : { resetsAtEpochMs };
  }
  return message;
};

/** Tool-call maps retain this object, so merge snapshots without replacing its identity. */
export const updateClaudeHistoryAssistantSnapshot = (
  current: MutableAssistantHistoryMessage,
  snapshot: MutableAssistantHistoryMessage,
): void => {
  const nextParts = new Map(snapshot.parts.map((part) => [part.partId, part]));
  const existingPartIds = new Set(current.parts.map((part) => part.partId));
  const parts = [
    ...current.parts.map((part) => nextParts.get(part.partId) ?? part),
    ...snapshot.parts.filter((part) => !existingPartIds.has(part.partId)),
  ];
  if (snapshot.text.trim().length > 0 && !snapshot.parts.some((part) => part.kind === "text")) {
    // Final text completes the last streamed text row instead of adding a second row.
    for (let index = parts.length - 1; index >= 0; index -= 1) {
      const part = parts[index];
      if (part?.kind !== "text") continue;
      parts[index] = createClaudeAssistantTextPart({
        messageId: snapshot.messageId,
        partId: part.partId,
        text: snapshot.text,
      });
      break;
    }
  }
  Object.assign(current, snapshot, {
    text: snapshot.text.trim().length > 0 ? snapshot.text : current.text,
    parts,
  });
};

export const addClaudeHistoryFinishStep = (
  message: MutableAssistantHistoryMessage,
  reason: string | null,
): void => {
  if (!reason) {
    return;
  }
  const part = createClaudeFinishStepPart({ messageId: message.messageId, reason });
  if (
    message.parts.some((candidate) => candidate.kind === "step" && candidate.partId === part.partId)
  ) {
    return;
  }
  message.parts.push(part);
};

export const clearClaudeHistoryAssistantFinality = (
  message: MutableAssistantHistoryMessage,
): void => {
  message.parts = message.parts.filter((part) => part.kind !== "step" || part.phase !== "finish");
  delete message.model;
  delete message.durationMs;
};

export const isLiveFinalAssistantStopReason = (stopReason: string | undefined): boolean =>
  stopReason === "end_turn" || stopReason === "stop_sequence";

export const moveNestedResultToEnd = (
  history: AgentSessionHistoryMessage[],
  message: MutableAssistantHistoryMessage,
  timestamp: string,
  includeNestedEntries: boolean | undefined,
): void => {
  if (!includeNestedEntries) {
    return;
  }
  const index = history.indexOf(message);
  if (index < 0 || index === history.length - 1) {
    return;
  }
  history.splice(index, 1);
  message.timestamp = timestamp;
  history.push(message);
};

type ProjectClaudeHistoryAssistantMessageInput = {
  entry: ClaudeHistoryMessage;
  timestamp: string;
  toolInputsByCallId: Map<string, ClaudeToolInput>;
  toolMessageIdsByCallId: Map<string, string>;
  toolNamesByCallId: Map<string, string>;
};

type ClaudeHistoryAssistantProjection = {
  message: MutableAssistantHistoryMessage;
  stopReason: string | undefined;
};

export const projectClaudeHistoryAssistantMessage = ({
  entry,
  timestamp,
  toolInputsByCallId,
  toolMessageIdsByCallId,
  toolNamesByCallId,
}: ProjectClaudeHistoryAssistantMessageInput): ClaudeHistoryAssistantProjection | null => {
  if (entry.type !== "assistant") {
    return null;
  }
  if (isClaudeSyntheticAssistantMessage(entry)) {
    return null;
  }
  const assistantEntry = parseClaudeHistoryAssistantEntry(entry);
  const responseId = readStringProp(assistantEntry.message, "id");
  const content = assistantEntry.message.content;
  const text = historyMessageText(assistantEntry.message);
  const parts: AgentStreamPart[] = [];
  const stopReason = readStringProp(assistantEntry.message, "stop_reason");
  const messageId = responseId ?? entry.uuid;
  // Claude writes a tool call when the model asks for it, so the entry time is the call start.
  // An entry without its own time gives no start.
  const entryTimestamp = readStringProp(entry, "timestamp");
  const startedAtMs = entryTimestamp ? timestampMs(entryTimestamp) : undefined;
  const hasToolUse = content.some((block) =>
    isClaudeToolUseBlockType(readStringProp(block, "type")),
  );
  for (const [index, block] of content.entries()) {
    const type = readStringProp(block, "type");
    const part = projectClaudeAssistantBlock({ block, index, messageId, hasToolUse });
    if (part) {
      // Final text uses the response identity, as the live assistant_message does.
      if (part.kind !== "text" || hasToolUse || !isLiveFinalAssistantStopReason(stopReason)) {
        parts.push(part);
      }
      continue;
    }
    if (isClaudeToolUseBlockType(type)) {
      const toolUse = decodeClaudeToolUseBlock({
        block,
        fallbackMessageId: entry.uuid,
        index,
      });
      if (toolUse) {
        parts.push(createClaudeRunningToolPart({ messageId, startedAtMs, toolUse }));
        toolMessageIdsByCallId.set(toolUse.callId, messageId);
        toolNamesByCallId.set(toolUse.callId, toolUse.toolName);
        if (toolUse.input) {
          toolInputsByCallId.set(toolUse.callId, toolUse.input);
        }
      }
      continue;
    }
  }
  if (text.trim().length === 0 && parts.length === 0) {
    return null;
  }
  const model = readHistoryAssistantModel(entry, assistantEntry.message.model);
  const assistantMessage: MutableAssistantHistoryMessage = {
    messageId,
    role: "assistant",
    timestamp,
    text,
    parts,
  };
  if (model) {
    assistantMessage.model = model;
    assistantMessage.reportedModelId = model.modelId;
  }
  if (text.trim().length > 0) {
    addClaudeHistoryFinishStep(assistantMessage, finishReasonForClaudeStopReason(stopReason));
  }
  return { message: assistantMessage, stopReason };
};
