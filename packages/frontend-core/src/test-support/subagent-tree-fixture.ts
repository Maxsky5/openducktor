import type { AgentSessionHistoryMessage } from "@openducktor/core";
import type { SubagentLink, SubagentRun } from "@openducktor/contracts";
import { TEST_RUNNER_ID } from "./runner-fixture";
import { workspaceSessionRecord } from "./workspace-session-fixtures";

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

/** The run of an OpenDucktor subagent. */
export const subagentRunOf = (
  subagentId: string,
  overrides: Partial<SubagentRun> = {},
): SubagentRun => ({
  title: `Review ${subagentId}`,
  subagentId,
  runId: `run-${subagentId}`,
  status: "active",
  startedAt: "2026-03-01T10:00:00Z",
  promptPreview: "Check the change",
  model: { runtimeKind: "codex", runtimeProfileId: "codex", providerId: "openai", modelId: "gpt" },
  waitingFor: [],
  pendingInput: [],
  ...overrides,
});

export const workspaceChatOf = (sessionId: string, workspaceId = "workspace") => ({
  kind: "workspace_session" as const,
  workspaceId,
  sessionId,
});

/** The saved link of an OpenDucktor subagent of a workspace session. */
export const subagentLinkOf = (
  subagentId: string,
  parentId: string,
  workspaceId?: string,
): SubagentLink => ({
  kind: "workspace_session",
  parent: workspaceChatOf(parentId, workspaceId),
  child: workspaceChatOf(subagentId, workspaceId),
  subagentId,
  title: `Review ${subagentId}`,
  record: workspaceSessionRecord(subagentId),
});
