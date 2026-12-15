import {
  type AgentToolPart,
  ODT_SUBAGENT_TOOL_SCHEMAS,
  subagentStartReplySchema,
  toClaudeOdtToolAliases,
  toOpencodeExposedOdtToolIds,
} from "@openducktor/contracts";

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
    if (!value) continue;
    let parsed: unknown;
    try {
      parsed = JSON.parse(value);
    } catch {
      continue;
    }
    const reply = subagentStartReplySchema.safeParse(parsed);
    if (reply.success) return reply.data;
  }
  return null;
}
