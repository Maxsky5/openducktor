import { Effect } from "effect";
import type { GitPort, GitPortError } from "../../ports/git-port";

/**
 * True when a merged pull request has every commit of the local branch. Each automatic removal of a
 * branch after a merge needs this, because no user confirms the removal. An unknown last commit
 * proves nothing, so the branch stays.
 */
export const mergedPullRequestHasBranch = (
  git: Pick<GitPort, "isBranchIncluded">,
  repoPath: string,
  branch: string,
  /** The last commit of the merged pull request, or null when it is unknown. */
  mergedHeadOid: string | null,
): Effect.Effect<boolean, GitPortError> =>
  mergedHeadOid === null
    ? Effect.succeed(false)
    : git.isBranchIncluded(repoPath, branch, mergedHeadOid);
