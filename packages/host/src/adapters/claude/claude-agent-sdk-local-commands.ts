import type { SDKMessage, SessionStoreEntry } from "@anthropic-ai/claude-agent-sdk";
import type { ClaudeHistoryMessage } from "./claude-agent-sdk-history-messages";
import type { ClaudeSdkUserMessageProjection } from "./claude-agent-sdk-message-projection";
import { z } from "zod";
import { historyMessageText, readStringProp } from "./claude-agent-sdk-utils";

const CLAUDE_SYNTHETIC_MODEL = "<synthetic>";
const CLAUDE_NO_RESPONSE_TEXT = "No response requested.";
const COMMAND_NAME_PATTERN = /<command-name>([\s\S]*?)<\/command-name>/;
const COMMAND_ARGS_PATTERN = /<command-args>([\s\S]*?)<\/command-args>/;
const LOCAL_COMMAND_STDOUT_PATTERN = /^<local-command-stdout>([\s\S]*)<\/local-command-stdout>$/;
const claudeSyntheticMessageSchema = z.looseObject({
  message: z.looseObject({ model: z.string().optional() }),
});

export const isClaudeSyntheticAssistantMessage = (
  message: SDKMessage | SessionStoreEntry,
): boolean => {
  const parsed = claudeSyntheticMessageSchema.safeParse(message);
  return parsed.success && parsed.data.message.model === CLAUDE_SYNTHETIC_MODEL;
};

/**
 * The CLI writes this synthetic reply when a turn has no model reply: on resume after a stopped
 * turn, and after a local command.
 */
export const isClaudeNoResponseAssistantMessage = (entry: SessionStoreEntry): boolean =>
  isClaudeSyntheticAssistantMessage(entry) &&
  historyMessageText(entry.message) === CLAUDE_NO_RESPONSE_TEXT;

/** The CLI writes one of these user entries when the user stops a turn. */
export const CLAUDE_USER_STOP_MARKERS = [
  "[Request interrupted by user]",
  "[Request interrupted by user for tool use]",
] as const;

const claudeUserStopMessageSchema = z.looseObject({
  type: z.literal("user"),
  message: z.looseObject({
    content: z
      .array(z.looseObject({ type: z.literal("text"), text: z.string() }))
      .nonempty()
      .transform((blocks) => blocks.map((block) => block.text)),
  }),
});

export const isClaudeUserStopMessage = (entry: ClaudeHistoryMessage): boolean => {
  const parsed = claudeUserStopMessageSchema.safeParse(entry);
  return (
    parsed.success &&
    parsed.data.message.content.every((text) =>
      CLAUDE_USER_STOP_MARKERS.some((marker) => text === marker),
    )
  );
};

export const readClaudeCommandEnvelope = (text: string): string | null => {
  const commandName = COMMAND_NAME_PATTERN.exec(text)?.[1]?.trim();
  if (!commandName) {
    return null;
  }
  const commandArgs = COMMAND_ARGS_PATTERN.exec(text)?.[1]?.trim();
  return commandArgs ? `${commandName} ${commandArgs}` : commandName;
};

export const readClaudeLocalCommandOutput = (content: string): string | null => {
  const match = LOCAL_COMMAND_STDOUT_PATTERN.exec(content.trim());
  return match ? (match[1]?.trim() ?? "") : null;
};

export const readClaudeQueueEntry = (entry: ClaudeHistoryMessage): string | null => {
  if (entry.type !== "queue-operation" || readStringProp(entry, "operation") !== "enqueue") {
    return null;
  }
  return readStringProp(entry, "content")?.trim() ?? null;
};

export const isClaudeMetaHistoryMessage = (entry: ClaudeHistoryMessage): boolean =>
  entry.isMeta === true ||
  entry.is_meta === true ||
  entry.isVisibleInTranscriptOnly === true ||
  entry.interruptedByShutdown === true;

/**
 * Reads the hidden-turn flag from a live SDK message. The CLI stores its "Continue from
 * where you left off." turn with `isMeta` and maps that field to `isSynthetic` on the
 * live stream, so the live predicate must read the wire field.
 */
export const isClaudeMetaStreamMessage = (message: ClaudeSdkUserMessageProjection): boolean =>
  message.isSynthetic === true;
