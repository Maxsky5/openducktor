import { Effect } from "effect";
import { resolveRemoteFetchSourceRef } from "../../../domain/git/git-fetch-refspecs";
import { branchRef, targetBranchRef } from "../../../domain/task";
import { HostOperationError, HostValidationError } from "../../../effect/host-errors";
import type { MachineGitPort } from "../../../ports/git-port";
import type { TaskGitPort } from "../../../ports/task-git-port";
import type { RunnerRemoteFetchService } from "../../git/remote-fetch-service";

type MergeTarget = Parameters<TaskGitPort["updateMergeTarget"]>[0];
type TargetFetch = Pick<RunnerRemoteFetchService, "fetchOnlyRef">;

const fetchTarget = (
  remoteFetch: TargetFetch,
  { repoPath, remote, branch }: MergeTarget,
  step: "merge" | "push",
) =>
  remoteFetch
    .fetchOnlyRef({
      repoPath,
      remote,
      // The publication pushes to the branch of the same name on the remote.
      sourceRef: branchRef(branch),
      trackingRef: targetBranchRef({ remote, branch }),
    })
    .pipe(
      Effect.mapError(
        (cause) =>
          new HostOperationError({
            operation: "task.fetch-merge-target",
            message: `The ${step} did not start because OpenDucktor could not fetch ${remote}/${branch}. Check the connection and your access to ${remote}, then ${step} again.\n${cause.message}`,
            cause,
            details: { repoPath, remote, branch },
          }),
      ),
    );

/** Runs `TaskGitPort.updateMergeTarget` on the machine of the checkout. */
export const updateMergeTarget = (
  git: Pick<
    MachineGitPort,
    | "fastForward"
    | "getStatus"
    | "isAncestor"
    | "readRemoteFetchRefspecs"
    | "referenceExists"
    | "switchBranch"
  >,
  remoteFetch: TargetFetch,
  target: MergeTarget,
) =>
  Effect.gen(function* () {
    const { repoPath, remote, branch } = target;
    const remoteBranch = `${remote}/${branch}`;
    const localRef = branchRef(branch);
    const trackingRef = targetBranchRef({ remote, branch });
    if ((yield* git.getStatus(repoPath)).length > 0)
      return yield* new HostValidationError({
        field: "repoPath",
        message: `The merge did not start because ${repoPath} has uncommitted changes. Commit or discard them, then merge again.`,
        details: { repoPath },
      });
    const mappedRef = resolveRemoteFetchSourceRef(
      yield* git.readRemoteFetchRefspecs(repoPath, remote),
      trackingRef,
    );
    if (mappedRef !== null && mappedRef !== branchRef(branch))
      return yield* new HostValidationError({
        field: "targetBranch",
        message: `The merge did not start because remote.${remote}.fetch maps ${mappedRef} to ${trackingRef}, but the merge is pushed to ${branchRef(branch)}. Map ${branchRef(branch)} to ${trackingRef} in the Git config of ${repoPath} or select another target branch, then merge again.`,
        details: { repoPath, remote, branch },
      });
    const fetched = yield* fetchTarget(remoteFetch, target, "merge");
    if (fetched.outcome === "missing")
      return yield* new HostValidationError({
        field: "targetBranch",
        message: `The merge did not start because ${remote} has no branch ${branch}. Push the branch or select another target branch, then merge again.`,
        details: { repoPath, remote, branch },
      });
    if (
      (yield* git.referenceExists(repoPath, localRef)) &&
      !(yield* git.isAncestor(repoPath, trackingRef, localRef)) &&
      !(yield* git.isAncestor(repoPath, localRef, trackingRef))
    )
      return yield* new HostValidationError({
        field: "targetBranch",
        message: `The merge did not start because the local branch ${branch} and ${remoteBranch} have diverged. Rebase ${branch} onto ${remoteBranch} or merge ${remoteBranch} into it in ${repoPath}, then merge again.`,
        details: { repoPath, remote, branch },
      });
    // The switch creates a missing local branch from the remote branch.
    return yield* git.switchBranch(repoPath, branch, false).pipe(
      Effect.andThen(git.fastForward(repoPath, trackingRef)),
      Effect.mapError(
        (cause) =>
          new HostOperationError({
            operation: "task.update-merge-target",
            message: `The merge did not start because OpenDucktor could not check out and update the local branch ${branch} in ${repoPath}. Fix this Git error, then merge again.\n${cause.message}`,
            cause,
            details: { repoPath, remote, branch },
          }),
      ),
    );
  });

/** Runs `TaskGitPort.undoOutdatedMerge` on the machine of the checkout. */
export const undoOutdatedMerge = (
  git: Pick<MachineGitPort, "getCurrentBranch" | "isAncestor" | "resetKeep">,
  remoteFetch: TargetFetch,
  input: Parameters<TaskGitPort["undoOutdatedMerge"]>[0],
) =>
  Effect.gen(function* () {
    const { repoPath, remote, branch, previousTargetOid, appliedTargetOid } = input;
    const current = yield* git.getCurrentBranch(repoPath);
    if (
      current.detached ||
      current.name !== branch ||
      (current.revision !== appliedTargetOid && current.revision !== previousTargetOid)
    )
      return false;
    const fetched = yield* fetchTarget(remoteFetch, { repoPath, remote, branch }, "push");
    // The push creates a branch that the remote does not have.
    if (fetched.outcome === "missing") return false;
    const trackingRef = targetBranchRef({ remote, branch });
    if (yield* git.isAncestor(repoPath, trackingRef, branchRef(branch))) return false;
    yield* git.resetKeep(repoPath, previousTargetOid).pipe(
      Effect.mapError(
        (cause) =>
          new HostOperationError({
            operation: "task.undo-outdated-merge",
            message: `Nothing was pushed because ${remote}/${branch} got new commits after the merge. OpenDucktor could not undo the local merge in ${repoPath}. Stash or discard the uncommitted changes there, then push again.\n${cause.message}`,
            cause,
            details: { repoPath, remote, branch },
          }),
      ),
    );
    return true;
  });
