import type {
  WorkspaceSessionExecutionTarget,
  WorkspaceSessionWorktreesListResult,
} from "@openducktor/contracts";
import { Effect } from "effect";
import { normalizePathForComparison } from "../../domain/path-comparison";
import { HostValidationError } from "../../effect/host-errors";
import type { GitPort } from "../../ports/git-port";
import type { FilesystemPort } from "../../ports/filesystem-port";
import type { SessionFoldersPort } from "../../ports/session-folders-port";
import {
  classifyWorkspaceCheckout,
  type WorkspaceCheckoutGitPort,
} from "../git/workspace-checkout";

/**
 * Lists the registered worktrees of the repository that a new chat can use, with one Git process.
 * Ownership, local changes, and detached HEAD do not exclude a worktree. A worktree in the session
 * folders is excluded, because OpenDucktor can delete it with a No project session.
 */
export const listWorkspaceSessionWorktrees = (
  dependencies: {
    git: Pick<GitPort, "canonicalizePath" | "listWorktrees">;
    filesystem: Pick<FilesystemPort, "exists">;
    sessionFolders: Pick<SessionFoldersPort, "findInside">;
  },
  canonicalRepoPath: string,
) =>
  Effect.gen(function* () {
    const { git, filesystem, sessionFolders } = dependencies;
    const repoKey = normalizePathForComparison(canonicalRepoPath);
    const listed = yield* Effect.forEach(
      yield* git.listWorktrees(canonicalRepoPath),
      (entry) =>
        Effect.gen(function* () {
          // Git keeps an entry for a deleted directory until it prunes the worktree.
          if (!(yield* filesystem.exists(entry.worktreePath))) return [];
          const workingDirectory = yield* git.canonicalizePath(entry.worktreePath);
          if (normalizePathForComparison(workingDirectory) === repoKey) return [];
          return [{ workingDirectory, branchName: entry.branch }];
        }),
      { concurrency: 8 },
    );
    const found = listed.flat();
    const inside = new Set(
      yield* sessionFolders.findInside({
        directories: found.map(({ workingDirectory }) => workingDirectory),
      }),
    );
    const worktrees = found
      .filter(({ workingDirectory }) => !inside.has(workingDirectory))
      .sort((left, right) => left.workingDirectory.localeCompare(right.workingDirectory));
    return { worktrees } satisfies WorkspaceSessionWorktreesListResult;
  });

export type ExistingWorktreeDependencies = {
  git: Pick<GitPort, "canonicalizePath" | "getCurrentBranch"> & WorkspaceCheckoutGitPort;
  filesystem: Pick<FilesystemPort, "exists">;
};

/**
 * Reads the selected worktree as the target of a new chat. Its current branch can differ from
 * the branch shown at selection. The caller holds the directory read guard.
 */
export const readExistingWorktreeTarget = (
  dependencies: ExistingWorktreeDependencies,
  canonicalRepoPath: string,
  workingDirectory: string,
) =>
  Effect.gen(function* () {
    const { git, filesystem } = dependencies;
    if (!(yield* filesystem.exists(workingDirectory))) {
      return yield* unavailableWorktree(
        `Worktree directory is missing: ${workingDirectory}. Select another worktree.`,
      );
    }
    const canonicalDirectory = yield* git.canonicalizePath(workingDirectory);
    const checkout = yield* classifyWorkspaceCheckout(git, {
      canonicalRepoPath,
      canonicalDirectory,
    });
    if (checkout === "local_repo_root") {
      return yield* unavailableWorktree(
        `${canonicalDirectory} is the current checkout. Choose Current checkout to work there.`,
      );
    }
    if (checkout !== "local_worktree") {
      return yield* unavailableWorktree(
        `${canonicalDirectory} is not a registered worktree of this repository. Select another worktree.`,
      );
    }
    return {
      kind: "local_worktree",
      workingDirectory: canonicalDirectory,
      branchName: yield* currentBranchName(git, canonicalDirectory),
      worktreeState: "present",
    } satisfies WorkspaceSessionExecutionTarget;
  });

const currentBranchName = (git: Pick<GitPort, "getCurrentBranch">, directory: string) =>
  git
    .getCurrentBranch(directory)
    .pipe(Effect.map((branch) => (branch.detached ? null : (branch.name ?? null))));

const unavailableWorktree = (message: string) =>
  new HostValidationError({ field: "existingWorktree.workingDirectory", message });
