import type { WorkspaceRecord } from "@openducktor/contracts";

/** An active, configured workspace record. A test passes only the fields that it checks. */
export const workspaceRecordFixture = (
  overrides: Partial<WorkspaceRecord> = {},
): WorkspaceRecord => ({
  workspaceId: "repo",
  workspaceName: "Repo",
  abbreviation: null,
  tileColor: null,
  repoPath: "/repo",
  isActive: true,
  hasConfig: true,
  configuredWorktreeBasePath: null,
  defaultWorktreeBasePath: null,
  effectiveWorktreeBasePath: null,
  ...overrides,
});
