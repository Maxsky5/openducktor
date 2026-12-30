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

export const SUBAGENT_RUNNING_NEXT =
  "Continue other work or end your turn. The result arrives automatically. Do not poll.";
export const SUBAGENT_TIMEOUT_NEXT =
  "The wait expired. The subagent is still running. " + SUBAGENT_RUNNING_NEXT;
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
const launchFields = agentModelSelectionSchema.omit({ profileId: true, variant: true });
const model = z
  .strictObject(
    {
      ...launchFields.shape,
      runtimeProfileId: launchFields.shape.runtimeProfileId.describe(
        "Use the exact profile ID when known. Never infer it from providerId.",
      ),
      providerId: id,
      modelId: id,
      effort: id
        .nullable()
        .describe(
          "Choose one value from this model's efforts. Use null only for an empty list. If the requested effort is missing from the list, report it as unavailable instead of launching.",
        ),
      speed: launchFields.shape.speed.describe(
        "Only set this when the user requests a specific speed.",
      ),
    },
    "Pass the model identifiers and one effort. Omit display names, efforts and native presets.",
  )
  .describe(
    "Use the model mention directly. Copy its identifiers and replace efforts with a single effort. Resolve missing identifiers or a missing efforts list with odt_list_subagent_models.",
  );
const toolRunSchema = subagentRunSchema.extend({
  model: subagentRunSchema.shape.model.omit({ variant: true }).extend({ effort: id.nullable() }),
});
export function subagentToolRun({
  model: { variant, ...model },
  ...run
}: z.infer<typeof subagentRunSchema>): z.infer<typeof toolRunSchema> {
  return { ...run, model: { ...model, effort: variant ?? null } };
}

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
        efforts: z.array(id),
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
      clientRequestId: id.describe(
        "Use a fresh ID for each assignment. Reuse it only after a lost response.",
      ),
      title: id.describe("Short title for this assignment."),
      prompt: z
        .string()
        .refine((value) => value.trim().length > 0, "Give the subagent a prompt.")
        .describe(
          "Include the task, context, constraints and expected output. For answers from supplied text, include the text and restrict the answer to it.",
        ),
      model,
      mode: z
        .enum(["async", "wait"])
        .optional()
        .describe(
          "Default async. Use wait when the current turn needs the answer before continuing.",
        ),
      timeoutMs: z
        .number()
        .int()
        .min(1)
        .max(SESSION_WAIT_TIMEOUT_MS)
        .optional()
        .describe(
          `Only for wait. Defaults to ${SESSION_WAIT_TIMEOUT_MS} ms. A timeout does not stop the subagent.`,
        ),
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
const statusSchema = toolRunSchema.extend({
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
const startedReply = subagentRunKeySchema.extend({
  returned: z.literal("started"),
  status: z.literal("starting"),
  next: id,
});
const completedReply = z
  .strictObject({
    returned: z.literal("completed"),
    run: toolRunSchema,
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
  );
const statusReply = z.strictObject({
  returned: z.enum(["input", "timeout", "uncertain", "replayed"]),
  run: statusSchema,
  next: id.optional(),
});
export const subagentStartReplySchema = z.discriminatedUnion("returned", [
  startedReply,
  completedReply,
  statusReply,
]);
export type SubagentStartReply = z.infer<typeof subagentStartReplySchema>;

// Stored MCP calls can precede the effort field. Only transcript readers accept that format.
const historicalModel = launchFields
  .extend({ variant: id.optional() })
  .transform(({ variant, ...target }) => ({ ...target, effort: variant ?? null }));
export const historicalSubagentStartSchema = z.union([
  startSchema,
  z.strictObject({ ...startSchema.shape, model: historicalModel }).pipe(startSchema),
]);
const historicalRun = subagentRunSchema.transform(subagentToolRun);
const historicalStatus = subagentRunSchema
  .extend({ questions: statusSchema.shape.questions })
  .transform(({ questions, ...run }) => ({ ...subagentToolRun(run), questions }));
export const historicalSubagentStatusSchema = z.union([statusSchema, historicalStatus]);
export const historicalModelPageSchema = z.union([
  modelPageSchema,
  modelPageSchema.extend({
    models: z.array(
      modelTargetSchema.extend({
        modelName: id,
        profileName: id,
        variants: z.array(id).optional(),
      }),
    ),
  }),
]);
export const historicalSubagentReplySchema = z.union([
  subagentStartReplySchema,
  startedReply.omit({ next: true }),
  z.strictObject({ ...completedReply.shape, run: historicalRun }).pipe(completedReply),
  statusReply.extend({ run: historicalStatus }),
]);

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
