import { z } from "zod";
import { subagentRunSchema } from "./managed-subagent-schemas";
import { disabledModelsSchema } from "./model-availability";
import { runtimeDescriptorSchema } from "./agent-runtime-schemas";
import { agentSpeedAvailabilitySchema, agentSpeedLevelSchema } from "./agent-speed-schemas";
import {
  agentSessionTodoItemSchema,
  agentSessionUsageLimitSchema,
  agentStreamPartSchema,
  agentUserMessageDisplayPartSchema,
  agentUserMessageOriginSchema,
  agentUserMessageStateSchema,
} from "./agent-session-event-schemas";
import { agentSessionPendingQuestionRequestSchema } from "./agent-session-pending-schemas";
import { agentModelSelectionSchema, agentSessionForkPointSchema } from "./agent-session-schemas";

const nonEmptyStringSchema = z.string().trim().min(1);

const attachmentFormatsSchema = z.object({
  image: z.array(nonEmptyStringSchema).optional(),
  audio: z.array(nonEmptyStringSchema).optional(),
  video: z.array(nonEmptyStringSchema).optional(),
  pdf: z.array(nonEmptyStringSchema).optional(),
});

export const agentModelAttachmentSupportSchema = z
  .object({
    image: z.boolean(),
    audio: z.boolean(),
    video: z.boolean(),
    pdf: z.boolean(),
    mimeTypes: attachmentFormatsSchema.optional(),
    fileExtensions: attachmentFormatsSchema.optional(),
  })
  .strict();
export type AgentModelAttachmentSupport = z.infer<typeof agentModelAttachmentSupportSchema>;

export const agentModelDescriptorSchema = z
  .object({
    id: nonEmptyStringSchema,
    providerId: nonEmptyStringSchema,
    providerName: nonEmptyStringSchema,
    modelId: nonEmptyStringSchema,
    modelName: nonEmptyStringSchema,
    aliases: z.array(nonEmptyStringSchema).optional(),
    variants: z.array(z.string()),
    variantDescriptions: z.record(z.string(), z.string()).optional(),
    speedLevels: z.array(agentSpeedLevelSchema).optional(),
    contextWindow: z.number().int().positive().optional(),
    outputLimit: z.number().int().positive().optional(),
    attachmentSupport: agentModelAttachmentSupportSchema.optional(),
    liveSessionUpdates: z
      .object({
        profile: z.boolean().optional(),
      })
      .strict()
      .optional(),
  })
  .strict();
export type AgentModelDescriptor = z.infer<typeof agentModelDescriptorSchema>;

/** A model that is off. An older host sends no position. */
const disabledModelEntrySchema = agentModelDescriptorSchema.extend({
  /** The place of the model in the list of the runtime, with the models that are on. */
  position: z.number().int().nonnegative().optional(),
});

export const agentDescriptorSchema = z
  .object({
    id: nonEmptyStringSchema.optional(),
    label: nonEmptyStringSchema.optional(),
    name: nonEmptyStringSchema.optional(),
    description: z.string().optional(),
    mode: z.enum(["subagent", "primary", "all"]),
    hidden: z.boolean().optional(),
    native: z.boolean().optional(),
    color: nonEmptyStringSchema.optional(),
  })
  .strict();
export type AgentDescriptor = z.infer<typeof agentDescriptorSchema>;

export const agentModelCatalogSchema = z
  .object({
    runtime: runtimeDescriptorSchema.optional(),
    models: z.array(agentModelDescriptorSchema),
    disabledEntries: z.array(disabledModelEntrySchema).optional(),
    unlistedDisabledModels: disabledModelsSchema.optional(),
    /** Only older runners send this name. Nothing reads it. */
    disabledProfileName: z.string().optional(),
    speedAvailability: agentSpeedAvailabilitySchema.optional(),
    defaultModelsByProvider: z.record(z.string(), z.string()),
    profiles: z.array(agentDescriptorSchema).optional(),
  })
  .strict();
export type AgentModelCatalog = z.infer<typeof agentModelCatalogSchema>;

const sessionHistoryNoticeSchema = z.discriminatedUnion("reason", [
  z
    .object({
      tone: z.literal("cancelled"),
      reason: z.literal("session_interrupted"),
      title: nonEmptyStringSchema,
    })
    .strict(),
  z
    .object({
      tone: z.literal("info"),
      reason: z.literal("session_compacted"),
      title: nonEmptyStringSchema,
      compactionStatus: z.enum(["running", "completed"]).optional(),
      summary: z.string().optional(),
    })
    .strict(),
  z
    .object({
      tone: z.literal("info"),
      reason: z.literal("session_forked"),
      title: nonEmptyStringSchema,
      parentExternalSessionId: nonEmptyStringSchema,
    })
    .strict(),
  z
    .object({
      tone: z.literal("error"),
      reason: z.literal("session_error"),
      title: nonEmptyStringSchema,
      usageLimit: agentSessionUsageLimitSchema.optional(),
    })
    .strict(),
]);

const sessionHistoryMessageFields = {
  subagentRuns: z.array(subagentRunSchema).optional(),
  messageId: nonEmptyStringSchema,
  timestamp: nonEmptyStringSchema,
  timestampIsApproximate: z.literal(true).optional(),
  text: z.string(),
};

export const agentSessionHistoryMessageSchema = z.discriminatedUnion("role", [
  z
    .object({
      ...sessionHistoryMessageFields,
      role: z.literal("user"),
      /** The run that began with this prompt in a delegated session. */
      delegatedRun: subagentRunSchema.optional(),
      displayParts: z.array(agentUserMessageDisplayPartSchema),
      state: agentUserMessageStateSchema,
      origin: agentUserMessageOriginSchema.optional(),
      model: agentModelSelectionSchema.optional(),
      resolvedQuestionRequestIds: z.array(nonEmptyStringSchema).optional(),
      parts: z.array(agentStreamPartSchema),
    })
    .strict(),
  z
    .object({
      ...sessionHistoryMessageFields,
      role: z.literal("assistant"),
      reportedModelId: nonEmptyStringSchema.optional(),
      forkPoint: agentSessionForkPointSchema.optional(),
      error: z.string().optional(),
      durationMs: z.number().optional(),
      totalTokens: z.number().optional(),
      generationTokensPerSecond: z.number().positive().optional(),
      contextWindow: z.number().optional(),
      model: agentModelSelectionSchema.optional(),
      questionRequest: agentSessionPendingQuestionRequestSchema.optional(),
      parts: z.array(agentStreamPartSchema),
    })
    .strict(),
  z
    .object({
      ...sessionHistoryMessageFields,
      role: z.literal("system"),
      /** A short label of the message. Without it, the reader shows a generic label. */
      title: nonEmptyStringSchema.optional(),
      notice: sessionHistoryNoticeSchema.optional(),
      parts: z.tuple([]),
    })
    .strict(),
]);
export type AgentSessionHistoryMessage = z.infer<typeof agentSessionHistoryMessageSchema>;

export const agentSessionHistorySchema = z.array(agentSessionHistoryMessageSchema);
export const agentSessionHistoryPageSchema = z
  .object({
    messages: agentSessionHistorySchema,
    hasEarlier: z.boolean(),
    /** Exclusive cursor to pass as `beforeMessageId` to load the next earlier page. */
    nextBeforeMessageId: nonEmptyStringSchema.optional(),
    /** Total messages in the session history snapshot when this page was read. */
    totalMessages: z.number().int().nonnegative(),
    /** Unresolved background questions across the full history, included on tail page reads. */
    pendingQuestions: z.array(agentSessionPendingQuestionRequestSchema).optional(),
  })
  .strict();
export type AgentSessionHistoryPage = z.infer<typeof agentSessionHistoryPageSchema>;
export const agentSessionTodosSchema = z.array(agentSessionTodoItemSchema);
