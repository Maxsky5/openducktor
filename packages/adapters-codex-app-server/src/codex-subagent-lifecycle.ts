import type { AgentSubagentStatus } from "@openducktor/core";
import type { CodexNotificationRecord } from "./types";

export type CodexSubagentLifecycleUpdate = {
  status: AgentSubagentStatus;
  allowStatusRestart: boolean;
  timestampMs: number;
  error?: string;
};

/** The time of a turn change in Unix seconds, or its receipt time when Codex gives none. */
const lifecycleTimestampMs = (seconds: number | null, receivedAt: string): number =>
  seconds === null ? Date.parse(receivedAt) : seconds * 1000;

export const codexSubagentLifecycleUpdateFromNotification = (
  notification: CodexNotificationRecord,
): CodexSubagentLifecycleUpdate | null => {
  if (notification.method === "turn/started") {
    const { turn } = notification.params;
    const status = turn.status;
    if (status !== "inProgress") {
      throw new Error(
        `Codex turn/started notification has unexpected turn status '${status ?? "missing"}'.`,
      );
    }
    return {
      status: "running",
      allowStatusRestart: true,
      timestampMs: lifecycleTimestampMs(turn.startedAt, notification.receivedAt),
    };
  }

  if (notification.method !== "turn/completed") {
    return null;
  }

  const { turn } = notification.params;
  const status = turn.status;
  if (status === "interrupted") {
    return null;
  }
  if (status === "completed") {
    return {
      status: "completed",
      allowStatusRestart: false,
      timestampMs: lifecycleTimestampMs(turn.completedAt, notification.receivedAt),
    };
  }
  if (status === "failed") {
    return {
      status: "error",
      allowStatusRestart: false,
      timestampMs: lifecycleTimestampMs(turn.completedAt, notification.receivedAt),
      error: turn.error?.message ?? "Codex subagent turn failed.",
    };
  }
  throw new Error(
    `Codex turn/completed notification has unexpected turn status '${status ?? "missing"}'.`,
  );
};
