import { Effect } from "effect";
import { GIT_PORT_ERRORS } from "../../../ports/git-port";
import type { RunnerPort } from "../../../ports/runner-port";
import type { TaskGitPort } from "../../../ports/task-git-port";
import type { TaskMergeGitPort } from "../../../ports/task-merge-git-port";
import { TASK_STORE_ERRORS } from "../../../ports/task-repository-ports";
import { runnerCaller } from "../link-caller";

/**
 * The task Git steps of the server. Each method calls one `taskGit.*` operation, so the Git calls of
 * the step run on the machine of the checkout in one round trip.
 */
export const createRemoteTaskGit = (runner: RunnerPort): TaskGitPort => {
  const call = runnerCaller(runner, GIT_PORT_ERRORS);
  return {
    readApprovalBranch: (input) =>
      call("taskGit.readApprovalBranch", input).pipe(
        Effect.map(({ sourceBranch, target }) => ({
          sourceBranch,
          target: target && {
            uncommittedFileCount: target.uncommittedFileCount,
            suggestedSquashCommitMessage: target.suggestedSquashCommitMessage ?? undefined,
          },
        })),
      ),
    updateMergeTarget: (input) =>
      call("taskGit.updateMergeTarget", input).pipe(Effect.map(({ targetOid }) => targetOid)),
    undoOutdatedMerge: (input) =>
      call("taskGit.undoOutdatedMerge", input).pipe(Effect.map(({ undone }) => undone)),
    completePublication: ({ repoPath, intent, merge, appliedTargetOid, state }) =>
      call(
        "taskGit.completePublication",
        {
          repoPath,
          publicationConsent: intent.publicationConsent ?? null,
          merge,
          appliedTargetOid: appliedTargetOid ?? null,
          state: { publication: state.publication ?? null, progress: state.progress ?? null },
        },
        // The runner sends the last publication state, also before a failure.
        ({ publication, progress }) => {
          if (publication === null) delete state.publication;
          else state.publication = publication;
          if (progress === null) delete state.progress;
          else state.progress = progress;
        },
      ).pipe(Effect.asVoid),
  };
};

/** The merge detection steps of the server. Each method calls one `taskGit.*` operation. */
export const createRemoteTaskMergeGit = (runner: RunnerPort): TaskMergeGitPort => ({
  readWorkspace: (input) =>
    runnerCaller(runner, TASK_STORE_ERRORS)("taskGit.readMergeWorkspace", input),
  checkTasks: (input) => runnerCaller(runner, GIT_PORT_ERRORS)("taskGit.checkMergeTasks", input),
});
