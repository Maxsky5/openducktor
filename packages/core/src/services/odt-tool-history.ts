import {
  type AgentToolPart,
  type JsonValue,
  ODT_SUBAGENT_TOOL_SCHEMAS,
  agentModelSelectionSchema,
  subagentRunKeySchema,
  subagentStartReplySchema,
  toClaudeOdtToolAliases,
  toOpencodeExposedOdtToolIds,
  parseJsonWith,
} from "@openducktor/contracts";
import { z } from "zod";

// Saved transcripts keep these names. They are no longer callable workflow tools.
const retiredArtifactWriters = new Map(
  ["odt_set_spec", "odt_set_plan", "odt_qa_approved", "odt_qa_rejected"].flatMap((name) =>
    [...toOpencodeExposedOdtToolIds(name), ...toClaudeOdtToolAliases(name)].map(
      (alias) => [alias, name] as const,
    ),
  ),
);

export const retiredArtifactToolName = (name: string): string | undefined =>
  retiredArtifactWriters.get(name.trim());

const launchNames = new Set([
  ...toOpencodeExposedOdtToolIds("odt_start_subagent"),
  ...toClaudeOdtToolAliases("odt_start_subagent"),
]);

/** A running launch has an input ID but cannot yet prove receipt of a result. */
export function pendingSubagentRequestId(part: Pick<AgentToolPart, "tool" | "status" | "input">) {
  if (
    (part.status !== "running" && part.status !== "pending") ||
    !launchNames.has(part.tool.trim())
  )
    return;
  const id = ODT_SUBAGENT_TOOL_SCHEMAS.odt_start_subagent.shape.clientRequestId.safeParse(
    part.input?.clientRequestId,
  );
  return id.success ? id.data : undefined;
}

// Only saved calls can use variant or omit next. Validate the converted payload with the live schema.
const previousModel = agentModelSelectionSchema.transform(({ variant, ...model }) => ({
  ...model,
  effort: variant ?? null,
}));
const start = ODT_SUBAGENT_TOOL_SCHEMAS.odt_start_subagent;
const savedInput = z.union([start, z.looseObject({ model: previousModel }).pipe(start)]);
const savedReply = z.union([
  subagentStartReplySchema,
  subagentRunKeySchema.extend({ returned: z.literal("started"), status: z.literal("starting") }),
  z
    .looseObject({ run: z.looseObject({ model: previousModel }).optional() })
    .pipe(subagentStartReplySchema),
]);

export function readSubagentStartInput(input: AgentToolPart["input"]) {
  return savedInput.safeParse(input).data;
}

export function readSubagentInlineResult(value: JsonValue) {
  const reply = savedReply.safeParse(value).data;
  return reply?.returned === "completed" ? reply : undefined;
}

/** Use a validated start receipt for both the transcript anchor and proof of an inline return. */
export function readSubagentStartReply(
  part: Pick<AgentToolPart, "tool" | "status" | "output" | "resultContent">,
) {
  if (part.status !== "completed" || !launchNames.has(part.tool.trim())) return null;
  const values = [
    part.output,
    ...(part.resultContent ?? []).flatMap((item) => (item.kind === "text" ? [item.text] : [])),
  ];
  for (const value of values) {
    const reply = parseJsonWith(savedReply, value);
    if (reply) return reply;
  }
  return null;
}
