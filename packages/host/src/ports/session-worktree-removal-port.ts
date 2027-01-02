import type {
  SessionWorktreeLeftover,
  SessionWorktreeLeftoverRequest,
  SessionWorktreeRemoval,
} from "@openducktor/contracts/runner-link";
import type { Effect } from "effect";
import type { HostError } from "../effect/host-errors";

/** Removes the worktree of a Workspace Session on the machine of the checkout. */
export type SessionWorktreeRemovalPort = {
  /**
   * Reads the folder that an incomplete removal left. Null when the folder is missing, a worktree,
   * or another repository.
   */
  readLeftover(
    request: SessionWorktreeLeftoverRequest,
  ): Effect.Effect<SessionWorktreeLeftover | null, HostError>;
  /** Tells if the runner checks `provedHeadOid`. An older runner removes without the check. */
  checksProvedHead(): Effect.Effect<boolean, HostError>;
  /**
   * Checks that the branch is not protected and is checked out in the worktree, removes the
   * registered worktree or the managed folder that an incomplete removal left, and a link to it,
   * then deletes the branch. It reports the `worktrees` and `branches` steps to the current
   * background operation.
   */
  removeSessionWorktree(removal: SessionWorktreeRemoval): Effect.Effect<void, HostError>;
};
