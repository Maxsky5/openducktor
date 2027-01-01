import {
  RUNNER_BRANCH_INCLUDED_CAPABILITY,
  RUNNER_MERGE_TARGET_CAPABILITY,
} from "@openducktor/contracts/runner-link";
import { Effect } from "effect";
import { HOST_ERRORS, type HostOperationError } from "../../../effect/host-errors";
import type { RemoteFetchService } from "../../../application/git/remote-fetch-service";
import { GIT_PORT_ERRORS, type GitPort } from "../../../ports/git-port";
import type { RunnerPort } from "../../../ports/runner-port";
import type { TargetBranchUpdatePort } from "../../../ports/target-branch-update-port";
import { runnerCaller } from "../link-caller";

/** The shared fetch of the runner. Merge detection of the server fetches through it. */
export const createRemoteFetch = (runner: RunnerPort): RemoteFetchService => ({
  fetch: (input) => runnerCaller(runner, GIT_PORT_ERRORS)("git.fetchRemoteShared", input),
});

/** The branch updates of the runner. The caller checks that the runner has the capability. */
export const createRemoteTargetBranchUpdates = (runner: RunnerPort): TargetBranchUpdatePort => ({
  update: (input) => runnerCaller(runner, HOST_ERRORS)("git.updateTargetBranch", input),
});

/**
 * The Git port of the server. Each method calls the `git.*` operation of the runner, so Git runs
 * on the machine of the checkout. Callbacks become operation events.
 */
export const createRemoteGitPort = (
  runner: RunnerPort,
  capabilities: Effect.Effect<ReadonlySet<string>, HostOperationError>,
): GitPort => {
  const call = runnerCaller(runner, GIT_PORT_ERRORS);
  return {
    readPublicationTarget: (target) => call("git.readPublicationTarget", target),
    // The real path of a folder is a filesystem read, so it uses the filesystem operation.
    canonicalizePath: (path) => runnerCaller(runner, [])("filesystem.canonicalize", { path }),
    isGitRepository: (path) => call("git.isGitRepository", { path }),
    readCheckout: (directory, readContext) => call("git.readCheckout", { directory, readContext }),
    isRegisteredWorktree: (repoPath, worktreePath, readContext) =>
      call("git.isRegisteredWorktree", { repoPath, worktreePath, readContext }),
    listWorktrees: (repoPath) => call("git.listWorktrees", { repoPath }),
    referenceExists: (workingDir, reference) =>
      call("git.referenceExists", { workingDir, reference }),
    // Without the check, the caller keeps the branch.
    isBranchIncluded: (repoPath, branch, commitOid) =>
      Effect.flatMap(capabilities, (current) =>
        current.has(RUNNER_BRANCH_INCLUDED_CAPABILITY)
          ? call("git.isBranchIncluded", { repoPath, branch, commitOid })
          : Effect.succeed(false),
      ),
    listRemotes: (workingDir) => call("git.listRemotes", { workingDir }),
    listRemoteEndpoints: (workingDir) => call("git.listRemoteEndpoints", { workingDir }),
    listBranches: (workingDir, remote) =>
      call("git.listBranches", { workingDir, ...(remote && { remote }) }),
    readBranchRefs: (repoPath) => call("git.readBranchRefs", { repoPath }),
    getCurrentBranch: (workingDir, readContext) =>
      call("git.getCurrentBranch", { workingDir, readContext }),
    getStatus: (workingDir, readContext) => call("git.getStatus", { workingDir, readContext }),
    mergeBranch: (workingDir, { onWorkIssued, onApplied, localTargetBranch, ...request }) =>
      Effect.flatMap(capabilities, (current) =>
        call(
          "git.mergeBranch",
          {
            workingDir,
            // Without the field, the runner finds the local branch from `targetBranch`.
            request:
              localTargetBranch !== undefined && current.has(RUNNER_MERGE_TARGET_CAPABILITY)
                ? { ...request, localTargetBranch }
                : request,
            reportWorkIssued: onWorkIssued !== undefined,
            reportApplied: onApplied !== undefined,
          },
          onWorkIssued || onApplied
            ? (event) => {
                if (event.kind === "workIssued") onWorkIssued?.();
                else onApplied?.(event.targetOid, event.previousOid);
              }
            : undefined,
        ),
      ),
    listRefTips: (repoPath, patterns) => call("git.listRefTips", { repoPath, patterns }),
    pushBranch: (workingDir, branch, options) =>
      call("git.pushBranch", { workingDir, branch, options }),
  };
};
