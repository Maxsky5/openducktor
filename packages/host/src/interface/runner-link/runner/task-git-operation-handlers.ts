import type { TASK_GIT_OPERATIONS } from "@openducktor/contracts/runner-link";
import { Effect } from "effect";
import type { OperationHandlers } from "../runner-link-operations";
import type { TaskGitPort, TaskPublicationState } from "../../../ports/task-git-port";
import type { TaskMergeGitPort } from "../../../ports/task-merge-git-port";

/** The JSON form of a publication state: an absent value becomes null. */
const publicationStateWire = (state: TaskPublicationState) => ({
  publication: state.publication ?? null,
  progress: state.progress ?? null,
});

/** Runs the `taskGit.*` operations of the server with the task Git steps of the runner. */
export const createTaskGitOperationHandlers = (
  taskGit: TaskGitPort,
  mergeGit: TaskMergeGitPort,
): OperationHandlers<typeof TASK_GIT_OPERATIONS> => ({
  "taskGit.readApprovalBranch": (input) =>
    taskGit.readApprovalBranch(input).pipe(
      Effect.map(({ sourceBranch, target }) => ({
        sourceBranch,
        target: target && {
          uncommittedFileCount: target.uncommittedFileCount,
          suggestedSquashCommitMessage: target.suggestedSquashCommitMessage ?? null,
        },
      })),
    ),
  "taskGit.updateMergeTarget": (input) =>
    taskGit.updateMergeTarget(input).pipe(Effect.map((targetOid) => ({ targetOid }))),
  "taskGit.undoOutdatedMerge": (input) =>
    taskGit.undoOutdatedMerge(input).pipe(Effect.map((undone) => ({ undone }))),
  "taskGit.completePublication": (
    { repoPath, publicationConsent, merge, appliedTargetOid, state: wire },
    _signal,
    emit,
  ) => {
    const state: TaskPublicationState = {};
    if (wire.publication !== null) state.publication = wire.publication;
    if (wire.progress !== null) state.progress = wire.progress;
    return taskGit
      .completePublication({
        repoPath,
        intent: publicationConsent === null ? {} : { publicationConsent },
        merge,
        appliedTargetOid: appliedTargetOid ?? undefined,
        state,
      })
      .pipe(
        // The server keeps the state of each attempt, also of a failed one.
        Effect.ensuring(Effect.sync(() => emit?.(publicationStateWire(state)))),
      );
  },
  "taskGit.readMergeWorkspace": (input) => mergeGit.readWorkspace(input),
  "taskGit.checkMergeTasks": (input) => mergeGit.checkTasks(input),
});
