import type { WorkspaceSession } from "@openducktor/contracts";
import { TEST_RUNNER_ID } from "./runner-id";

/** A saved chat in the root of `/repo` with no native session, title, or role. */
export const workspaceSessionRecord = (
  id: string,
  overrides: Partial<WorkspaceSession> = {},
): WorkspaceSession => ({
  id,
  runnerId: TEST_RUNNER_ID,
  runtimeKind: "opencode",
  externalSessionId: null,
  executionTarget: { kind: "local_repo_root", workingDirectory: "/repo" },
  roleSnapshot: null,
  selectedModel: null,
  generatedTitle: null,
  manualTitle: null,
  targetBranch: null,
  createdAt: 1,
  updatedAt: 1,
  archivedAt: null,
  ...overrides,
});
