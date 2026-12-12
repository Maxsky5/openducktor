import type { TaskWorktreeOwnerReader } from "../../ports/task-worktree-owner-port";
import {
  readWorktreePathOwners,
  type WorktreeOwnerDependencies,
} from "./workspace-session-worktree-owners";

/**
 * Reads the owners of task worktrees with the same rules as chat archive. A worktree that no
 * longer exists has nothing to remove, so its owners do not count.
 */
export const createTaskWorktreeOwnerReader = (
  dependencies: WorktreeOwnerDependencies,
): TaskWorktreeOwnerReader => ({
  readOwners: ({ workspaceId, taskIds, worktreePaths, history }) =>
    readWorktreePathOwners(dependencies, { workspaceId }, worktreePaths, {
      source: { kind: "tasks", taskIds },
      history,
      missingSources: "drop",
    }),
});
