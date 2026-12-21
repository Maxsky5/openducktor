import type {
  SessionBranchInclusion,
  SessionWorktreeRemoval,
} from "@openducktor/contracts/runner-link";
import type { Effect } from "effect";
import type { HostError } from "../effect/host-errors";

/** Checks and removes the worktree of a Workspace Session on the machine of the checkout. */
export type SessionWorktreeRemovalPort = {
  /**
   * Checks that the branch is not protected and is checked out in the worktree, removes the
   * registered worktree and a link to it, then deletes the branch. It reports the `worktrees` and
   * `branches` steps to the current background operation.
   */
  removeSessionWorktree(removal: SessionWorktreeRemoval): Effect.Effect<void, HostError>;
  /**
   * True when the commit has every commit of the local branch, so a delete of the branch loses
   * nothing. False when Git does not know the commit, or the runner cannot check it.
   */
  isBranchIncluded(input: SessionBranchInclusion): Effect.Effect<boolean, HostError>;
};
