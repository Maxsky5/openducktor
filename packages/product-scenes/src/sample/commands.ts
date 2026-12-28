// The slash commands that more than one scene shows: the /goal command of OpenDucktor, and the
// custom reusable prompts of the sample workspace, which are fictional.

/** The /goal command of OpenDucktor: GOAL_SLASH_COMMAND of slash-command-schemas.ts. */
export const GOAL_COMMAND = {
  trigger: "goal",
  source: "system",
  description: "Keep working until the objective is met",
  hint: "<objective> | pause | resume | clear",
} as const;

/** Custom reusable prompts whose trigger starts with `tasks-`, in catalog order. */
export const COMMANDS = [
  {
    trigger: "tasks-from-request",
    description: "Split a request into tasks that each fit in one pull request.",
  },
  {
    trigger: "tasks-from-bug",
    description: "Write a bug task with the steps to reproduce and the expected result.",
  },
  {
    trigger: "tasks-cleanup",
    description: "Find duplicate and stale tasks in the backlog.",
  },
];
