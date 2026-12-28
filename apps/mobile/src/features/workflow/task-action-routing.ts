import type { ClientFeedback } from "@openducktor/frontend-core/platform/client-feedback";
import type { CoreTaskAction } from "@openducktor/frontend-core/tasks/workflow/core-task-actions";
import type { ResolvedTaskCard } from "@openducktor/workflows";

export type TaskConfirmationAction =
  | "reset_implementation"
  | CoreTaskAction["confirmation"]
  | "delete";

export const showNoSession = (
  feedback: ClientFeedback,
  task: ResolvedTaskCard,
  role: string,
): void =>
  feedback.show("info", `No ${task.taskWorkflow.role(role).label} session`, {
    description: `Start one from the actions of ${task.id}.`,
  });
