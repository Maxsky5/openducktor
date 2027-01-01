import { Effect } from "effect";
import { HostValidationError } from "../../../effect/host-errors";
import type { MachineGitPort } from "../../../ports/git-port";
import type { TaskGitPort } from "../../../ports/task-git-port";
import type { RunnerRemoteFetchService } from "../../git/remote-fetch-service";
import { completeTaskPublication } from "./complete-task-publication";
import { updateMergeTarget } from "./update-merge-target";

/**
 * The task Git steps over the Git port of the machine. The runner runs them for the server, and
 * unit tests build them over their Git test doubles.
 */
export const createLocalTaskGit = (
  git: MachineGitPort,
  remoteFetch: Pick<RunnerRemoteFetchService, "fetchTargetRef">,
): TaskGitPort => ({
  readApprovalBranch: ({ workingDirectory, repoPath, targetRef }) =>
    Effect.gen(function* () {
      const currentBranch = yield* git.getCurrentBranch(workingDirectory);
      if (currentBranch.detached) {
        return yield* new HostValidationError({
          field: "workingDirectory",
          message: "Human approval requires a task branch, but the task worktree is detached.",
          details: { workingDirectory },
        });
      }
      const sourceBranch = currentBranch.name?.trim();
      if (!sourceBranch) {
        return yield* new HostValidationError({
          field: "workingDirectory",
          message: "Human approval requires a task branch name.",
          details: { workingDirectory },
        });
      }
      if (targetRef === null) return { sourceBranch, target: null };
      const fileStatuses = yield* git.getStatus(workingDirectory);
      const suggestedSquashCommitMessage = yield* git.suggestedSquashCommitMessage(
        repoPath,
        sourceBranch,
        targetRef,
      );
      return {
        sourceBranch,
        target: {
          uncommittedFileCount: fileStatuses.length,
          suggestedSquashCommitMessage,
        },
      };
    }),
  updateMergeTarget: (input) => updateMergeTarget(git, remoteFetch, input),
  completePublication: ({ repoPath, intent, merge, appliedTargetOid, state }) =>
    completeTaskPublication(git, repoPath, intent, merge, appliedTargetOid, state),
});
