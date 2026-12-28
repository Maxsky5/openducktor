import type { WorkspaceCatalog } from "@openducktor/contracts";
import { TEST_RUNNER_ID } from "../../../test-support/runner-id";
import { workspaceRecordFixture } from "../../../test-support/workspace-record-fixture";

/** A catalog with one open workspace whose checkout is `repoPath` on the test runner. */
export const workspaceCheckoutCatalog = (
  workspaceId: string,
  repoPath: string,
): WorkspaceCatalog => ({
  catalogRevision: 0,
  openWorkspaces: [
    workspaceRecordFixture({
      workspaceId,
      workspaceName: workspaceId,
      checkouts: [
        {
          runnerId: TEST_RUNNER_ID,
          checkout: {
            repoPath,
            hasConfig: true,
            configuredWorktreeBasePath: null,
            defaultWorktreeBasePath: null,
            effectiveWorktreeBasePath: null,
          },
        },
      ],
    }),
  ],
  closedWorkspaces: [],
  incompleteRemovals: [],
});
