import { parseJsonWith } from "@openducktor/contracts";
import type { ZodType } from "zod";
import type { ToolMeta } from "./agent-chat-message-card-model.types";
import { getToolLifecyclePhase } from "./tool-lifecycle";

/** The result of a completed call, or null before the end or for an output in another form. */
export const parseCompletedToolOutput = <Result>(
  schema: ZodType<Result>,
  meta: ToolMeta,
): Result | null =>
  getToolLifecyclePhase(meta) === "completed" ? parseJsonWith(schema, meta.output) : null;
