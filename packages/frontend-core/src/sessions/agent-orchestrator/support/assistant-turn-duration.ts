import type { AgentStreamPart } from "@openducktor/core";
import type { AgentChatMessage } from "../../../types/agent-orchestrator";
import { messageTimestampMs } from "./message-timestamp-ordering";
import { isFinalAssistantChatMessage } from "./messages";

export type AssistantTurnTimingState = {
  activityStartedAtMs?: number;
  userAnchorAtMs?: number;
  previousAssistantCompletedAtMs?: number;
};

export type AssistantTurnDurationWindow = {
  [Key in keyof AssistantTurnTimingState]: AssistantTurnTimingState[Key] | undefined;
} & { completedAtMs: number };

// Turn timing runs for each message of a history read, so it checks numbers without a schema.
const isFiniteTimestamp = (value: number | undefined): value is number => Number.isFinite(value);

export const mergeTurnActivityTimestamp = (
  currentTimestampMs: number | undefined,
  candidateTimestampMs: number | undefined,
): number | undefined => {
  if (!isFiniteTimestamp(candidateTimestampMs)) {
    return currentTimestampMs;
  }
  if (!isFiniteTimestamp(currentTimestampMs)) {
    return candidateTimestampMs;
  }

  return Math.min(currentTimestampMs, candidateTimestampMs);
};

const resolveBoundedUserAnchorAtMs = ({
  userAnchorAtMs,
  previousAssistantCompletedAtMs,
  completedAtMs,
}: {
  userAnchorAtMs: number | undefined;
  previousAssistantCompletedAtMs: number | undefined;
  completedAtMs: number;
}): number | undefined => {
  if (!isFiniteTimestamp(userAnchorAtMs)) {
    return undefined;
  }
  if (userAnchorAtMs > completedAtMs) {
    return undefined;
  }
  if (
    isFiniteTimestamp(previousAssistantCompletedAtMs) &&
    userAnchorAtMs < previousAssistantCompletedAtMs
  ) {
    return undefined;
  }

  return userAnchorAtMs;
};

export const resolveAssistantTurnDurationMs = ({
  activityStartedAtMs,
  userAnchorAtMs,
  previousAssistantCompletedAtMs,
  completedAtMs,
}: AssistantTurnDurationWindow): number | undefined => {
  const boundedUserAnchorAtMs = resolveBoundedUserAnchorAtMs({
    userAnchorAtMs,
    previousAssistantCompletedAtMs,
    completedAtMs,
  });
  const startedAtMs = isFiniteTimestamp(activityStartedAtMs)
    ? Math.max(activityStartedAtMs, boundedUserAnchorAtMs ?? activityStartedAtMs)
    : boundedUserAnchorAtMs;
  if (startedAtMs === undefined || completedAtMs < startedAtMs) {
    return undefined;
  }

  return completedAtMs - startedAtMs;
};

export const readAssistantActivityStartedAtMsFromParts = (
  parts: AgentStreamPart[],
): number | undefined => {
  let activityStartedAtMs: number | undefined;
  for (const part of parts) {
    if (part.kind === "tool" || part.kind === "subagent") {
      activityStartedAtMs = mergeTurnActivityTimestamp(activityStartedAtMs, part.startedAtMs);
    }
  }
  return activityStartedAtMs;
};

const readChatMessageTimestampMs = (message: AgentChatMessage): number | undefined =>
  messageTimestampMs(message) ?? undefined;

const readChatMessageActivityStartedAtMs = (message: AgentChatMessage): number | undefined => {
  if (message.role === "assistant") {
    return readChatMessageTimestampMs(message);
  }
  if (message.role === "tool" && message.meta?.kind === "tool") {
    return mergeTurnActivityTimestamp(
      message.meta.startedAtMs,
      mergeTurnActivityTimestamp(
        message.meta.observedStartedAtMs,
        readChatMessageTimestampMs(message),
      ),
    );
  }
  if (message.role === "system" && message.meta?.kind === "subagent") {
    return mergeTurnActivityTimestamp(
      message.meta.startedAtMs,
      readChatMessageTimestampMs(message),
    );
  }

  return undefined;
};

export const readAssistantActivityStartedAtMsFromMessages = ({
  messages,
  startIndex = 0,
  previousAssistantCompletedAtMs,
  completedAtMs,
}: {
  messages: readonly AgentChatMessage[];
  startIndex?: number;
  previousAssistantCompletedAtMs: number | undefined;
  completedAtMs: number;
}): number | undefined => {
  let activityStartedAtMs: number | undefined;

  for (let index = startIndex; index < messages.length; index += 1) {
    const message = messages[index];
    if (!message) continue;
    const timestampMs = readChatMessageTimestampMs(message);
    if (!isFiniteTimestamp(timestampMs)) {
      continue;
    }
    if (timestampMs > completedAtMs) {
      continue;
    }
    if (
      isFiniteTimestamp(previousAssistantCompletedAtMs) &&
      timestampMs <= previousAssistantCompletedAtMs
    ) {
      continue;
    }

    activityStartedAtMs = mergeTurnActivityTimestamp(
      activityStartedAtMs,
      readChatMessageActivityStartedAtMs(message),
    );
  }

  return activityStartedAtMs;
};

const resolvePreviousAssistantCompletedAtMs = ({
  messages,
  previousAssistantCompletedAtMs,
  completedAtMs,
}: {
  messages: readonly AgentChatMessage[];
  previousAssistantCompletedAtMs: number | undefined;
  completedAtMs: number;
}): number | undefined => {
  let latestCompletedAtMs = previousAssistantCompletedAtMs;

  for (const message of messages) {
    if (!isFinalAssistantChatMessage(message)) {
      continue;
    }
    const timestampMs = readChatMessageTimestampMs(message);
    if (!isFiniteTimestamp(timestampMs) || timestampMs >= completedAtMs) {
      continue;
    }
    latestCompletedAtMs = Math.max(latestCompletedAtMs ?? timestampMs, timestampMs);
  }

  return latestCompletedAtMs;
};

type LoadedTurnTiming = {
  activityStartedAtMs: number | undefined;
  previousAssistantCompletedAtMs: number | undefined;
};

export const readTurnTimingFromLoadedMessages = ({
  messages,
  previousAssistantCompletedAtMs,
  completedAtMs,
}: {
  messages: readonly AgentChatMessage[];
  previousAssistantCompletedAtMs: number | undefined;
  completedAtMs: number;
}): LoadedTurnTiming => {
  const loadedPreviousAssistantCompletedAtMs = resolvePreviousAssistantCompletedAtMs({
    messages,
    previousAssistantCompletedAtMs,
    completedAtMs,
  });
  return {
    activityStartedAtMs: readAssistantActivityStartedAtMsFromMessages({
      messages,
      previousAssistantCompletedAtMs: loadedPreviousAssistantCompletedAtMs,
      completedAtMs,
    }),
    previousAssistantCompletedAtMs: loadedPreviousAssistantCompletedAtMs,
  };
};
