import { z } from "zod";
import { isoTimestampSchema } from "./string-schemas";
import { agentImageGenerationPartSchema } from "./agent-image-generation-schemas";
import {
  runtimeApprovalReplyOutcomeSchema,
  runtimeApprovalRequestTypeSchema,
  runtimeSubagentExecutionModeSchema,
} from "./agent-runtime-schemas";
import {
  agentSessionPendingQuestionRequestSchema,
  agentSessionPendingQuestionRequestFields,
  projectApprovalGrantSchema,
} from "./agent-session-pending-schemas";
import {
  type AgentSessionLiveRef,
  agentModelSelectionSchema,
  agentSessionLiveRefSchema,
  agentSessionForkPointSchema,
} from "./agent-session-schemas";
import { fileContentSchema, fileDiffSchema } from "./git-schemas";

type ZodSchemaFields = Parameters<typeof z.object>[0];
import { skillDescriptorSchema } from "./skill-schemas";
import { slashCommandCatalogSchema } from "./slash-command-schemas";
import { subagentDescriptorSchema } from "./subagent-schemas";

const finiteNonNegativeNumberSchema = z.number().finite().nonnegative();
export const agentSessionUsageLimitSchema = z
  .object({ resetsAtEpochMs: finiteNonNegativeNumberSchema.optional() })
  .strict();
export type AgentSessionUsageLimit = z.output<typeof agentSessionUsageLimitSchema>;

export const agentToolDataSchema = z.record(z.string(), z.json());
export type AgentToolData = z.output<typeof agentToolDataSchema>;

export const agentNativeFileReferenceSchema = z
  .strictObject({
    uri: z.string().min(1).optional(),
    downloadUri: z.string().startsWith("data:").optional(),
    name: z.string().min(1).optional(),
    mime: z.string().min(1).optional(),
    unavailableReason: z.string().min(1).optional(),
  })
  .refine((file) => Boolean(file.uri || file.downloadUri || file.name || file.unavailableReason), {
    message: "A native file must have a URI, name, or unavailable reason.",
  });
export type AgentNativeFileReference = z.infer<typeof agentNativeFileReferenceSchema>;
export const agentToolResultContentSchema = z.discriminatedUnion("kind", [
  z.strictObject({ kind: z.literal("text"), text: z.string() }),
  z.strictObject({ kind: z.literal("file"), file: agentNativeFileReferenceSchema }),
]);
export type AgentToolResultContent = z.infer<typeof agentToolResultContentSchema>;

export const agentFileReferenceSchema = z
  .object({
    id: z.string(),
    path: z.string(),
    name: z.string(),
    kind: z.enum(["directory", "css", "code", "image", "video", "default"]),
  })
  .strict();

export const agentAttachmentReferenceSchema = z
  .object({
    id: z.string(),
    path: z.string(),
    name: z.string(),
    kind: z.enum(["image", "audio", "video", "pdf"]),
    mime: z.string().optional(),
    localPreviewAvailable: z.boolean().optional(),
  })
  .strict();

const agentUserMessageSourceTextSchema = z
  .object({
    value: z.string(),
    start: finiteNonNegativeNumberSchema,
    end: finiteNonNegativeNumberSchema,
  })
  .strict();

const inferredAgentUserMessageDisplayPartSchema = z.discriminatedUnion("kind", [
  z
    .object({
      kind: z.literal("text"),
      text: z.string(),
      synthetic: z.boolean().optional(),
    })
    .strict(),
  z
    .object({
      kind: z.literal("file_reference"),
      file: agentFileReferenceSchema,
      sourceText: agentUserMessageSourceTextSchema.optional(),
    })
    .strict(),
  z
    .object({
      kind: z.literal("skill_mention"),
      skill: skillDescriptorSchema,
      sourceText: agentUserMessageSourceTextSchema.optional(),
    })
    .strict(),
  z
    .object({
      kind: z.literal("subagent_reference"),
      subagent: subagentDescriptorSchema,
      sourceText: agentUserMessageSourceTextSchema.optional(),
    })
    .strict(),
  z
    .object({
      kind: z.literal("attachment"),
      attachment: agentAttachmentReferenceSchema,
    })
    .strict(),
]);
export const agentUserMessageDisplayPartSchema = inferredAgentUserMessageDisplayPartSchema;
export type AgentTranscriptUserMessageDisplayPart = z.infer<
  typeof agentUserMessageDisplayPartSchema
>;

export const agentSessionTodoStatusSchema = z.enum([
  "pending",
  "in_progress",
  "completed",
  "cancelled",
]);
export const agentSessionTodoPrioritySchema = z.enum(["high", "medium", "low"]);

export const agentSessionTodoItemSchema = z
  .object({
    id: z.string(),
    content: z.string(),
    status: agentSessionTodoStatusSchema,
    priority: agentSessionTodoPrioritySchema,
  })
  .strict();
export type AgentTranscriptSessionTodoItem = z.infer<typeof agentSessionTodoItemSchema>;

const agentToolTypeSchema = z.enum([
  "bash",
  "read",
  "list",
  "search",
  "web",
  "todo",
  "file_edit",
  "workflow",
  "question",
  "computer_use",
  "generic",
]);

export const agentToolImageSchema = z
  .object({
    mimeType: z.string().min(1),
    dataBase64: z.string().min(1),
  })
  .strict();
export type AgentToolImage = z.infer<typeof agentToolImageSchema>;

export const agentOmittedToolImageSchema = z
  .object({
    mimeType: z.string().min(1),
  })
  .strict();
export type AgentOmittedToolImage = z.infer<typeof agentOmittedToolImageSchema>;

export const agentComputerUseSchema = z
  .object({
    action: z.string().trim().min(1),
    code: z.string().trim().min(1).optional(),
    images: z.array(agentToolImageSchema).optional(),
    /** Screenshot metadata when compact history omits raw base64 payloads on demand. */
    omittedImages: z.array(agentOmittedToolImageSchema).optional(),
  })
  .strict();
export type AgentComputerUse = z.infer<typeof agentComputerUseSchema>;

/**
 * The shortest time between two updates of a running tool call that a client shows. An adapter
 * that sends running updates more often only sends updates that a client replaces before it shows
 * them.
 */
export const RUNNING_TOOL_UPDATE_INTERVAL_MS = 400;

/** The policies that can deny a tool call without asking the user. */
export const agentToolDenialSourceSchema = z.enum([
  "auto_mode",
  "permission_settings",
  "auto_review",
  "auto_review_timeout",
  "read_only_role",
]);
export type AgentToolDenialSource = z.infer<typeof agentToolDenialSourceSchema>;

export const agentToolDenialRiskLevelSchema = z.enum(["low", "medium", "high", "critical"]);
export type AgentToolDenialRiskLevel = z.infer<typeof agentToolDenialRiskLevelSchema>;

/**
 * A policy denied the call without asking the user. The part keeps `status: "error"`. The live
 * snapshot `deniedActions` tells whether the user can allow the call.
 */
export const agentToolDenialSchema = z.strictObject({
  source: agentToolDenialSourceSchema,
  /** The text of the deciding component. */
  reason: z.string().min(1).optional(),
  riskLevel: agentToolDenialRiskLevelSchema.optional(),
});
export type AgentToolDenial = z.infer<typeof agentToolDenialSchema>;

export const agentToolPartSchema = z
  .object({
    kind: z.literal("tool"),
    messageId: z.string(),
    partId: z.string(),
    callId: z.string(),
    tool: z.string(),
    toolType: agentToolTypeSchema,
    status: z.enum(["pending", "running", "completed", "error"]),
    /** The model is writing tool arguments. Tool execution has not started. */
    inputStreaming: z.boolean().optional(),
    preview: z.string().optional(),
    title: z.string().optional(),
    displayLabel: z.string().optional(),
    input: agentToolDataSchema.optional(),
    output: z.string().optional(),
    resultContent: z.array(agentToolResultContentSchema).optional(),
    error: z.string().optional(),
    fileDiffs: z.array(fileDiffSchema.strict()).optional(),
    fileContent: z.array(fileContentSchema.strict()).optional(),
    fileChanges: z.array(fileDiffSchema.strict()).optional(),
    computerUse: agentComputerUseSchema.optional(),
    metadata: agentToolDataSchema.optional(),
    denial: agentToolDenialSchema.optional(),
    startedAtMs: finiteNonNegativeNumberSchema.optional(),
    endedAtMs: finiteNonNegativeNumberSchema.optional(),
    /**
     * The details whose long strings the host cut to their first characters: `input`, or `output`
     * for `output`, `resultContent`, and `metadata`. `agent_runtime_load_session_tool_part` reads
     * the full part.
     */
    detailsOmitted: z
      .object({ input: z.literal(true).optional(), output: z.literal(true).optional() })
      .strict()
      .optional(),
  })
  .strict();
export type AgentToolPart = z.infer<typeof agentToolPartSchema>;

const inferredAgentStreamPartSchema = z.discriminatedUnion("kind", [
  agentImageGenerationPartSchema,
  z
    .object({
      kind: z.literal("text"),
      messageId: z.string(),
      partId: z.string(),
      text: z.string(),
      synthetic: z.boolean().optional(),
      completed: z.boolean(),
    })
    .strict(),
  z
    .object({
      kind: z.literal("reasoning"),
      messageId: z.string(),
      partId: z.string(),
      text: z.string(),
      completed: z.boolean(),
    })
    .strict(),
  agentToolPartSchema,
  z
    .object({
      kind: z.literal("step"),
      messageId: z.string(),
      partId: z.string(),
      phase: z.enum(["start", "finish"]),
      reason: z.string().optional(),
      cost: finiteNonNegativeNumberSchema.optional(),
      totalTokens: finiteNonNegativeNumberSchema.optional(),
      contextWindow: finiteNonNegativeNumberSchema.optional(),
    })
    .strict(),
  z
    .object({
      kind: z.literal("subagent"),
      messageId: z.string(),
      partId: z.string(),
      // Different "call:" keys keep calls to the same child separate.
      correlationKey: z.string(),
      status: z.enum(["pending", "running", "completed", "cancelled", "error"]),
      agent: z.string().optional(),
      prompt: z.string().optional(),
      description: z.string().optional(),
      responsePreview: z.string().optional(),
      error: z.string().optional(),
      externalSessionId: z.string().optional(),
      executionMode: runtimeSubagentExecutionModeSchema.optional(),
      metadata: agentToolDataSchema.optional(),
      startedAtMs: finiteNonNegativeNumberSchema.optional(),
      endedAtMs: finiteNonNegativeNumberSchema.optional(),
    })
    .strict(),
]);
export const agentStreamPartSchema = inferredAgentStreamPartSchema;
export type AgentTranscriptStreamPart = z.infer<typeof agentStreamPartSchema>;

const agentSessionStatusSchema = z.discriminatedUnion("type", [
  z
    .object({
      type: z.literal("busy"),
      message: z.string().nullable(),
    })
    .strict(),
  z.object({ type: z.literal("idle") }).strict(),
  z
    .object({
      type: z.literal("retry"),
      attempt: finiteNonNegativeNumberSchema,
      message: z.string(),
      nextEpochMs: finiteNonNegativeNumberSchema,
    })
    .strict(),
]);
export type AgentTranscriptSessionStatus = z.infer<typeof agentSessionStatusSchema>;

const transcriptPendingApprovalRequestFields = {
  requestId: z.string(),
  requestInstanceId: z.string().optional(),
  requestType: runtimeApprovalRequestTypeSchema,
  title: z.string(),
  summary: z.string().optional(),
  details: z.string().optional(),
  affectedPaths: z.array(z.string()).optional(),
  command: z
    .object({
      command: z.string(),
      workingDirectory: z.string().optional(),
    })
    .strict()
    .optional(),
  action: z
    .object({
      name: z.string(),
      description: z.string().optional(),
    })
    .strict()
    .optional(),
  tool: z
    .object({
      name: z.string(),
      title: z.string().optional(),
      input: agentToolDataSchema.optional(),
    })
    .strict()
    .optional(),
  mutation: z.enum(["mutating", "read_only", "unknown"]).optional(),
  supportedReplyOutcomes: z.array(runtimeApprovalReplyOutcomeSchema).optional(),
  metadata: agentToolDataSchema.optional(),
  persistentGrant: projectApprovalGrantSchema.optional(),
  /**
   * A reject of this request also cancels the other pending requests of the same group, such as
   * the requests of one model step.
   */
  rejectGroupId: z.string().trim().min(1).optional(),
} satisfies ZodSchemaFields;
const inferredTranscriptPendingApprovalRequestSchema = z
  .object(transcriptPendingApprovalRequestFields)
  .strict();
export type AgentTranscriptPendingApprovalRequest = z.infer<
  typeof inferredTranscriptPendingApprovalRequestSchema
>;

const inferredTranscriptPendingQuestionRequestSchema = z
  .object(agentSessionPendingQuestionRequestFields)
  .strict();
export type AgentTranscriptPendingQuestionRequest = z.infer<
  typeof inferredTranscriptPendingQuestionRequestSchema
>;
const eventBaseFields = {
  externalSessionId: z.string(),
  timestamp: isoTimestampSchema,
  sessionRef: agentSessionLiveRefSchema.optional(),
};

export const agentTurnOutcomeSchema = z.enum(["completed", "interrupted", "failed"]);
export type AgentTurnOutcome = z.infer<typeof agentTurnOutcomeSchema>;

export const agentUserMessageStateSchema = z.enum(["pending", "queued", "read"]);

/** Who sent a user message that the user did not type. A message without an origin is the user's. */
export const agentUserMessageOriginSchema = z.discriminatedUnion("kind", [
  z
    .object({
      /** A runtime automation, such as a schedule, sent the prompt. */
      kind: z.literal("automation"),
      name: z.string().trim().min(1),
    })
    .strict(),
]);
export type AgentUserMessageOrigin = z.infer<typeof agentUserMessageOriginSchema>;
export type AgentUserMessageState = z.infer<typeof agentUserMessageStateSchema>;

const transcriptEventSchema = <Fields extends ZodSchemaFields>(fields: Fields) =>
  z.object({ ...eventBaseFields, ...fields }).strict();

const agentUserMessageFields = {
  type: z.literal("user_message"),
  messageId: z.string(),
  message: z.string(),
  parts: z.array(agentUserMessageDisplayPartSchema),
  /**
   * `pending`: sent, and the runtime has not admitted it yet. No reader treats it as accepted, and a
   * later `read` message or a retraction replaces it. `queued`: the runtime holds it in its inbox.
   * `read`: the runtime works on it.
   */
  state: agentUserMessageStateSchema,
  origin: agentUserMessageOriginSchema.optional(),
  model: agentModelSelectionSchema.optional(),
  resolvedQuestionRequestIds: z.array(z.string().trim().min(1)).optional(),
  /**
   * The queue submission that sent this message. It lets a reader replace the pending card with
   * the accepted message in one step. It is live only and never part of stored history.
   */
  submissionId: z.string().trim().min(1).optional(),
};

export const agentUserMessageEventSchema = transcriptEventSchema(agentUserMessageFields).refine(
  (event) => event.state !== "pending" || event.submissionId === undefined,
  {
    message: "A pending user message names no submission, because the runtime has not admitted it.",
    path: ["submissionId"],
  },
);

/** A receipt names a message that the runtime admitted, so it is never `pending`. */
export const acceptedAgentUserMessageSchema = transcriptEventSchema({
  ...agentUserMessageFields,
  state: z.enum(["queued", "read"]),
});
export type AcceptedAgentUserMessage = z.infer<typeof acceptedAgentUserMessageSchema>;

const agentSessionTurnFinishedEventSchema = transcriptEventSchema({
  type: z.literal("session_turn_finished"),
  completionId: z.string().min(1),
  messageIds: z.array(z.string().min(1)),
  turnOutcome: agentTurnOutcomeSchema,
  /** A problem that the runtime reports for a turn that finished, such as actions that did not run. */
  warning: z.strictObject({ title: z.string().trim().min(1), message: z.string() }).optional(),
});
export type AgentSessionTurnFinishedEvent = z.infer<typeof agentSessionTurnFinishedEventSchema>;

const inferredAgentRuntimeEventSchema = z.discriminatedUnion("type", [
  agentSessionTurnFinishedEventSchema,
  transcriptEventSchema({
    type: z.literal("session_policy_notice"),
    messageId: z.string(),
    message: z.string(),
    /** A short label of the notice. Without it, the reader shows the notice under a generic label. */
    title: z.string().trim().min(1).optional(),
  }),
  transcriptEventSchema({
    type: z.literal("session_started"),
    message: z.string(),
  }),
  transcriptEventSchema({
    type: z.literal("assistant_delta"),
    channel: z.enum(["text", "reasoning"]),
    messageId: z.string().optional(),
    delta: z.string(),
  }),
  transcriptEventSchema({
    type: z.literal("assistant_message"),
    /** The native assistant response identified this model. A selection alone is not evidence. */
    reportedModelId: z.string().trim().min(1).optional(),
    generationTokensPerSecond: z.number().positive().optional(),
    messageId: z.string(),
    forkPoint: agentSessionForkPointSchema.optional(),
    message: z.string(),
    durationMs: finiteNonNegativeNumberSchema.optional(),
    totalTokens: finiteNonNegativeNumberSchema.optional(),
    contextWindow: finiteNonNegativeNumberSchema.optional(),
    model: agentModelSelectionSchema.optional(),
    questionRequest: agentSessionPendingQuestionRequestSchema.optional(),
  }),
  transcriptEventSchema({
    type: z.literal("transcript_retracted"),
    messageIds: z.array(z.string()),
  }),
  transcriptEventSchema({
    type: z.literal("session_context_updated"),
    totalTokens: finiteNonNegativeNumberSchema,
    contextWindow: finiteNonNegativeNumberSchema.optional(),
  }),
  transcriptEventSchema({
    type: z.literal("session_context_error"),
    message: z.string(),
  }),
  agentUserMessageEventSchema,
  transcriptEventSchema({
    type: z.literal("assistant_part"),
    reportedModelId: z.string().trim().min(1).optional(),
    part: agentStreamPartSchema,
  }),
  transcriptEventSchema({
    type: z.literal("session_todos_updated"),
    todos: z.array(agentSessionTodoItemSchema),
  }),
  transcriptEventSchema({
    type: z.literal("runtime_slash_commands_changed"),
    catalog: slashCommandCatalogSchema,
  }),
  transcriptEventSchema({
    type: z.literal("session_compaction_started"),
    messageId: z.string().optional(),
    message: z.string(),
  }),
  transcriptEventSchema({
    type: z.literal("session_compacted"),
    messageId: z.string().optional(),
    message: z.string(),
    summary: z.string().optional(),
  }),
  transcriptEventSchema({
    type: z.literal("approval_required"),
    ...transcriptPendingApprovalRequestFields,
    parentExternalSessionId: z.string().optional(),
    childExternalSessionId: z.string().optional(),
    subagentCorrelationKey: z.string().optional(),
  }),
  transcriptEventSchema({
    type: z.literal("approval_resolved"),
    requestId: z.string(),
    requestInstanceId: z.string().optional(),
    parentExternalSessionId: z.string().optional(),
    childExternalSessionId: z.string().optional(),
    subagentCorrelationKey: z.string().optional(),
  }),
  transcriptEventSchema({
    type: z.literal("question_required"),
    ...agentSessionPendingQuestionRequestFields,
    parentExternalSessionId: z.string().optional(),
    childExternalSessionId: z.string().optional(),
    subagentCorrelationKey: z.string().optional(),
  }),
  transcriptEventSchema({
    type: z.literal("question_resolved"),
    requestId: z.string(),
    requestInstanceId: z.string().optional(),
    parentExternalSessionId: z.string().optional(),
    childExternalSessionId: z.string().optional(),
    subagentCorrelationKey: z.string().optional(),
  }),
  transcriptEventSchema({
    type: z.literal("session_status"),
    status: agentSessionStatusSchema,
    foregroundTurnActive: z.boolean().optional(),
  }),
  transcriptEventSchema({
    type: z.literal("mcp_reconnect_started"),
    serverName: z.string(),
    workingDirectory: z.string(),
    status: z.string(),
    errorDetails: z.string().optional(),
  }),
  transcriptEventSchema({
    type: z.literal("turn_error"),
    messageId: z.string().optional(),
    message: z.string(),
    usageLimit: agentSessionUsageLimitSchema.optional(),
  }),
  transcriptEventSchema({
    type: z.literal("session_error"),
    message: z.string(),
  }),
  transcriptEventSchema({
    type: z.literal("image_generation_turn_started"),
    turnId: z.string().min(1),
  }),
  transcriptEventSchema({
    type: z.literal("image_generation_settled"),
    turnId: z.string().min(1).optional(),
    reason: z.enum(["interrupted", "turn_ended", "runtime_failure"]),
  }),
  transcriptEventSchema({
    type: z.literal("session_idle"),
    /**
     * Set when the idle state ends a turn. The queue sends its next message only after a
     * `completed` turn. Other outcomes pause it.
     */
    turnOutcome: agentTurnOutcomeSchema.optional(),
    interruption: z.strictObject({ messageId: z.string().min(1), message: z.string() }).optional(),
  }),
  transcriptEventSchema({
    type: z.literal("session_finished"),
    message: z.string(),
  }),
]);
export const agentRuntimeEventSchema = inferredAgentRuntimeEventSchema;
export type AgentRuntimeEvent = z.infer<typeof agentRuntimeEventSchema>;

export type AgentSessionTranscriptEventType =
  | "session_policy_notice"
  | "session_started"
  | "assistant_delta"
  | "assistant_message"
  | "transcript_retracted"
  | "user_message"
  | "assistant_part"
  | "image_generation_turn_started"
  | "image_generation_settled"
  | "session_todos_updated"
  | "session_compaction_started"
  | "session_compacted"
  | "mcp_reconnect_started"
  | "session_status"
  | "turn_error"
  | "session_error"
  | "session_turn_finished"
  | "session_idle"
  | "session_finished";

const agentSessionTranscriptEventTypes: ReadonlySet<string> = new Set([
  "session_policy_notice",
  "session_started",
  "assistant_delta",
  "assistant_message",
  "transcript_retracted",
  "user_message",
  "assistant_part",
  "image_generation_turn_started",
  "image_generation_settled",
  "session_todos_updated",
  "session_compaction_started",
  "session_compacted",
  "mcp_reconnect_started",
  "session_status",
  "turn_error",
  "session_error",
  "session_turn_finished",
  "session_idle",
  "session_finished",
]);

export const isAgentSessionTranscriptEventType = (
  type: AgentRuntimeEvent["type"] | string,
): type is AgentSessionTranscriptEventType => agentSessionTranscriptEventTypes.has(type);

export type AgentSessionTranscriptEvent = Extract<
  AgentRuntimeEvent,
  { type: AgentSessionTranscriptEventType }
> & {
  sessionRef: AgentSessionLiveRef;
};

export const agentSessionTranscriptEventSchema = agentRuntimeEventSchema.refine(
  (event): event is AgentSessionTranscriptEvent =>
    isAgentSessionTranscriptEventType(event.type) && event.sessionRef !== undefined,
  {
    message:
      "A transcript event must contain a session ref and belong to the ordered session stream.",
  },
);
