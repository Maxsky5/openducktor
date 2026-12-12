import type { RunnerWorkspaceRef } from "@openducktor/contracts";
import type { WorkspaceCheckoutRef } from "../workspaces/workspace-runner";

/** The runner of every test fixture. It is a valid runner ID. */
export const TEST_RUNNER_ID = "00000000-0000-4000-8000-000000000001";

/** The checkout of a workspace on the test runner. */
export const testRunnerWorkspace = (workspaceId = "workspace-1"): RunnerWorkspaceRef => ({
  runnerId: TEST_RUNNER_ID,
  workspaceId,
});

/** The checkout of a workspace on the test runner, with its repository folder. */
export const testWorkspaceCheckout = (
  repoPath = "/repo",
  workspaceId = "workspace-1",
): WorkspaceCheckoutRef => ({ runnerId: TEST_RUNNER_ID, workspaceId, repoPath });

/** The `checkout` field of a workspace record on the test runner. */
export const testWorkspaceRecordCheckout = (repoPath = "/repo") => ({
  runnerId: TEST_RUNNER_ID,
  repoPath,
  hasConfig: true,
  configuredWorktreeBasePath: null,
  defaultWorktreeBasePath: null,
  effectiveWorktreeBasePath: null,
});
