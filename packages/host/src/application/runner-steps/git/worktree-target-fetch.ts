import { Effect } from "effect";
import {
  extractRemoteTrackingBranchName,
  remoteFetchRefspecsCoverBranch,
} from "../../../domain/git/git-fetch-refspecs";
import { HostOperationError, HostValidationError } from "../../../effect/host-errors";
import type { MachineGitPort } from "../../../ports/git-port";
import { WORKTREE_TARGET_FETCH_OPERATION } from "../../../ports/worktree-start-port";
import type { RunnerRemoteFetchService } from "../../git/remote-fetch-service";

/**
 * Ensures `reference` is a tracking ref under `refs/remotes/<remote>/` and returns its branch name.
 */
export const verifyRemoteFetchCoverage = (
  repoPath: string,
  remote: string,
  reference: string,
): Effect.Effect<
  string,
  HostOperationError<{ repoPath: string; remote: string; reference: string }>
> => {
  const branch = extractRemoteTrackingBranchName(remote, reference);
  if (branch !== null) {
    return Effect.succeed(branch);
  }
  return Effect.fail(
    new HostOperationError({
      operation: WORKTREE_TARGET_FETCH_OPERATION,
      message: `Remote fetch for ${remote} updates refs/remotes/${remote}/* and does not cover target reference ${reference}.`,
      details: { repoPath, remote, reference },
    }),
  );
};

/**
 * Verifies that `trackingRef` is under `refs/remotes/<remote>/` and force-fetches the matching
 * remote branch `refs/heads/<branch>` into `trackingRef` through the shared runner fetch service.
 */
export const fetchTrackingTargetRef = (
  remoteFetch: Pick<RunnerRemoteFetchService, "fetchTargetRef">,
  repoPath: string,
  remote: string,
  trackingRef: string,
) =>
  Effect.gen(function* () {
    const branch = yield* verifyRemoteFetchCoverage(repoPath, remote, trackingRef);
    return yield* remoteFetch.fetchTargetRef({
      repoPath,
      remote,
      sourceRef: `refs/heads/${branch}`,
      trackingRef,
    });
  });

/**
 * Ensures `remote.<upstreamRemote>.fetch` maps `refs/heads/<branch>` to
 * `refs/remotes/<upstreamRemote>/<branch>` before creating a new branch whose upstream will point
 * at `upstreamRemote`. Preserves the user's existing fetch settings and stops before creation when
 * Git would refuse to resolve `@{upstream}` for the new branch.
 */
export const requireRemoteUpstreamFetchMapping = (
  git: Pick<MachineGitPort, "readRemoteFetchRefspecs">,
  repoPath: string,
  upstreamRemote: string,
  branch: string,
) =>
  Effect.gen(function* () {
    const refspecs = yield* git.readRemoteFetchRefspecs(repoPath, upstreamRemote);
    if (remoteFetchRefspecsCoverBranch(refspecs, upstreamRemote, branch)) {
      return;
    }
    return yield* new HostValidationError({
      field: "upstream",
      message: `Cannot configure upstream ${upstreamRemote}/${branch} in repository ${repoPath}: remote.${upstreamRemote}.fetch does not map refs/heads/${branch} to refs/remotes/${upstreamRemote}/${branch}. Add a matching fetch refspec (for example, git -C "${repoPath}" config --add remote.${upstreamRemote}.fetch "+refs/heads/*:refs/remotes/${upstreamRemote}/*") or select a local target branch.`,
      details: { repoPath, branch, upstreamRemote },
    });
  });
