import { type JSONType, z } from "zod";
import { type TaskCard, taskCardSchema } from "./task-schemas";

const taskWorkflowProjectionPick = {
  workflow: true,
  workflowSteps: true,
  availableActions: true,
  agentWorkflows: true,
} as const;

const taskWorkflowProjectionSchema = taskCardSchema.pick(taskWorkflowProjectionPick);

const compactTaskListSchema = z.strictObject({
  projections: z.array(taskWorkflowProjectionSchema),
  tasks: z.array(
    taskCardSchema
      .omit(taskWorkflowProjectionPick)
      .extend({ projection: z.number().int().nonnegative() }),
  ),
});

const rawWorkflowProjectionFields = {
  workflow: z.json(),
  workflowSteps: z.json(),
  availableActions: z.json(),
  agentWorkflows: z.json(),
} satisfies Record<keyof typeof taskWorkflowProjectionPick, z.ZodType<JSONType>>;

const rawCompactTaskListSchema = z.object({
  projections: z.array(z.object(rawWorkflowProjectionFields)),
  tasks: z.array(z.object({ projection: z.number().int().nonnegative() }).catchall(z.json())),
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

const expandEntries = <Task extends { projection: number }, Projection>(
  projections: readonly Projection[],
  tasks: readonly Task[],
):
  | { ok: true; items: (Omit<Task, "projection"> & Projection)[] }
  | { ok: false; index: number } => {
  const items: (Omit<Task, "projection"> & Projection)[] = [];
  for (const [index, { projection, ...task }] of tasks.entries()) {
    const workflow = projections[projection];
    if (!workflow) return { ok: false, index };
    items.push({ ...task, ...workflow });
  }
  return { ok: true, items };
};

/**
 * Expands an unvalidated compact task reply back into raw JSON task cards for compatibility reads.
 * Returns `null` when `payload` is not a well-indexed compact task table.
 */
export function expandCompactTaskListPayload(payload: JSONType): JSONType[] | null {
  const parsed = rawCompactTaskListSchema.safeParse(payload);
  if (!parsed.success) return null;
  const expanded = expandEntries(parsed.data.projections, parsed.data.tasks);
  return expanded.ok ? expanded.items : null;
}

/** Reconstructs task cards without validating an identical workflow projection for each task. */
export const decodedCompactTaskListSchema = z
  .lazy(() => z.compile(compactTaskListSchema))
  .transform(({ projections, tasks }, ctx): TaskCard[] => {
    const expanded = expandEntries(projections, tasks);
    if (!expanded.ok) {
      ctx.addIssue({
        code: "custom",
        path: ["tasks", expanded.index, "projection"],
        message: "Expected an index of a workflow projection in this reply.",
      });
      return z.NEVER;
    }
    return expanded.items;
  });
