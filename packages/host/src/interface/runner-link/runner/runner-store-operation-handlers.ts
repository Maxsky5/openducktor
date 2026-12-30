import { Effect } from "effect";
import { verifyCheckoutGrant } from "../../../application/workspaces/checkout-review";
import type { RepositoryFilesPort } from "../../../ports/repository-files-port";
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
  transfers: import("../../../ports/transfer-cleanup").TransferCleanupStore;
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
  {
    checkouts,
    taskBranchClaims: branchClaims,
  }: Pick<NodeRunnerStorePorts, "checkouts" | "taskBranchClaims">,
  gitPort: Pick<MachineGitPort, "listBranches" | "clone">,
  files: RepositoryFilesPort,
  inspectPlacement: import("../../../application/runner-steps/git/worktree-start").MachineWorktreeStart["inspectPlacement"],
): OperationHandlers<typeof CHECKOUT_OPERATIONS & typeof BRANCH_CLAIM_OPERATIONS> => ({
  "placement.inspect": (input) => inspectPlacement(input),
  "checkouts.clone": ({ url, destination }) =>
    Effect.map(gitPort.clone(url, destination), (repoPath) => ({ repoPath })),
  "checkouts.read": ({ workspaceId }) => checkouts.read(workspaceId),
  "checkouts.findByRepoPath": ({ repoPath }) => checkouts.findByRepoPath(repoPath),
  "checkouts.create": ({ checkout }) => checkouts.create(checkout),
  "checkouts.forget": ({ workspaceId }) => checkouts.forget(workspaceId),
  "checkouts.readTrust": ({ workspaceId }) => checkouts.readTrust(workspaceId),
  "checkouts.updateTrust": ({ workspaceId, change, expectedRepoPath }) =>
    Effect.gen(function* () {
      if (change.kind === "trust") yield* verifyCheckoutGrant(files, expectedRepoPath, change);
      yield* checkouts.updateTrust(workspaceId, change, expectedRepoPath);
    }),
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
