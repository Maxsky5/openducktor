import type { ToolMeta } from "./agent-chat-message-card-model.types";
import { isToolMessageActive } from "./tool-lifecycle";

const parseFiniteTimestamp = (timestamp: string): number | null => {
  const parsed = Date.parse(timestamp);
  return Number.isFinite(parsed) ? parsed : null;
};

export const getToolDuration = (meta: ToolMeta, messageTimestamp: string): number | null => {
  if (isToolMessageActive(meta) || meta.startedAtMs === undefined) {
    return null;
  }
  const endedAtMs = meta.endedAtMs ?? parseFiniteTimestamp(messageTimestamp);
  if (endedAtMs === null || endedAtMs < meta.startedAtMs) {
    return null;
  }
  return endedAtMs - meta.startedAtMs;
};
