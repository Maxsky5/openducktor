import { TEST_RUNNER_ID } from "../../test-support/runner-fixture";
import type { AgentSessionRecord } from "@openducktor/contracts";
import type { ResolvedTaskCard as TaskCard } from "@openducktor/workflows";
import { createTaskCardFixture } from "../../test-support/shared-test-fixtures";

export const taskFixture: TaskCard = createTaskCardFixture();

/** A task whose build role is unavailable for new sessions. */
export const unavailableBuildTaskFixture: TaskCard = {
  ...taskFixture,
  agentWorkflows: {
    spec: { required: true, canSkip: false, available: true, completed: false },
    planner: { required: true, canSkip: false, available: false, completed: false },
    build: { required: true, canSkip: false, available: false, completed: false },
    qa: { required: true, canSkip: false, available: false, completed: false },
  },
};

export const persistedSessionFixture: AgentSessionRecord = {
  runnerId: TEST_RUNNER_ID,
  runtimeKind: "opencode",
  externalSessionId: "external-1",
  role: "build",
  startedAt: "2026-02-22T08:00:00.000Z",
  workingDirectory: "/tmp/repo/worktree",
  selectedModel: null,
};

export const BUILD_SELECTION = {
  runtimeKind: "opencode" as const,
  providerId: "openai",
  modelId: "gpt-5",
  variant: "default",
  profileId: "build",
};
