/** The ref prefix of local branches. */
export const LOCAL_BRANCH_REF_PREFIX = "refs/heads/";

/** The ref prefix of remote-tracking branches. */
export const TRACKING_REF_PREFIX = "refs/remotes/";

/**
 * The full ref of a local branch, or of a branch on its own remote. As a revision, a short name
 * selects a tag of the same name.
 */
export const branchRef = (branch: string): string => `${LOCAL_BRANCH_REF_PREFIX}${branch}`;

/** The branch name of a local branch ref. */
export const localBranchName = (ref: string): string => ref.slice(LOCAL_BRANCH_REF_PREFIX.length);
