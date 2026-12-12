import { Effect } from "effect";
import { HostValidationError } from "../../effect/host-errors";
import type { MachineGitPort } from "../../ports/git-port";

// The server checks the branch before it removes the worktree of a Workspace Session, and the
// runner checks it again in the removal.

/**
 * Fails when the removal would delete a protected branch: the default target branch, or the branch
 * of the repository checkout.
 */
export const validateRemovableBranch = (
  git: Pick<MachineGitPort, "getCurrentBranch">,
  { repoPath, protectedBranch }: { repoPath: string; protectedBranch: string },
  branchName: string | null,
) =>
  Effect.gen(function* () {
    const checkout = yield* git.getCurrentBranch(repoPath);
    if (branchName !== null && (branchName === protectedBranch || branchName === checkout.name)) {
      return yield* new HostValidationError({
        field: "removeWorktree",
        message: `Cannot delete protected branch ${branchName}. Turn off worktree removal to archive this session.`,
      });
    }
  });
