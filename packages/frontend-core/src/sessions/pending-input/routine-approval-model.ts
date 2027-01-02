import type { RoutineApprovalReview } from "@openducktor/contracts";
import { routineInstantWithZone } from "../../routines/routine-labels";

/** What the user approves: the effect of the change, and its values. The request has the title. */
export type RoutineApprovalView = {
  effect: string;
  /** The full prompt of a new or resumed Routine. */
  prompt: string | null;
  facts: readonly { label: string; value: string }[];
  changes: readonly { setting: string; before: string; after: string }[];
};

const EFFECTS = {
  create: "The Routine is active after the approval.",
  resume: "The Routine runs again from its next due time.",
  update: "Only these settings change. They apply to later runs.",
  pause: "No later due time runs until someone resumes the Routine.",
  delete: "This removes the Routine and its history. Its sessions and worktrees stay.",
} as const satisfies Record<RoutineApprovalReview["action"], string>;

export const routineApprovalView = (review: RoutineApprovalReview): RoutineApprovalView => {
  const view = {
    effect: EFFECTS[review.action],
    prompt: null,
    facts: [],
    changes: [],
  };
  if (review.action === "update") return { ...view, changes: review.changes };
  if (review.action !== "create" && review.action !== "resume") return view;
  const { details } = review;
  return {
    ...view,
    prompt: details.prompt,
    facts: [
      { label: "Schedule", value: details.scheduleText },
      {
        label: "Next run",
        value: routineInstantWithZone(details.nextRunAt, details.timeZone),
      },
      { label: "Model", value: details.model },
      { label: "Runner", value: details.runner },
      { label: "Work location", value: details.workLocation },
      { label: "Target branch", value: details.targetBranch },
      { label: "Custom role", value: details.role ?? "No role" },
      { label: "Sessions to keep", value: details.sessionsToKeep },
    ],
  };
};
