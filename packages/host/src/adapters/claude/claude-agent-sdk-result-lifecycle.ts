import type { SDKResultMessage } from "@anthropic-ai/claude-agent-sdk";
import type { AgentSessionTurnFinishedEvent } from "@openducktor/contracts";
import { z } from "zod";
import type { ClaudeHistoryResultMessage } from "./claude-agent-sdk-history-messages";

export type ClaudeResultLike = SDKResultMessage | ClaudeHistoryResultMessage;

const claudeResultErrorsSchema = z.array(z.unknown()).transform((errors) =>
  errors.flatMap((error) => {
    const parsedError = z.string().safeParse(error);
    return parsedError.success ? [parsedError.data] : [];
  }),
);
const claudeResultStringSchema = z.string();
const claudeQueuedTurnCountSchema = z.number().int().positive();

const readClaudeResultErrors = (message: ClaudeResultLike): string[] => {
  const errors = "errors" in message ? message.errors : undefined;
  const parsedErrors = claudeResultErrorsSchema.safeParse(errors);
  return parsedErrors.success ? parsedErrors.data : [];
};

const readClaudeResultText = (message: ClaudeResultLike): string => {
  const result = "result" in message ? message.result : undefined;
  const parsedResult = claudeResultStringSchema.safeParse(result);
  return parsedResult.success ? parsedResult.data.trim() : "";
};

export const failedClaudeResultText = (message: ClaudeResultLike): string => {
  const errors = readClaudeResultErrors(message);
  if (errors.length > 0) {
    return errors.join("\n");
  }
  const result = readClaudeResultText(message);
  if (result.length > 0) {
    return result;
  }
  return `Claude Agent SDK result failed: ${readClaudeResultTerminalReason(message) ?? String(message.subtype)}`;
};

export type ClaudeResultLifecycleOutcome = "completed" | "failed" | "awaiting_sdk_idle";

const readClaudeResultTerminalReason = (message: ClaudeResultLike): string | undefined => {
  const terminalReason = "terminal_reason" in message ? message.terminal_reason : undefined;
  const parsedTerminalReason = claudeResultStringSchema.safeParse(terminalReason);
  return parsedTerminalReason.success ? parsedTerminalReason.data : undefined;
};

const readClaudeResultStopReason = (message: ClaudeResultLike): string | undefined =>
  message.stop_reason ?? undefined;

/**
 * Claude Code 2.1.352 marks a finished turn as an error when auto mode could not check some of
 * its tool calls, also calls of a subagent that went on without them. Each such error ends with
 * this code. The turn itself completed, so it is a warning.
 */
const AUTO_MODE_UNCHECKED_CODE = "[auto_mode_unchecked]";

/** The warning of a completed result whose only errors are auto mode unchecked calls. */
export const claudeResultWarning = (
  message: ClaudeResultLike,
): NonNullable<AgentSessionTurnFinishedEvent["warning"]> | null => {
  if (
    message.subtype !== "success" ||
    message.is_error !== true ||
    readClaudeResultTerminalReason(message) !== "completed"
  ) {
    return null;
  }
  const errors = readClaudeResultErrors(message);
  return errors.length > 0 && errors.every((error) => error.endsWith(AUTO_MODE_UNCHECKED_CODE))
    ? { title: "Some actions did not run", message: errors.join("\n") }
    : null;
};

export const isFailedClaudeResult = (message: ClaudeResultLike): boolean => {
  if (claudeResultWarning(message) !== null) {
    return false;
  }
  if (message.subtype !== "success" || message.is_error === true) {
    return true;
  }
  const terminalReason = readClaudeResultTerminalReason(message);
  return Boolean(
    terminalReason &&
    terminalReason !== "completed" &&
    terminalReason !== "tool_deferred" &&
    terminalReason !== "background_requested",
  );
};

/**
 * A steered message stops the running turn. The CLI ends that turn with a queued turn, then
 * starts the next turn with the steered message. The turn did not fail. The terminal reason is
 * `aborted_streaming` when the model streams a reply, and `aborted_tools` when a tool runs.
 */
export const isClaudeResultStoppedBySteer = (
  message: ClaudeResultLike,
  hasUnreadSteer: boolean,
): boolean => {
  const terminalReason = readClaudeResultTerminalReason(message);
  return (
    hasUnreadSteer &&
    (terminalReason === "aborted_streaming" || terminalReason === "aborted_tools") &&
    claudeQueuedTurnCountSchema.safeParse(
      "queued_turn_count" in message ? message.queued_turn_count : undefined,
    ).success
  );
};

/** A user reject with `interrupt` ends the turn as `aborted_tools`. */
export const isClaudeResultStoppedByUserReject = (message: ClaudeResultLike): boolean =>
  readClaudeResultTerminalReason(message) === "aborted_tools";

export const successfulClaudeResultText = (message: ClaudeResultLike): string | null => {
  if (isFailedClaudeResult(message)) {
    return null;
  }
  const text = readClaudeResultText(message);
  return text.length > 0 ? text : null;
};

export const lifecycleOutcomeForClaudeResult = (
  message: ClaudeResultLike,
): ClaudeResultLifecycleOutcome => {
  if (isFailedClaudeResult(message)) {
    return "failed";
  }
  const terminalReason = readClaudeResultTerminalReason(message);
  if (terminalReason === "tool_deferred") {
    return "awaiting_sdk_idle";
  }
  return "completed";
};

export const finishReasonForClaudeStopReason = (
  stopReason: string | null | undefined,
): string | null => {
  if (!stopReason || stopReason === "tool_use") {
    return null;
  }
  if (stopReason === "end_turn" || stopReason === "stop_sequence") {
    return "stop";
  }
  return stopReason;
};

export const finishReasonForClaudeResult = (message: ClaudeResultLike): string | null => {
  const stopReason = readClaudeResultStopReason(message);
  const stopFinishReason = finishReasonForClaudeStopReason(stopReason);
  if (stopFinishReason) {
    return stopFinishReason;
  }
  return lifecycleOutcomeForClaudeResult(message) === "completed" ? "stop" : null;
};
