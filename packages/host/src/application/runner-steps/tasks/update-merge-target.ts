import { Effect } from "effect";
import { targetBranchRef } from "../../../domain/task";
import { HostOperationError, HostValidationError } from "../../../effect/host-errors";
import type { MachineGitPort } from "../../../ports/git-port";
import type { TaskGitPort } from "../../../ports/task-git-port";
import type { RunnerRemoteFetchService } from "../../git/remote-fetch-service";

/** Runs `TaskGitPort.updateMergeTarget` on the machine of the checkout. */
export const updateMergeTarget = (
  git: Pick<
    MachineGitPort,
    "fastForward" | "getStatus" | "isAncestor" | "referenceExists" | "switchBranch"
  >,
  remoteFetch: Pick<RunnerRemoteFetchService, "fetchTargetRef">,
  { repoPath, remote, branch }: Parameters<TaskGitPort["updateMergeTarget"]>[0],
) =>
  Effect.gen(function* () {
    const remoteBranch = `${remote}/${branch}`;
    const localRef = targetBranchRef({ branch });
    const trackingRef = targetBranchRef({ remote, branch });
    if ((yield* git.getStatus(repoPath)).length > 0)
      return yield* new HostValidationError({
        field: "repoPath",
        message: `The merge did not start because ${repoPath} has uncommitted changes. Commit or discard them, then merge again.`,
        details: { repoPath },
      });
    const fetched = yield* remoteFetch.fetchTargetRef({ repoPath, remote, trackingRef }).pipe(
      Effect.mapError(
        (cause) =>
          new HostOperationError({
            operation: "task.update-merge-target",
            message: `The merge did not start because OpenDucktor could not fetch ${remoteBranch}. Check the connection and your access to ${remote}, then merge again.\n${cause.message}`,
            cause,
            details: { repoPath, remote, branch },
          }),
      ),
    );
    // The fetch prunes the tracking ref of a branch that the remote deleted.
    if (fetched.outcome === "missing" || !(yield* git.referenceExists(repoPath, trackingRef)))
      return yield* new HostValidationError({
        field: "targetBranch",
        message: `The merge did not start because ${remote} has no branch ${branch}. Push the branch or select another target branch, then merge again.`,
        details: { repoPath, remote, branch },
      });
    // The merge creates a missing local branch from the remote branch.
    if (!(yield* git.referenceExists(repoPath, localRef))) return;
    if (yield* git.isAncestor(repoPath, trackingRef, localRef)) return;
    if (!(yield* git.isAncestor(repoPath, localRef, trackingRef)))
      return yield* new HostValidationError({
        field: "targetBranch",
        message: `The merge did not start because the local branch ${branch} and ${remoteBranch} have diverged. Rebase ${branch} onto ${remoteBranch} or merge ${remoteBranch} into it in ${repoPath}, then merge again.`,
        details: { repoPath, remote, branch },
      });
    yield* git.switchBranch(repoPath, branch, false);
    yield* git.fastForward(repoPath, trackingRef);
  });
