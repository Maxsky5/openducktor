import type { ZodType } from "zod";
import type { ToolMeta } from "./agent-chat-message-card-model.types";
import { getToolLifecyclePhase } from "./tool-lifecycle";

/** The result of a tool call that its output holds as JSON, or null when it does not match. */
export const parseToolOutput = <Result>(
  schema: ZodType<Result>,
  output: string | undefined,
): Result | null => {
  if (!output) return null;
  try {
    const result = schema.safeParse(JSON.parse(output));
    return result.success ? result.data : null;
  } catch {
    return null;
  }
};

/** The result of a completed call, or null before the end or for an output in another form. */
export const parseCompletedToolOutput = <Result>(
  schema: ZodType<Result>,
  meta: ToolMeta,
): Result | null =>
  getToolLifecyclePhase(meta) === "completed" ? parseToolOutput(schema, meta.output) : null;
