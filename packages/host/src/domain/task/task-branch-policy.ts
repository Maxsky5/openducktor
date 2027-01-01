import { DEFAULT_BRANCH_PREFIX, type GitTargetBranch } from "@openducktor/contracts";
import { TaskPolicyError } from "./task-policy-error";

export const normalizeApprovalTargetBranch = (targetBranch: GitTargetBranch): GitTargetBranch => {
  const remote = targetBranch.remote?.trim();
  const branch = targetBranch.branch.trim();
  if (!branch) {
    throw TaskPolicyError.policy("Human approval requires a target branch.");
  }
  if (branch === "@{upstream}") {
    throw TaskPolicyError.policy(
      "Human approval requires an explicit target branch. '@{upstream}' is not supported for direct merge or pull requests.",
    );
  }

  return remote ? { remote, branch } : { branch };
};

const slugifyTitle = (value: string): string => {
  let slug = "";
  for (const character of value) {
    if (/^[a-zA-Z0-9]$/.test(character)) {
      slug += character.toLowerCase();
      continue;
    }
    if ((/\s/.test(character) || character === "-" || character === "_") && !slug.endsWith("-")) {
      slug += "-";
    }
  }

  return slug.replace(/^-+|-+$/g, "").slice(0, 40);
};

/** The configured branch prefix without trailing slashes. */
export const cleanTaskBranchPrefix = (branchPrefix: string): string =>
  branchPrefix.trim().replace(/\/+$/g, "") || DEFAULT_BRANCH_PREFIX;

export const buildBranchName = (prefix: string, taskId: string, title: string): string => {
  const cleanPrefix = cleanTaskBranchPrefix(prefix);
  const slug = slugifyTitle(title);
  return slug ? `${cleanPrefix}/${taskId}-${slug}` : `${cleanPrefix}/${taskId}`;
};

export const checkoutBranch = (targetBranch: GitTargetBranch): string => targetBranch.branch.trim();

/** The name of the branch that a task or a chat merges into. */
export const targetBranchName = (
  owner: { targetBranch?: GitTargetBranch | null | undefined },
  defaultTargetBranch: GitTargetBranch,
): string => checkoutBranch(owner.targetBranch ?? defaultTargetBranch);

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

/**
 * The full ref of a target branch. A short name such as `main` can also match a tag or a local
 * branch named `origin/main`, so Git operations that must use the selected branch use this ref.
 */
export const targetBranchRef = (targetBranch: GitTargetBranch): string => {
  const branch = checkoutBranch(targetBranch);
  const remote = targetBranch.remote?.trim();
  return remote ? `${TRACKING_REF_PREFIX}${remote}/${branch}` : branchRef(branch);
};

export const canonicalTargetBranch = (targetBranch: GitTargetBranch): string => {
  const branch = checkoutBranch(targetBranch);
  const remote = targetBranch.remote?.trim();
  return remote ? `${remote}/${branch}` : branch;
};
