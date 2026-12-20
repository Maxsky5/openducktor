import {
  BACKGROUND_OPERATION_PR_ALREADY_LINKED,
  type BackgroundOperationStep,
} from "@openducktor/contracts";
import type { StartupStepCounts } from "../sessions/startup/startup-trace";
import type { BackgroundAttempt } from "./background-operation-store";

/** The title of an operation toast for each operation and phase: what runs, or what happened. */
const OPERATION_TITLES = {
  "Archive session": {
    running: "Archiving session",
    succeeded: "Session archived",
    failed: "Could not archive session",
    unconfirmed: "Archive not confirmed",
  },
  "Delete task": {
    running: "Deleting task",
    succeeded: "Task deleted",
    failed: "Could not delete task",
    unconfirmed: "Delete not confirmed",
  },
  "Close task": {
    running: "Closing task",
    succeeded: "Task closed",
    failed: "Could not close task",
    unconfirmed: "Close not confirmed",
  },
  "Remove worktree": {
    running: "Removing worktree",
    succeeded: "Worktree removed",
    failed: "Could not remove worktree",
    unconfirmed: "Removal not confirmed",
  },
  "Reset task": {
    running: "Resetting task",
    succeeded: "Task reset",
    failed: "Could not reset task",
    unconfirmed: "Reset not confirmed",
  },
  "Reset implementation": {
    running: "Resetting implementation",
    succeeded: "Implementation reset",
    failed: "Could not reset implementation",
    unconfirmed: "Reset not confirmed",
  },
  "Link merged pull request": {
    running: "Linking pull request",
    succeeded: "Pull request linked",
    failed: "Could not link pull request",
    unconfirmed: "Link not confirmed",
  },
} as const satisfies Record<string, Record<BackgroundAttempt["phase"], string>>;

/** The operations that run in the background, by the name that their callers give. */
export type BackgroundOperationAction = keyof typeof OPERATION_TITLES;

export const backgroundOperationTitle = ({
  action,
  phase,
}: Pick<BackgroundAttempt, "action" | "phase">): string => OPERATION_TITLES[action][phase];

export const backgroundStepStatus = {
  pending: "Pending",
  waiting: "Waiting",
  running: "In progress",
  completed: "Complete",
  failed: "Failed",
  not_run: "Did not run",
} satisfies Record<BackgroundOperationStep["state"], string>;

/** The step count of an operation toast, as `startupStepCounts` for a start. */
export const backgroundStepCounts = (
  steps: readonly BackgroundOperationStep[],
): StartupStepCounts => ({
  completed: steps.filter((step) => step.state === "completed").length,
  total: steps.length,
});

export const canFinishClosingTask = ({ target, progress }: BackgroundAttempt): boolean => {
  if (target.kind !== "task" || progress?.phase !== "failed") return false;

  const { steps } = progress;
  return (
    (progress.failure.code === BACKGROUND_OPERATION_PR_ALREADY_LINKED ||
      steps.some((step) => step.id === "pr-link" && step.state === "completed")) &&
    !steps.some((step) => step.id === "task-close" && step.state === "completed")
  );
};
