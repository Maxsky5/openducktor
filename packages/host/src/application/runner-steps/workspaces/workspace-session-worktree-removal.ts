import { Effect } from "effect";
import { HostValidationError } from "../../../effect/host-errors";
import type { MachineGitPort } from "../../../ports/git-port";
import type { SessionWorktreeRemovalPort } from "../../../ports/session-worktree-removal-port";
import type { MachineWorktreeFilePort } from "../../../ports/worktree-file-port";
import { validateRemovableBranch } from "../../workspaces/workspace-session-branch-protection";
import {
  backgroundStep,
  updateBackgroundOperation,
} from "../../operation-progress/background-operation-progress";

/**
 * The check and the removal of a Workspace Session worktree over the machine ports of the checkout.
 * The runner answers the `sessionWorktree.*` operations with it.
 */
export const createLocalSessionWorktreeRemoval = ({
  git,
  worktreeFiles,
}: {
  git: Pick<
    MachineGitPort,
    | "deleteLocalBranch"
    | "getCurrentBranch"
    | "isAncestor"
    | "isRegisteredWorktree"
    | "referenceExists"
    | "removeWorktree"
  >;
  worktreeFiles: Pick<MachineWorktreeFilePort, "prepareWorktreeAliasRemoval">;
}): SessionWorktreeRemovalPort => ({
  isBranchIncluded: ({ repoPath, branchName, commitOid }) =>
    Effect.gen(function* () {
      // The provider can name a commit that this clone never fetched.
      if (!(yield* git.referenceExists(repoPath, `${commitOid}^{commit}`))) return false;
      return yield* git.isAncestor(repoPath, `refs/heads/${branchName}`, commitOid);
    }),
  removeSessionWorktree: (removal) =>
    Effect.gen(function* () {
      const { repoPath, workingDirectory, worktreePath, branchName } = removal;
      yield* validateRemovableBranch(git, removal, branchName);
      const aliasRemoval =
        workingDirectory === worktreePath
          ? null
          : yield* worktreeFiles.prepareWorktreeAliasRemoval(workingDirectory, worktreePath);
      // An explicit archive retry can finish a previous partial cleanup.
      const registered = yield* git.isRegisteredWorktree(repoPath, worktreePath);
      if (registered || aliasRemoval) {
        yield* backgroundStep(
          { id: "worktrees", label: "Remove worktree" },
          Effect.gen(function* () {
            if (registered) {
              const current = yield* git.getCurrentBranch(worktreePath);
              if (current.detached || current.name !== branchName)
                return yield* new HostValidationError({
                  field: "branchName",
                  message:
                    "The worktree branch changed. Archive the session again to confirm the new branch.",
                });
              yield* git.removeWorktree(repoPath, worktreePath, true);
              yield* updateBackgroundOperation((progress) =>
                progress.addResource("worktrees", {
                  kind: "worktree",
                  value: worktreePath,
                  state: "removed",
                }),
              );
            }
            if (aliasRemoval) yield* aliasRemoval.remove;
          }),
        );
      }
      if (yield* git.referenceExists(repoPath, `refs/heads/${branchName}`)) {
        yield* backgroundStep(
          { id: "branches", label: "Delete local branch" },
          git.deleteLocalBranch(repoPath, branchName, true),
        );
      }
    }),
});
