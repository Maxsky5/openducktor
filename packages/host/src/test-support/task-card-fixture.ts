import { taskRecordDataSchema, type TaskCard } from "@openducktor/contracts";
import { specPlanBuildWorkflow, type TaskWorkflow } from "@openducktor/workflows";
import type { z } from "zod";
import { assignmentOf } from "../application/tasks/task-workflows";
import type { TaskWorkflowAssignment } from "../ports/task-workflow-port";

const taskRecordSchema = taskRecordDataSchema;

/**
 * A task card with the workflow projection of its stored fields. It also carries the stored
 * workflow assignment, so it serves as a task record of the store. A task has no runner unless the
 * input sets one.
 */
export const taskCardFixture = (
  input: Omit<z.input<typeof taskRecordSchema>, "runnerId" | "pendingRunnerId"> &
    Partial<Pick<z.input<typeof taskRecordSchema>, "runnerId" | "pendingRunnerId">>,
  workflow: TaskWorkflow = specPlanBuildWorkflow,
): TaskCard & TaskWorkflowAssignment => {
  const record = taskRecordSchema.parse({ pendingRunnerId: null, runnerId: null, ...input });
  return { ...record, ...workflow.project(record), ...assignmentOf(workflow) };
};
