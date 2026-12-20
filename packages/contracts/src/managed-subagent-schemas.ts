import { z } from "zod";
import {
  agentChatRefSchema,
  taskChatRefSchema,
  workspaceChatRefSchema,
} from "./agent-chat-handoff-schemas";
import { agentModelSelectionSchema } from "./agent-session-schemas";
import { agentSessionRecordSchema } from "./session-schemas";
import { workspaceSessionSchema } from "./workspace-session-schemas";
import { runnerWorkspaceRefSchema } from "./workspace-id-schemas";
import { isoTimestampSchema } from "./string-schemas";

const id = z.string().trim().min(1);
export const subagentRunKeySchema = z.strictObject({ subagentId: id, runId: id });
export type SubagentRunKey = z.infer<typeof subagentRunKeySchema>;

export const subagentProblemSchema = z.strictObject({ reason: id, correction: id });
export type SubagentProblem = z.infer<typeof subagentProblemSchema>;

export const subagentRunSchema = subagentRunKeySchema.extend({
  title: id,
  session: id.optional(),
  promptMessageId: id.optional(),
  promptPreview: z.string().optional(),
  model: agentModelSelectionSchema.required({ runtimeKind: true, runtimeProfileId: true }),
  executedModel: id.optional(),
  waitingFor: z.array(z.enum(["question", "approval", "descendants", "result_delivery", "paused"])),
  pendingInput: z.array(
    z.strictObject({
      kind: z.enum(["question", "approval"]),
      blocking: z.boolean(),
      parentCanAnswer: z.boolean(),
    }),
  ),
  status: z.enum([
    "starting",
    "delivery_unknown",
    "active",
    "waiting",
    "stopping",
    "unconfirmed",
    "succeeded",
    "failed",
    "cancelled",
  ]),
  startedAt: isoTimestampSchema,
  endedAt: isoTimestampSchema.optional(),
  preview: z.string().optional(),
  problem: subagentProblemSchema.optional(),
  delivery: z
    .enum(["pending", "sending", "inbox", "delivered", "failed", "unknown", "suppressed"])
    .optional(),
  deliveryProblem: subagentProblemSchema.optional(),
});
export type SubagentRun = z.infer<typeof subagentRunSchema>;

const link = { subagentId: id, title: id, readOnly: z.literal(true).optional() };
export const subagentLinkSchema = z.discriminatedUnion("kind", [
  z.strictObject({
    ...link,
    kind: taskChatRefSchema.shape.kind,
    parent: taskChatRefSchema,
    child: taskChatRefSchema,
    records: z.array(agentSessionRecordSchema).min(1),
  }),
  z.strictObject({
    ...link,
    kind: workspaceChatRefSchema.shape.kind,
    parent: workspaceChatRefSchema,
    child: workspaceChatRefSchema,
    record: workspaceSessionSchema,
  }),
]);
export type SubagentLink = z.infer<typeof subagentLinkSchema>;

export const liveSubagentRunSchema = z.strictObject({
  parent: agentChatRefSchema,
  /** The first live run can precede its MCP receipt in the parent's transcript. */
  run: subagentRunSchema.extend({ clientRequestId: id.optional() }),
});
export type LiveSubagentRun = z.infer<typeof liveSubagentRunSchema>;
export const subagentStopSchema = runnerWorkspaceRefSchema.extend({ subagentId: id });
export const subagentResultResendSchema = runnerWorkspaceRefSchema.extend(
  subagentRunKeySchema.shape,
);
export type SubagentStop = z.infer<typeof subagentStopSchema>;
export type SubagentResultResend = z.infer<typeof subagentResultResendSchema>;
