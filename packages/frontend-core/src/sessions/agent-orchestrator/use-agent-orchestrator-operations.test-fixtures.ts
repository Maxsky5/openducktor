import { TEST_RUNNER_ID } from "../../test-support/runner-fixture";
import { createTaskCardFixture } from "@openducktor/frontend-core/test-support/shared-test-fixtures";
import {
  type AgentSessionRecord,
  OPENCODE_RUNTIME_DESCRIPTOR,
  type RuntimeInstanceSummary,
} from "@openducktor/contracts";
import type { ResolvedTaskCard as TaskCard } from "@openducktor/workflows";

export const taskFixture: TaskCard = {
  ...createTaskCardFixture(),
  id: "task-1",
  title: "Task",
  description: "",
  status: "open",
  priority: 2,
  issueType: "task",
  removeWorktreeOnClose: null,
  availableActions: [],
  labels: [],
  artifactSummary: {
    spec: { present: false },
    plan: { present: false },
    qaReport: { present: false },
  },
  agentWorkflows: {
    spec: { required: false, canSkip: true, available: true, completed: false },
    planner: { required: false, canSkip: true, available: true, completed: false },
    build: { required: true, canSkip: false, available: true, completed: false },
    qa: { required: false, canSkip: true, available: false, completed: false },
  },
  updatedAt: "2026-02-22T08:00:00.000Z",
  createdAt: "2026-02-22T08:00:00.000Z",
};

const taskFixture2: TaskCard = {
  ...createTaskCardFixture(),
  ...taskFixture,
  id: "task-2",
  title: "Task 2",
};

export const createUnavailableBuildTaskFixture = (overrides: Partial<TaskCard> = {}): TaskCard => ({
  ...createTaskCardFixture(),
  ...taskFixture,
  status: "open",
  agentWorkflows: {
    spec: { required: true, canSkip: false, available: true, completed: false },
    planner: { required: true, canSkip: false, available: false, completed: false },
    build: { required: true, canSkip: false, available: false, completed: false },
    qa: { required: true, canSkip: false, available: false, completed: false },
  },
  ...overrides,
});

export const persistedSessionFixture: AgentSessionRecord = {
  runnerId: TEST_RUNNER_ID,
  runtimeKind: "opencode",
  externalSessionId: "external-1",
  role: "build",
  startedAt: "2026-02-22T08:00:00.000Z",
  workingDirectory: "/tmp/repo/worktree",
  selectedModel: null,
};

export const taskFixtureWithPersistedBuildSession: TaskCard = {
  ...createTaskCardFixture(),
  ...taskFixture,
};

export const taskFixture2WithPersistedBuildSession: TaskCard = {
  ...createTaskCardFixture(),
  ...taskFixture2,
};

export const buildBootstrapFixture = {
  runtimeKind: "opencode",
  workingDirectory: "/tmp/repo/worktree",
} as const;

export const createWorktreeRuntimeFixture = (
  overrides: Partial<RuntimeInstanceSummary> = {},
): RuntimeInstanceSummary => ({
  kind: "opencode",
  runtimeId: "runtime-1",
  runtimeRoute: {
    type: "local_http",
    endpoint: "http://127.0.0.1:4444",
  },
  startedAt: "2026-02-22T08:00:00.000Z",
  descriptor: OPENCODE_RUNTIME_DESCRIPTOR,
  ...overrides,
});

export const BUILD_SELECTION = {
  runtimeKind: "opencode" as const,
  providerId: "openai",
  modelId: "gpt-5",
  variant: "default",
  profileId: "build",
};
