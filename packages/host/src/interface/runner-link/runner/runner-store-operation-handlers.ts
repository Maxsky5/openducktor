import type {
  BRANCH_CLAIM_OPERATIONS,
  CHECKOUT_OPERATIONS,
} from "@openducktor/contracts/runner-link";
import type { OperationHandlers } from "../runner-link-operations";
import { claimBranchesUnderPrefix } from "../../../application/runner-steps/tasks/task-branch-claims";
import type { MachineGitPort } from "../../../ports/git-port";
import type { RunnerSettingsPort } from "../../../ports/runner-settings-port";
import type { RunnerTaskBranchClaimsPort } from "../../../ports/task-branch-claims-port";
import type { RunnerWorkspaceCheckoutsPort } from "../../../ports/workspace-checkouts-port";

/** The runner store adapters of the runner. The server reaches them only through these operations. */
export type NodeRunnerStorePorts = {
  checkouts: RunnerWorkspaceCheckoutsPort;
  runnerSettings: Pick<RunnerSettingsPort, "readValues">;
  taskBranchClaims: RunnerTaskBranchClaimsPort;
};

// These handlers only call the runner store and Git, so a handler here never waits on a server
// request while it holds the runner store.

/**
 * Runs the checkout and branch claim operations with the runner store. A claim under the branch
 * prefix also lists the branches in Git.
 */
export const createRunnerStoreOperationHandlers = (
  { checkouts, taskBranchClaims: branchClaims }: Omit<NodeRunnerStorePorts, "runnerSettings">,
  gitPort: Pick<MachineGitPort, "listBranches">,
): OperationHandlers<typeof CHECKOUT_OPERATIONS & typeof BRANCH_CLAIM_OPERATIONS> => ({
  "checkouts.read": ({ workspaceId }) => checkouts.read(workspaceId),
  "checkouts.findByRepoPath": ({ repoPath }) => checkouts.findByRepoPath(repoPath),
  "checkouts.create": ({ checkout }) => checkouts.create(checkout),
  "checkouts.forget": ({ workspaceId }) => checkouts.forget(workspaceId),
  "checkouts.readTrust": ({ workspaceId }) => checkouts.readTrust(workspaceId),
  "checkouts.updateTrust": ({ workspaceId, change }) => checkouts.updateTrust(workspaceId, change),
  "checkouts.readPendingRemovalWorktree": ({ workspaceId }) =>
    checkouts.readPendingRemovalWorktree(workspaceId),
  "checkouts.setPendingRemovalWorktree": ({ workspaceId, worktreePath }) =>
    checkouts.setPendingRemovalWorktree(workspaceId, worktreePath),
  "branchClaims.claimUnderPrefix": (input) =>
    claimBranchesUnderPrefix({ gitPort, branchClaims }, input),
  "branchClaims.forgetTasks": ({ workspaceId, taskIds }) =>
    branchClaims.forgetTasks({ workspaceId, taskIds }),
  "branchClaims.list": ({ workspaceId }) => branchClaims.list({ workspaceId }),
});
