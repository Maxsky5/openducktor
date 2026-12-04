import { z } from "zod";
import { type TaskCard, taskCardSchema, taskRecordDataSchema } from "./task-schemas";

const taskWorkflowProjectionSchema = taskCardSchema.pick({
  workflow: true,
  workflowSteps: true,
  availableActions: true,
  agentWorkflows: true,
});

const compactTaskListSchema = z.strictObject({
  projections: z.array(taskWorkflowProjectionSchema),
  tasks: z.array(taskRecordDataSchema.extend({ projection: z.number().int().nonnegative() })),
});

export type CompactTaskList = z.infer<typeof compactTaskListSchema>;

const replyOverhead = JSON.stringify({ projections: [], tasks: [] }).length;
const indexOverhead = ',"projection":'.length;

/** Shares workflow projections when the table and indices fit in less space than the full cards. */
export function compactTaskList(cards: TaskCard[]): CompactTaskList | TaskCard[] {
  if (cards.length < 2) return cards;
  const projections: CompactTaskList["projections"] = [];
  const indices = new Map<string, number>();
  const tasks: CompactTaskList["tasks"] = [];
  let saved = -replyOverhead;
  for (const { workflow, workflowSteps, availableActions, agentWorkflows, ...task } of cards) {
    const fields = { workflow, workflowSteps, availableActions, agentWorkflows };
    const key = JSON.stringify(fields);
    let projection = indices.get(key);
    if (projection === undefined) {
      projection = projections.length;
      indices.set(key, projection);
      projections.push(fields);
      // The first occurrence adds braces and a separator to the workflow fields.
      saved -= 2;
    } else {
      // Each repeat removes the fields and their leading comma from the task card.
      saved += key.length - 1;
    }
    saved -= indexOverhead + String(projection).length;
    tasks.push({ ...task, projection });
  }
  // Counting characters for removed fields gives a lower bound on UTF-8 bytes saved.
  return saved > 0 ? { projections, tasks } : cards;
}

/** Reconstructs task cards without validating an identical workflow projection for each task. */
export const decodedCompactTaskListSchema = z
  .lazy(() => z.compile(compactTaskListSchema))
  .transform(({ projections, tasks }, ctx): TaskCard[] => {
    const cards: TaskCard[] = [];
    for (const [index, { projection, ...task }] of tasks.entries()) {
      const workflow = projections[projection];
      if (!workflow) {
        ctx.addIssue({
          code: "custom",
          path: ["tasks", index, "projection"],
          message: "Expected an index of a workflow projection in this reply.",
        });
        return z.NEVER;
      }
      cards.push({ ...task, ...workflow });
    }
    return cards;
  });
