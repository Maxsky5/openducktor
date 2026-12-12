import type { WorkspaceRecord } from "@openducktor/contracts";
import { TEST_RUNNER_ID } from "./runner-id";

/** An active, configured workspace record. A test passes only the fields that it checks. */
export const workspaceRecordFixture = (
  overrides: Partial<WorkspaceRecord> = {},
): WorkspaceRecord => ({
  workspaceId: "repo",
  workspaceName: "Repo",
  abbreviation: null,
  tileColor: null,
  isActive: true,
  checkout: {
    runnerId: TEST_RUNNER_ID,
    repoPath: "/repo",
    hasConfig: true,
    configuredWorktreeBasePath: null,
    defaultWorktreeBasePath: null,
    effectiveWorktreeBasePath: null,
  },
  ...overrides,
});
