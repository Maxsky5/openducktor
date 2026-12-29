import type { AgentSessionRecord } from "@openducktor/contracts";
import { TEST_RUNNER_ID } from "./runner-fixture";

/** A saved Builder session of a task. Tests replace the fields they need. */
export const agentSessionRecordFixture = (
  externalSessionId: string,
  overrides: Partial<AgentSessionRecord> = {},
): AgentSessionRecord => ({
  runnerId: TEST_RUNNER_ID,
  externalSessionId,
  role: "build",
  runtimeKind: "opencode",
  workingDirectory: "/repo/worktree",
  startedAt: "2026-03-22T12:00:00.000Z",
  selectedModel: null,
  ...overrides,
});
