import { actionShowsOn } from "@openducktor/workflows";
import type { ResolvedTaskCard as TaskCard, TaskWorkflowAction } from "@openducktor/workflows";

/** The workflow actions that the task details show. */
export const taskDetailsWorkflowActions = (task: TaskCard): readonly TaskWorkflowAction[] =>
  task.taskWorkflow.definition.actions
    .filter((action) => actionShowsOn(action, "details"))
    .map(({ id }) => id);

/** The title and empty text of the task description section. */
export const TASK_DOCUMENT_SECTION_COPY = {
  description: { title: "Description", empty: "No description yet." },
} as const;
