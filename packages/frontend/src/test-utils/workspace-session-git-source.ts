import type { GitCurrentBranch, GitTargetBranch } from "@openducktor/contracts";
import type { SessionWorkFolder } from "@openducktor/frontend-core/workspace-sessions/session-work-folder";
import type { WorkspaceSessionGitSource } from "@openducktor/frontend-core/git/workspace-session/use-workspace-session-git-panel";

/** The session Git fields of a test, as flat values. */
export type FlatWorkspaceSessionGit = {
  workingDirectory: string | null;
  branchKey: string;
  currentBranch: GitCurrentBranch | null;
  branchReady: boolean;
  branchError?: string | null;
  target: GitTargetBranch | null;
  savedTarget: GitTargetBranch | null;
  targetError: string | null;
  retryTarget: () => Promise<void>;
  readBranch: () => Promise<string>;
};

export const workFolderFixture = (
  directory: string,
  checkout: "repository" | "worktree",
): SessionWorkFolder => ({
  kind: "available",
  directory,
  checkout,
});

/** Builds the `useWorkspaceSessionGit` result that the session tools read. */
export const workspaceSessionGitSource = ({
  branchKey,
  currentBranch,
  branchReady,
  readBranch,
  branchError = null,
  ...rest
}: FlatWorkspaceSessionGit): WorkspaceSessionGitSource => ({
  ...rest,
  branch: { branchKey, currentBranch, branchReady, readBranch },
  branchError,
});
