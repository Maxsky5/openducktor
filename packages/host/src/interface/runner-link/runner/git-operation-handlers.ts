import type { GIT_OPERATIONS } from "@openducktor/contracts/runner-link";
import type { OperationHandlers } from "../runner-link-operations";
import type { TargetBranchUpdatePort } from "../../../ports/target-branch-update-port";
import type { RemoteFetchService } from "../../../application/git/remote-fetch-service";
import type { GitMergeBranchRequest, MachineGitPort } from "../../../ports/git-port";

/** Runs the `git.*` operations of the server with the Git port and the shared fetch of the runner. */
export const createGitOperationHandlers = (
  git: MachineGitPort,
  remoteFetch: RemoteFetchService,
  targetBranchUpdates: TargetBranchUpdatePort,
): OperationHandlers<typeof GIT_OPERATIONS> => ({
  "git.fetchRemoteShared": (input) => remoteFetch.fetch(input),
  "git.updateTargetBranch": (input) => targetBranchUpdates.update(input),
  "git.readPublicationTarget": (input) => git.readPublicationTarget(input),
  "git.isGitRepository": ({ path }) => git.isGitRepository(path),
  "git.readCheckout": ({ directory, readContext }) => git.readCheckout(directory, readContext),
  "git.isRegisteredWorktree": ({ repoPath, worktreePath, readContext }) =>
    git.isRegisteredWorktree(repoPath, worktreePath, readContext),
  "git.listWorktrees": ({ repoPath }) => git.listWorktrees(repoPath),
  "git.isBranchIncluded": ({ repoPath, branch, commitOid }) =>
    git.isBranchIncluded(repoPath, branch, commitOid),
  "git.referenceExists": ({ workingDir, reference }) => git.referenceExists(workingDir, reference),
  "git.listRemotes": ({ workingDir }) => git.listRemotes(workingDir),
  "git.listRemoteEndpoints": ({ workingDir }) => git.listRemoteEndpoints(workingDir),
  "git.listBranches": ({ workingDir, remote }) => git.listBranches(workingDir, remote),
  "git.readBranchRefs": ({ repoPath }) => git.readBranchRefs(repoPath),
  "git.getCurrentBranch": ({ workingDir, readContext }) =>
    git.getCurrentBranch(workingDir, readContext),
  "git.getStatus": ({ workingDir, readContext }) => git.getStatus(workingDir, readContext),
  "git.mergeBranch": ({ workingDir, request, reportWorkIssued, reportApplied }, _signal, emit) => {
    const merge: GitMergeBranchRequest = { ...request };
    if (emit && reportWorkIssued) merge.onWorkIssued = () => emit({ kind: "workIssued" });
    if (emit && reportApplied)
      merge.onApplied = (targetOid, previousOid) =>
        emit({ kind: "applied", targetOid, ...(previousOid && { previousOid }) });
    return git.mergeBranch(workingDir, merge);
  },
  "git.listRefTips": ({ repoPath, patterns }) => git.listRefTips(repoPath, patterns),
  "git.pushBranch": ({ workingDir, branch, options }) =>
    git.pushBranch(workingDir, branch, options),
});
