/**
 * The paths of the machine of a runner: the default worktree folders below its config root, the
 * folders that a user writes in the settings, and the path text of its operating system. Only the
 * runner has this port. The server gets each machine path in the result of a runner operation.
 */
export type MachinePathsPort = {
  /** The data folder of the runner, which holds its database and its managed folders. */
  dataFolder(): string;
  /** The parent of the folders of the No project sessions: `<config-root>/session-folders`. */
  sessionFoldersRoot(): string;
  /** The default worktree base of a workspace: `<config-root>/worktrees/<workspaceId>`. */
  defaultWorktreeBasePath(workspaceId: string): string;
  /** The worktree base of a repository before each workspace had its own worktree base. */
  defaultRepoWorktreeBasePath(repoPath: string): string;
  /** Expands a folder that the user wrote in the settings, such as `~/worktrees`. */
  resolveConfiguredPath(rawPath: string): string;
  join(...paths: string[]): string;
};
