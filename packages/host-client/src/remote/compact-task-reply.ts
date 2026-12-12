import {
  decodedCompactTaskListSchema,
  expandCompactTaskListPayload,
  HOST_COMMAND_RESULT_SCHEMAS,
  type TaskCard,
} from "@openducktor/contracts";
import type { JSONType } from "zod";
import { readExact, readWire, type WireRead } from "@openducktor/contracts/wire-reader";

export function readCompactTaskReply(payload: JSONType): WireRead<TaskCard[]> {
  const exact = readExact(decodedCompactTaskListSchema, payload);
  if (exact.status === "read") return exact;

  // Resolve the original indices before the compatibility reader can drop any list items.
  const expanded = expandCompactTaskListPayload(payload);
  return expanded ? readWire(HOST_COMMAND_RESULT_SCHEMAS.tasks_list, expanded) : exact;
}
