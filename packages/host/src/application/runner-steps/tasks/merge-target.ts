import { Effect } from "effect";
import { branchRef } from "../../../domain/git/branch-refs";
import { targetBranchRef } from "../../../domain/task";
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
    "fastForward" | "getStatus" | "isAncestor" | "referenceExists" | "switchBranch"
  >,
  remoteFetch: TargetFetch,
  target: MergeTarget,
) =>
  Effect.gen(function* () {
    const { repoPath, remote, branch } = target;
    const remoteBranch = `${remote}/${branch}`;
    const localRef = branchRef(branch);
    const trackingRef = targetBranchRef({ remote, branch });
    const refuse = (reason: string) =>
      new HostValidationError({
        field: "targetBranch",
        message: `The merge did not start because ${reason}`,
        details: { repoPath, remote, branch },
      });
    if ((yield* git.getStatus(repoPath)).length > 0)
      return yield* new HostValidationError({
        field: "repoPath",
        message: `The merge did not start because ${repoPath} has uncommitted changes. Commit or discard them, then merge again.`,
        details: { repoPath },
      });
    const fetched = yield* fetchTarget(remoteFetch, target, "merge");
    if (fetched.outcome === "missing")
      return yield* refuse(
        `${remote} has no branch ${branch}. Push the branch or select another target branch, then merge again.`,
      );
    if (
      (yield* git.referenceExists(repoPath, localRef)) &&
      !(yield* git.isAncestor(repoPath, trackingRef, localRef)) &&
      !(yield* git.isAncestor(repoPath, localRef, trackingRef))
    )
      return yield* refuse(
        `the local branch ${branch} and ${remoteBranch} have diverged. If another task has a merge that waits for its push, approve that task first. Otherwise, rebase ${branch} onto ${remoteBranch} or merge ${remoteBranch} into it in ${repoPath}, then merge again.`,
      );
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
  git: Pick<
    MachineGitPort,
    | "getCurrentBranch"
    | "getStatus"
    | "inspectPublication"
    | "isAncestor"
    | "readPublicationTarget"
    | "referenceExists"
    | "resetKeep"
  >,
  remoteFetch: TargetFetch,
  input: Parameters<TaskGitPort["undoOutdatedMerge"]>[0],
) =>
  Effect.gen(function* () {
    const { repoPath, remote, branch, previousTargetOid, appliedTargetOid } = input;
    const fetched = yield* fetchTarget(remoteFetch, { repoPath, remote, branch }, "push");
    // The push creates a branch that the remote does not have.
    if (fetched.outcome === "missing") return "kept";
    if (yield* git.isAncestor(repoPath, targetBranchRef({ remote, branch }), appliedTargetOid))
      return "kept";
    // The remote can push to other destinations than the one that it fetches.
    const publication = yield* git.readPublicationTarget({
      repoPath,
      sourceRef: branchRef(branch),
      remote,
      targetRef: branchRef(branch),
    });
    const destinations = yield* git.inspectPublication(publication);
    let published = 0;
    for (const { oid } of destinations) {
      if (!oid) continue;
      // A commit that this clone never fetched can hold the merge, so the merge stays.
      if (!(yield* git.referenceExists(repoPath, `${oid}^{commit}`))) return "kept";
      if (yield* git.isAncestor(repoPath, appliedTargetOid, oid)) published += 1;
    }
    if (published > 0) return published === destinations.length ? "published" : "kept";
    // Read the checkout after the fetch, which can take seconds, so the reset moves what it checked.
    const current = yield* git.getCurrentBranch(repoPath);
    if (
      current.detached ||
      current.name !== branch ||
      (current.revision !== appliedTargetOid && current.revision !== previousTargetOid)
    )
      return "kept";
    if ((yield* git.getStatus(repoPath)).length > 0)
      return yield* new HostValidationError({
        field: "repoPath",
        message: `Nothing was pushed, because ${remote}/${branch} got new commits after the merge. OpenDucktor could not undo the local merge, because ${repoPath} has uncommitted changes. Stash or discard the uncommitted changes, then push again.`,
        details: { repoPath, remote, branch },
      });
    yield* git.resetKeep(repoPath, previousTargetOid);
    return "undone";
  });
