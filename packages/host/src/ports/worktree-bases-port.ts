/** The values of a checkout that select the managed worktree base of its workspace. */
type WorktreeBaseCheckout = {
  readonly workspaceId: string;
  /** The worktree folder override of the checkout. Null or undefined selects the default folder. */
  readonly worktreeBasePath?: string | null | undefined;
};

/**
 * The worktree folders of the workspaces on the machine of a runner. Only the runner has this
 * port, and `application/runner-steps/worktrees/worktree-locations.ts` holds its rule.
 */
export type WorktreeBasesPort = {
  /** The managed worktree base of a workspace: the override of its checkout, or the default. */
  managedBase(checkout: WorktreeBaseCheckout): string;
  /**
   * The folders that can hold the worktrees of a workspace: its managed worktree base, then the
   * worktree base of its repository before each workspace had its own worktree base.
   */
  managedRoots(checkout: WorktreeBaseCheckout, canonicalRepoPath: string): readonly string[];
  /** The task worktree in a managed worktree base: the folder with the task ID. */
  taskWorktree(worktreeBase: string, taskId: string): string;
  /** The folder of the Workspace Session worktrees in a managed worktree base. */
  workspaceSessionFolder(worktreeBase: string): string;
};
