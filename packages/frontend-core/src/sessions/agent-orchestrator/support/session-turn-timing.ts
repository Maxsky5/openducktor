import type { AgentSessionState } from "../../../types/agent-orchestrator";
import {
  type AssistantTurnTimingState,
  readTurnTimingFromLoadedMessages,
  resolveAssistantTurnDurationMs,
} from "./assistant-turn-duration";
import { createSessionMessagesState, getSessionMessages } from "./messages";

export type SessionTurnTiming = {
  recordTurnActivityTimestamp: (sessionKey: string, timestamp: string | number) => void;
  recordTurnUserMessageTimestamp: (
    sessionKey: string,
    timestamp: string | number,
  ) => number | undefined;
  readTurnUserMessageStartedAtMs: (sessionKey: string) => number | undefined;
  resolveTurnDurationMs: (
    sessionKey: string,
    externalSessionId: string,
    timestamp: string,
    messages?: AgentSessionState["messages"],
  ) => number | undefined;
  clearTurnDuration: (sessionKey: string, completedTimestamp?: string) => void;
  clearSession: (sessionKey: string) => void;
  clearAll: () => void;
};

const toTimestampMs = (timestamp: string | number): number | undefined => {
  const timestampMs = new Date(timestamp).getTime();
  return Number.isNaN(timestampMs) ? undefined : timestampMs;
};

export const createSessionTurnTiming = (): SessionTurnTiming => {
  const timingBySession: Record<string, AssistantTurnTimingState> = {};

  const clearSession = (sessionKey: string): void => {
    delete timingBySession[sessionKey];
  };

  return {
    recordTurnActivityTimestamp: (sessionKey, timestamp) => {
      const timestampMs = toTimestampMs(timestamp);
      if (timestampMs === undefined) {
        return;
      }
      const current = timingBySession[sessionKey]?.activityStartedAtMs;
      timingBySession[sessionKey] = {
        ...timingBySession[sessionKey],
        activityStartedAtMs: current !== undefined ? Math.min(current, timestampMs) : timestampMs,
      };
    },
    recordTurnUserMessageTimestamp: (sessionKey, timestamp) => {
      const timestampMs = toTimestampMs(timestamp);
      if (timestampMs === undefined) {
        return timingBySession[sessionKey]?.userAnchorAtMs;
      }
      const current = timingBySession[sessionKey]?.userAnchorAtMs;
      const userAnchorAtMs = current !== undefined ? Math.min(current, timestampMs) : timestampMs;
      timingBySession[sessionKey] = {
        ...timingBySession[sessionKey],
        userAnchorAtMs,
      };
      return userAnchorAtMs;
    },
    readTurnUserMessageStartedAtMs: (sessionKey) => timingBySession[sessionKey]?.userAnchorAtMs,
    resolveTurnDurationMs: (
      sessionKey,
      externalSessionId,
      timestamp,
      messages = createSessionMessagesState(externalSessionId),
    ) => {
      const completedAtMs = toTimestampMs(timestamp) ?? Date.now();
      const currentTiming = timingBySession[sessionKey] ?? {};
      const { activityStartedAtMs, previousAssistantCompletedAtMs } =
        currentTiming.activityStartedAtMs === undefined
          ? readTurnTimingFromLoadedMessages({
              messages: getSessionMessages({ externalSessionId, messages }),
              previousAssistantCompletedAtMs: currentTiming.previousAssistantCompletedAtMs,
              completedAtMs,
            })
          : currentTiming;
      const userAnchorAtMs = currentTiming.userAnchorAtMs;
      return resolveAssistantTurnDurationMs({
        activityStartedAtMs,
        userAnchorAtMs,
        previousAssistantCompletedAtMs,
        completedAtMs,
      });
    },
    clearTurnDuration: (sessionKey, completedTimestamp) => {
      const completedAtMs =
        completedTimestamp === undefined ? undefined : toTimestampMs(completedTimestamp);
      const nextTiming = { ...timingBySession[sessionKey] };
      delete nextTiming.activityStartedAtMs;
      delete nextTiming.userAnchorAtMs;
      if (completedAtMs !== undefined) {
        nextTiming.previousAssistantCompletedAtMs = completedAtMs;
      }
      if (Object.keys(nextTiming).length === 0) {
        clearSession(sessionKey);
        return;
      }
      timingBySession[sessionKey] = nextTiming;
    },
    clearSession,
    clearAll: () => {
      for (const sessionKey of Object.keys(timingBySession)) {
        delete timingBySession[sessionKey];
      }
    },
  };
};
