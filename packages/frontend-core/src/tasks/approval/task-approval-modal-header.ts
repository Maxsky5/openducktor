import type { TaskApprovalModalModel } from "./task-approval-types";

type TaskApprovalModalHeader = {
  title: string;
  /** What the stage needs from the user. Null when its choices tell it. */
  description: string | null;
};

export function getTaskApprovalModalHeader(model: TaskApprovalModalModel): TaskApprovalModalHeader {
  if (model.stage === "missing_worktree") {
    return {
      title: "Task worktree missing",
      description: model.resetLabel
        ? `The task worktree is gone. Close the task without a merge, or use ${model.resetLabel} to start the work again.`
        : "The task worktree is gone. Close the task without a merge.",
    };
  }

  if (model.stage === "complete_direct_merge" && model.publishTarget !== null) {
    const { branch } = model.publishTarget;
    return {
      title: `Push ${branch} to finish`,
      description: `The task is merged into your local ${branch}. Push it to publish the merge and move the task to Done.`,
    };
  }

  if (model.stage === "complete_direct_merge") {
    return {
      title: "Mark the task as done",
      description: model.targetBranch
        ? `The task is merged into your local ${model.targetBranch.branch}. There is nothing to push.`
        : null,
    };
  }

  // The approval choices name what the user can do, so the stage needs no description.
  return { title: "Approve task", description: null };
}
