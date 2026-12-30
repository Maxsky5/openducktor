import { UPSTREAM_TARGET_BRANCH } from "@openducktor/contracts";
import { Effect } from "effect";
import {
  extractRemoteTrackingBranchName,
  remoteFetchRefspecsCoverBranch,
} from "../../../domain/git/git-fetch-refspecs";
import { HostOperationError, HostValidationError } from "../../../effect/host-errors";
import type { GitPortError, MachineGitPort } from "../../../ports/git-port";
import { WORKTREE_TARGET_FETCH_OPERATION } from "../../../ports/worktree-start-port";
import type { RunnerRemoteFetchService } from "../../git/remote-fetch-service";

/**
 * Ensures `reference` is a tracking ref under `refs/remotes/<remote>/` and returns its branch name.
 */
const verifyRemoteFetchCoverage = (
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
 * Resolves the remote, remote source ref, and local tracking ref to force-fetch before reading
 * `references` for a new task worktree. Local targets and local `@{upstream}` branches return null
 * without touching the network.
 */
const resolveTaskFetchTarget = (
  git: Pick<MachineGitPort, "getTrackedUpstreamTarget">,
  repoPath: string,
  explicitRemote: string | null,
  references: readonly string[],
): Effect.Effect<{ remote: string; sourceRef: string; trackingRef: string } | null, GitPortError> =>
  Effect.gen(function* () {
    if (explicitRemote) {
      const [reference] = references;
      if (references.length !== 1 || reference === undefined) {
        return yield* new HostOperationError({
          operation: WORKTREE_TARGET_FETCH_OPERATION,
          message:
            references.length === 0
              ? `No target reference was supplied for remote ${explicitRemote}.`
              : `Expected a single target reference for remote ${explicitRemote}, received ${references.length}.`,
          details: { repoPath, remote: explicitRemote, references: [...references] },
        });
      }
      const branch = yield* verifyRemoteFetchCoverage(repoPath, explicitRemote, reference);
      return { remote: explicitRemote, sourceRef: `refs/heads/${branch}`, trackingRef: reference };
    }
    if (!references.includes(UPSTREAM_TARGET_BRANCH)) {
      return null;
    }
    const upstream = yield* git.getTrackedUpstreamTarget(repoPath);
    if (!upstream.remote || upstream.remote === ".") {
      return null;
    }
    if (!upstream.reference || !upstream.mergeRef) {
      return yield* new HostOperationError({
        operation: WORKTREE_TARGET_FETCH_OPERATION,
        message: `Tracked upstream on remote ${upstream.remote} is not mapped to a remote-tracking ref.`,
        details: { repoPath, remote: upstream.remote },
      });
    }
    return {
      remote: upstream.remote,
      sourceRef: upstream.mergeRef,
      trackingRef: upstream.reference,
    };
  });

/**
 * Resolves and force-fetches the remote target ref (explicit remote or tracked `@{upstream}`)
 * before reading start-point refs for a new task worktree. Returns null when no remote fetch applies.
 */
export const fetchTaskTargetRef = (
  git: Pick<MachineGitPort, "getTrackedUpstreamTarget">,
  remoteFetch: Pick<RunnerRemoteFetchService, "fetchTargetRef">,
  repoPath: string,
  fetchRemote: string | null | undefined,
  references: readonly string[],
) =>
  Effect.gen(function* () {
    const fetchTarget = yield* resolveTaskFetchTarget(
      git,
      repoPath,
      fetchRemote?.trim() || null,
      references,
    );
    if (!fetchTarget) {
      return null;
    }
    return yield* remoteFetch.fetchTargetRef({ repoPath, ...fetchTarget });
  });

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
