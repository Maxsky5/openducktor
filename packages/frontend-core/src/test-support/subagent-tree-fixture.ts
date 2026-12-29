import type { AgentSessionHistoryMessage } from "@openducktor/core";
import { TEST_RUNNER_ID } from "./runner-fixture";

/** The parent session of a subagent tree. */
export const subagentParent = {
  runnerId: TEST_RUNNER_ID,
  runtimeKind: "codex" as const,
  workingDirectory: "/repo",
  externalSessionId: "root",
  sessionScope: { kind: "repository" as const, workspaceId: "workspace" },
};

/** A history whose messages each start one completed subagent. */
export const subagentHistoryOf = (...ids: string[]): AgentSessionHistoryMessage[] =>
  ids.map((id) => ({
    messageId: `message:${id}`,
    role: "assistant",
    timestamp: "2026-12-21T08:00:00.000Z",
    text: "",
    parts: [
      {
        kind: "subagent",
        messageId: `message:${id}`,
        partId: id,
        correlationKey: id,
        status: "completed",
        description: `Task ${id}`,
        externalSessionId: id,
        startedAtMs: 1_000,
        endedAtMs: 2_000,
      },
    ],
  }));
