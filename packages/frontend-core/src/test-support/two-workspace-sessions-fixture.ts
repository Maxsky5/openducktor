import type { AgentSessionLiveSnapshot, WorkspaceSession } from "@openducktor/contracts";
import { TEST_RUNNER_ID, testWorkspaceRecordCheckouts } from "./runner-fixture";
import { createWorkspaceRecordFixture } from "./shared-test-fixtures";
import { workspaceSessionRecord } from "./workspace-session-fixtures";

// Two workspaces whose chats share one native session ID. The repository folder `/a` belongs to
// workspace `a`.
export const workspaceA = createWorkspaceRecordFixture({
  workspaceId: "a",
  checkouts: testWorkspaceRecordCheckouts("/a"),
});
export const workspaceB = createWorkspaceRecordFixture({
  workspaceId: "b",
  checkouts: testWorkspaceRecordCheckouts("/b"),
});

export const record = (repoPath: string): WorkspaceSession =>
  workspaceSessionRecord(`chat-${repoPath}`, {
    externalSessionId: "same-native-id",
    runtimeKind: "opencode",
    executionTarget: { kind: "local_repo_root", workingDirectory: repoPath },
    selectedModel: { runtimeKind: "opencode", providerId: "test", modelId: "turn-model" },
    generatedTitle: null,
    manualTitle: repoPath,
  });

export const live = (repoPath: string): AgentSessionLiveSnapshot => ({
  ref: {
    runnerId: TEST_RUNNER_ID,
    workspaceId: repoPath.slice(1),
    externalSessionId: "same-native-id",
    runtimeKind: "opencode",
    workingDirectory: repoPath,
  },
  title: repoPath,
  activity: "idle",
  startedAt: new Date(1000).toISOString(),
  pendingApprovals: [],
  pendingQuestions: [],
  contextUsage: null,
});
