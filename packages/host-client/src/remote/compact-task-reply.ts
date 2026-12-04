import {
  decodedCompactTaskListSchema,
  HOST_COMMAND_RESULT_SCHEMAS,
  type TaskCard,
} from "@openducktor/contracts";
import { z, type JSONType } from "zod";
import { readExact, readWire, type WireRead } from "../wire-reader";

const indexedTasksSchema = z.object({
  projections: z.array(
    z.object({
      workflow: z.json(),
      workflowSteps: z.json(),
      availableActions: z.json(),
      agentWorkflows: z.json(),
    }),
  ),
  tasks: z.array(z.object({ projection: z.number().int().nonnegative() }).catchall(z.json())),
});

export function readCompactTaskReply(payload: JSONType): WireRead<TaskCard[]> {
  const exact = readExact(decodedCompactTaskListSchema, payload);
  if (exact.status === "read") return exact;

  // Resolve the original indices before the compatibility reader can drop any list items.
  const indexed = indexedTasksSchema.safeParse(payload);
  if (!indexed.success) return exact;
  const { projections, tasks } = indexed.data;
  const expanded: JSONType[] = [];
  for (const { projection, ...task } of tasks) {
    const workflow = projections[projection];
    if (!workflow) return exact;
    expanded.push({ ...task, ...workflow });
  }
  return readWire(HOST_COMMAND_RESULT_SCHEMAS.tasks_list, expanded);
}
