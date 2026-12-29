import type { SDKMessage } from "@anthropic-ai/claude-agent-sdk";

export const readClaudeSdkMessageTimestamp = (message: SDKMessage, now: () => string): string => {
  const timestamp = "timestamp" in message ? message.timestamp : undefined;
  if (timestamp === undefined) return now();
  return Number.isNaN(Date.parse(timestamp)) ? now() : timestamp;
};

export const claudeReplyDurationMs = (
  startedAt: string | undefined,
  finishedAt: string | undefined,
): number | undefined => {
  if (startedAt === undefined || finishedAt === undefined) return undefined;
  const durationMs = Date.parse(finishedAt) - Date.parse(startedAt);
  return Number.isFinite(durationMs) && durationMs >= 0 ? durationMs : undefined;
};
