import { taskCleanupRunner } from "../worktrees/task-placement";
import { Effect } from "effect";
import { TASK_OPEN_STATE } from "@openducktor/contracts";
import {
  backgroundStep,
  planBackgroundSteps,
} from "../../operation-progress/background-operation-progress";
import type { TaskRecord, TaskStorePort } from "../../../ports/task-repository-ports";
import type { createTaskCompletionState } from "../task-completion-state";
import type { TaskIdInput } from "../task-inputs";
import { errorMessage, HostOperationError } from "../../../effect/host-errors";

export type TaskCleanupProgressState = {
  removedWorktrees: string[];
  deletedBranches: string[];
  completedSteps: string[];
};

export const createTaskCleanupProgressState = (): TaskCleanupProgressState => ({
  removedWorktrees: [],
  deletedBranches: [],
  completedSteps: [],
});

const recordStoppedAgentSessionCount = (
  progress: TaskCleanupProgressState,
  stoppedSessionCount: number,
): void => {
  if (stoppedSessionCount > 0) {
    progress.completedSteps.push(
      `stopped ${stoppedSessionCount} session${stoppedSessionCount === 1 ? "" : "s"}`,
    );
  }
};

export const stopTaskSessionsWithProgress = <E, R>(
  progress: TaskCleanupProgressState,
  cleanup: Effect.Effect<{ stoppedSessionCount: number }, E, R>,
) =>
  Effect.gen(function* () {
    const { stoppedSessionCount } = yield* backgroundStep(
      { id: "sessions", label: "Stop task sessions" },
      cleanup,
      ({ stoppedSessionCount }) =>
        stoppedSessionCount > 0 && {
          details: [
            `Stopped ${stoppedSessionCount} session${stoppedSessionCount === 1 ? "" : "s"}.`,
          ],
        },
    );
    recordStoppedAgentSessionCount(progress, stoppedSessionCount);
  });

const retryTexts = {
  task_close: "Close the task again to finish.",
  task_delete: "Delete the task again to finish.",
  task_reset: "Reset the task again to finish.",
  worktree_reset: "Reset the worktree again to finish.",
  task_worktree_remove: "Remove the worktree again to finish.",
} as const;

export type TaskCleanupOperation = keyof typeof retryTexts;

type TaskCleanupProgressInput = {
  operation: TaskCleanupOperation;
  removedWorktrees: string[];
  deletedBranches: string[];
  completedSteps?: string[];
};

export const appendTaskCleanupProgress = <E>(
  error: E,
  { operation, removedWorktrees, deletedBranches, completedSteps = [] }: TaskCleanupProgressInput,
): E | HostOperationError => {
  const progress: string[] = [];
  if (removedWorktrees.length > 0) {
    progress.push(`Already removed worktrees: ${removedWorktrees.join(", ")}.`);
  }
  if (deletedBranches.length > 0) {
    progress.push(`Already deleted branches: ${deletedBranches.join(", ")}.`);
  }
  if (completedSteps.length > 0) {
    const completedStepList = completedSteps.map((step) => step.replace(/\.$/, "")).join(", ");
    progress.push(`Already done: ${completedStepList}.`);
  }
  if (progress.length === 0) {
    return error;
  }
  progress.push(retryTexts[operation]);
  return new HostOperationError({
    operation: `${operation}.cleanup`,
    message: `${errorMessage(error)}\n${progress.join("\n")}`,
    cause: error,
  });
};

type BackgroundStep = Parameters<typeof planBackgroundSteps>[number];
const pullRequestStep = { id: "pull-request", label: "Clear pull request link" };
const mergeRecordStep = { id: "direct-merge", label: "Clear merge record" };

export const planTaskResetSteps = (
  current: TaskRecord,
  cleanup: readonly (BackgroundStep | false)[],
) =>
  planBackgroundSteps(
    { id: "terminals", label: "Stop task terminals" },
    ...cleanup.filter((step) => step !== false),
    ...(current.pullRequest ? [pullRequestStep] : []),
    ...(current.directMerge ? [mergeRecordStep] : []),
    ...(current.status === TASK_OPEN_STATE
      ? []
      : [{ id: "task-reset", label: "Reset task status" }]),
  );

export const clearTaskResetDelivery = (
  store: Pick<TaskStorePort, "setPullRequest" | "setDirectMerge">,
  completion: Pick<ReturnType<typeof createTaskCompletionState>, "discard">,
  scope: TaskIdInput,
  current: Pick<TaskRecord, "pullRequest" | "directMerge" | "runnerId" | "pendingRunnerId">,
  progress: TaskCleanupProgressState,
) =>
  Effect.gen(function* () {
    yield* backgroundStep(
      pullRequestStep,
      store.setPullRequest({ ...scope, pullRequest: null }),
      () => current.pullRequest !== undefined && {},
    );
    if (current.pullRequest) progress.completedSteps.push("cleared the pull request link");
    yield* Effect.uninterruptible(
      Effect.gen(function* () {
        yield* backgroundStep(
          mergeRecordStep,
          store.setDirectMerge({ ...scope, directMerge: null }),
          () => current.directMerge !== undefined && {},
        );
        if (current.directMerge) progress.completedSteps.push("cleared the merge record");
        if (!taskCleanupRunner(current)) return;
        yield* backgroundStep(
          { id: "delivery", label: "Clear merge and push progress" },
          completion.discard(scope),
          (discarded) => discarded && {},
        );
      }),
    );
  });
