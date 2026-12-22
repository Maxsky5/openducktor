import { z } from "zod";
import { agentSessionPendingQuestionRequestSchema } from "./agent-session-pending-schemas";
import { agentModelSelectionSchema } from "./agent-session-schemas";
import { modelTargetSchema } from "./model-mention";
import { SESSION_WAIT_TIMEOUT_MS } from "./odt-session-tool-schemas";
import type { OdtSubagentToolName } from "./odt-tool-names";
import { odtToolWorkspaceIdSchema } from "./odt-tool-workspace-id-schema";
import {
  subagentRunKeySchema,
  subagentRunSchema,
  subagentProblemSchema,
} from "./managed-subagent-schemas";

export const SUBAGENT_MODEL_PAGE_LIMIT = 8;
export const SUBAGENT_MODEL_PAGE_BYTES = 4096;
const encoder = new TextEncoder();
export const fitsModelToolResponse = (
  response: { content: readonly { type: string }[] },
  maxBytes = SUBAGENT_MODEL_PAGE_BYTES,
) => encoder.encode(JSON.stringify(response)).length <= maxBytes;

export const isSubagentModelTool = (name: string) =>
  name === "odt_list_subagent_models" || name === "odt_start_subagent";

const id = z.string().trim().min(1);
const workspaceId = odtToolWorkspaceIdSchema;
// The MCP SDK reports schema issues before dispatch. Do not echo arbitrary unknown keys.
const model = z.strictObject(
  {
    ...agentModelSelectionSchema.omit({ profileId: true }).shape,
    providerId: id,
    modelId: id,
    variant: id
      .optional()
      .describe("Effort. Required when the model has variants. If omitted, the error lists them."),
  },
  "Use only the listed model fields and omit any native preset.",
);
const searchSchema = z.strictObject(
  {
    ...modelTargetSchema.omit({ modelId: true }).partial().shape,
    workspaceId,
    query: id.optional(),
    cursor: id.optional(),
  },
  "Use only the listed model search fields.",
);
export type SubagentModelSearch = z.infer<typeof searchSchema>;
const modelPageSchema = z.strictObject({
  models: z
    .array(
      modelTargetSchema.extend({
        modelName: id,
        profileName: id,
        /** The efforts of the model. Absent when it has none. */
        variants: z.array(id).min(1).optional(),
      }),
    )
    .max(SUBAGENT_MODEL_PAGE_LIMIT),
  remaining: z.number().int().nonnegative(),
  nextCursor: id.optional(),
  problem: subagentProblemSchema.optional(),
});
export type SubagentModelPage = z.infer<typeof modelPageSchema>;

const startSchema = z
  .strictObject(
    {
      workspaceId,
      clientRequestId: id,
      title: id,
      prompt: z.string().refine((value) => value.trim().length > 0, "Give the subagent a prompt."),
      model,
      mode: z.enum(["async", "wait"]).optional(),
      timeoutMs: z.number().int().min(1).max(SESSION_WAIT_TIMEOUT_MS).optional(),
    },
    "Use only the listed subagent launch fields.",
  )
  .refine((value) => value.timeoutMs === undefined || value.mode === "wait", {
    path: ["timeoutMs"],
    message: "Use timeoutMs only with mode 'wait'.",
  });
export type SubagentStartInput = z.infer<typeof startSchema>;
const answerSchema = subagentRunKeySchema.extend({
  workspaceId,
  requestId: id,
  answers: z.array(z.array(z.string())),
});
export type SubagentAnswerInput = z.infer<typeof answerSchema>;
const statusSchema = subagentRunSchema.extend({
  questions: z.array(agentSessionPendingQuestionRequestSchema),
});
export type SubagentStatus = z.infer<typeof statusSchema>;

const notice = subagentRunKeySchema.extend({ title: id, session: id.optional() });
export const subagentQuestionNoticeSchema = notice.extend({ requestId: id });
export const subagentResultSchema = z.discriminatedUnion("outcome", [
  notice.extend({
    outcome: z.literal("succeeded"),
    answer: z.string().nullable(),
    more: z.strictObject({ messageId: id, textOffset: z.number().int().nonnegative() }).optional(),
  }),
  notice.extend({ outcome: z.literal("failed"), problem: subagentProblemSchema }),
  notice.extend({ outcome: z.literal("cancelled") }),
]);
export type SubagentResult = z.infer<typeof subagentResultSchema>;
export const subagentStartReplySchema = z.discriminatedUnion("returned", [
  subagentRunKeySchema.extend({ returned: z.literal("started"), status: z.literal("starting") }),
  z
    .strictObject({
      returned: z.literal("completed"),
      run: subagentRunSchema,
      result: subagentResultSchema,
    })
    .refine(
      ({ run, result }) =>
        run.subagentId === result.subagentId &&
        run.runId === result.runId &&
        run.title === result.title &&
        run.status === result.outcome &&
        run.session === result.session,
      "The inline result must match the subagent run.",
    ),
  z.strictObject({
    returned: z.enum(["input", "timeout", "uncertain", "replayed"]),
    run: statusSchema,
  }),
]);
export type SubagentStartReply = z.infer<typeof subagentStartReplySchema>;

export const ODT_SUBAGENT_TOOL_SCHEMAS = {
  odt_list_subagent_models: searchSchema,
  odt_start_subagent: startSchema,
  odt_get_subagent: subagentRunKeySchema.partial({ runId: true }).extend({ workspaceId }),
  odt_answer_subagent_question: answerSchema,
  odt_stop_subagent: z.strictObject({ workspaceId, subagentId: id }),
} satisfies Record<OdtSubagentToolName, z.ZodObject>;
export const ODT_SUBAGENT_TOOL_RESPONSE_SCHEMAS = {
  odt_list_subagent_models: modelPageSchema,
  odt_start_subagent: subagentStartReplySchema,
  odt_get_subagent: statusSchema,
  odt_answer_subagent_question: z.strictObject({ answered: z.literal(true) }),
  odt_stop_subagent: z.strictObject({ stopped: z.literal(true) }),
} satisfies Record<OdtSubagentToolName, z.ZodType>;
