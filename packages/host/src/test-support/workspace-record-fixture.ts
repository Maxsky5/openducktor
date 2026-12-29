import type { WorkspaceRecord } from "@openducktor/contracts";
import { TEST_RUNNER_ID } from "./runner-id";

/** The report of a runner for a configured checkout with the default worktree folder. */
export const workspaceCheckoutFixture = (
  repoPath = "/repo",
): NonNullable<WorkspaceRecord["checkouts"][number]["checkout"]> => ({
  repoPath,
  hasConfig: true,
  configuredWorktreeBasePath: null,
  defaultWorktreeBasePath: null,
  effectiveWorktreeBasePath: null,
});

/** An active, configured workspace record. A test passes only the fields that it checks. */
export const workspaceRecordFixture = (
  overrides: Partial<WorkspaceRecord> = {},
): WorkspaceRecord => ({
  workspaceId: "repo",
  workspaceName: "Repo",
  abbreviation: null,
  tileColor: null,
  isActive: true,
  checkouts: [{ runnerId: TEST_RUNNER_ID, checkout: workspaceCheckoutFixture() }],
  ...overrides,
});
