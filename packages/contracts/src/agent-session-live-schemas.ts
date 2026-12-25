import { runnerWorkspaceRefSchema, workspaceIdSchema } from "./workspace-id-schemas";
import { agentRuntimeCatalogSchema } from "./runtime-catalog-schemas";
import { runnerIdSchema } from "./runner-id-schemas";
import { liveSubagentRunSchema, subagentLinkSchema } from "./managed-subagent-schemas";
import { sideChatSchema } from "./side-chat-schemas";
import { agentChatRefSchema } from "./agent-chat-handoff-schemas";
import { sessionSnoozeSchema } from "./session-snooze-schemas";
import { z } from "zod";
import { agentMessageQueueSnapshotSchema } from "./agent-message-delivery-schemas";
import { agentSessionGoalSchema } from "./agent-session-goal-schemas";
import { isoTimestampSchema } from "./string-schemas";
import {
  runtimeApprovalReplyOutcomeSchema,
  runtimeApprovalRequestTypeSchema,
  runtimeKindSchema,
} from "./agent-runtime-schemas";
import {
  agentSessionTranscriptEventSchema,
  agentToolDataSchema,
} from "./agent-session-event-schemas";
import {
  agentPendingRequestIdSchema,
  agentSessionPendingQuestionRequestSchema,
  projectApprovalGrantSchema,
} from "./agent-session-pending-schemas";
import {
  agentModelSelectionSchema,
  agentSessionLiveRefSchema,
  agentSessionRepositoryScopeSchema,
  agentSessionScopeSchema,
} from "./agent-session-schemas";
import { runtimeProfileIdSchema } from "./runtime-profile-schemas";
import { slashCommandCatalogSchema } from "./slash-command-schemas";
import { fileDiffSchema } from "./git-schemas";
import { runtimeOperationFailureSchema } from "./runtime-operation-failure-schemas";
import { taskAgentSessionsSchema } from "./session-schemas";
import { sessionMcpNoticeSchema } from "./session-mcp-schemas";
import {
  sessionOperationObservationSchema,
  submissionAcknowledgementSchema,
  taskCompletionObservationSchema,
  usageLimitAutoResumeSchema,
} from "./workflow-operation-schemas";

const nonEmptyStringSchema = z.string().trim().min(1);
const finiteNonNegativeNumberSchema = z.number().finite().nonnegative();

export const agentSessionContextUsageSchema = z
  .object({
    totalTokens: finiteNonNegativeNumberSchema,
    contextWindow: finiteNonNegativeNumberSchema.optional(),
    outputLimit: finiteNonNegativeNumberSchema.optional(),
    providerId: nonEmptyStringSchema.optional(),
    modelId: nonEmptyStringSchema.optional(),
    variant: nonEmptyStringSchema.optional(),
    profileId: nonEmptyStringSchema.optional(),
  })
  .strict();
export type AgentSessionContextUsage = z.infer<typeof agentSessionContextUsageSchema>;

export const agentSessionActivitySchema = z.enum([
  "waiting_for_question",
  "waiting_for_permission",
  "retrying",
  "running",
  "idle",
]);
export type AgentSessionActivity = z.infer<typeof agentSessionActivitySchema>;

export const agentSessionLivePendingApprovalRequestSchema = z
  .object({
    requestId: agentPendingRequestIdSchema,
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
    persistentGrant: projectApprovalGrantSchema.optional(),
    /** A reject also cancels the other pending requests of the same group. */
    rejectGroupId: z.string().trim().min(1).optional(),
  })
  .strict();
export type AgentSessionLivePendingApprovalRequest = z.infer<
  typeof agentSessionLivePendingApprovalRequestSchema
>;

export const agentSessionLivePendingQuestionRequestSchema =
  agentSessionPendingQuestionRequestSchema;
export type AgentSessionLivePendingQuestionRequest = z.infer<
  typeof agentSessionLivePendingQuestionRequestSchema
>;

/** One background task that still runs after or during a reply, such as a dev server. */
export const agentSessionBackgroundTaskSchema = z.strictObject({
  /** An opaque adapter handle, unique in the root session tree. */
  taskId: nonEmptyStringSchema,
  kind: z.enum(["command", "subagent", "task"]),
  /** The command text, the subagent name, or the runtime task description. */
  title: nonEmptyStringSchema,
  /** The task description of a subagent. */
  description: nonEmptyStringSchema.optional(),
  stop: z.discriminatedUnion("allowed", [
    z.strictObject({ allowed: z.literal(true) }),
    z.strictObject({ allowed: z.literal(false), reason: nonEmptyStringSchema }),
  ]),
});
export type AgentSessionBackgroundTask = z.infer<typeof agentSessionBackgroundTaskSchema>;

const agentSessionLiveNoticeSchema = z
  .object({
    messageId: nonEmptyStringSchema,
    message: z.string(),
    timestamp: isoTimestampSchema,
  })
  .strict();

/**
 * The Allow state of one tool call that a policy denied. Only a denial that the user can allow
 * has an entry. `available` is the only state that offers Allow.
 */
export const agentSessionDeniedActionSchema = z
  .object({
    callId: nonEmptyStringSchema,
    state: z.enum(["available", "sending", "allowed"]),
    /** Why the last Allow request or its follow-up turn failed. */
    failure: z.string().min(1).optional(),
  })
  .strict();
export type AgentSessionDeniedAction = z.infer<typeof agentSessionDeniedActionSchema>;

export const agentSessionComposerPredictionSchema = z.strictObject({
  /** An opaque host key of the completed turn that produced the prediction. */
  turnId: nonEmptyStringSchema,
  /** Trimmed plain text. */
  text: nonEmptyStringSchema,
});
export type AgentSessionComposerPrediction = z.infer<typeof agentSessionComposerPredictionSchema>;

export const agentSessionLiveSnapshotSchema = z
  .object({
    ref: agentSessionLiveRefSchema,
    runtimeProfileId: runtimeProfileIdSchema.optional(),
    repositoryScope: agentSessionRepositoryScopeSchema.optional(),
    activity: agentSessionActivitySchema,
    foregroundTurnActive: z.boolean().optional(),
    title: nonEmptyStringSchema,
    startedAt: isoTimestampSchema,
    executionEpisodeId: nonEmptyStringSchema.optional(),
    parentExternalSessionId: nonEmptyStringSchema.optional(),
    pendingApprovals: z.array(agentSessionLivePendingApprovalRequestSchema),
    pendingQuestions: z.array(agentSessionLivePendingQuestionRequestSchema),
    contextUsage: agentSessionContextUsageSchema.nullable(),
    model: agentModelSelectionSchema.optional(),
    /** Null means the runtime cannot identify the model that accepts steers. */
    runningTurnModel: agentModelSelectionSchema.nullish(),
    canUpdateTurnSettings: z.boolean().optional(),
    policyNotice: agentSessionLiveNoticeSchema.optional(),
    approvalPolicyFailure: agentSessionLiveNoticeSchema.optional(),
    /**
     * The failure of the last host launch of this session. The host keeps it in memory while it
     * runs, so a new attachment shows it. The next accepted message clears it.
     */
    launchFailure: agentSessionLiveNoticeSchema.optional(),
    /**
     * The denied tool calls that the user can allow while the session runs. The host keeps them in
     * memory only.
     */
    deniedActions: z.array(agentSessionDeniedActionSchema).optional(),
    /** The goal that the runtime reports. No field: the session has no goal. */
    goal: agentSessionGoalSchema.optional(),
    /**
     * Why `activity` is not current. A failed status read sets it on the kept snapshot, and
     * the next status update clears it. Other updates keep it.
     */
    statusUnavailableReason: nonEmptyStringSchema.optional(),
    /**
     * The running background tasks of this session and of its descendant sessions, oldest first.
     * No field: no task runs.
     */
    backgroundTasks: z.array(agentSessionBackgroundTaskSchema).min(1).optional(),
    /** A background task ended, but its result has not reached the agent yet. */
    backgroundResultPending: z.literal(true).optional(),
    /** Non-blocking notices when saved per-session MCP overrides could not apply on resume or fork. */
    mcpNotices: z.array(sessionMcpNoticeSchema).min(1).optional(),
    /**
     * The predicted next prompt of the user after the last completed turn. The host keeps it in
     * memory only, and the next turn clears it. No field: no prediction.
     */
    composerPrediction: agentSessionComposerPredictionSchema.optional(),
  })
  .strict();
export type AgentSessionLiveSnapshot = z.infer<typeof agentSessionLiveSnapshotSchema>;

export const agentSessionLiveReadResultSchema = z.discriminatedUnion("type", [
  z
    .object({
      type: z.literal("live"),
      session: agentSessionLiveSnapshotSchema,
    })
    .strict(),
  z
    .object({
      type: z.literal("missing"),
      ref: agentSessionLiveRefSchema,
    })
    .strict(),
]);
export type AgentSessionLiveReadResult = z.infer<typeof agentSessionLiveReadResultSchema>;

export const agentSessionLiveScopeSchema = z
  .object({
    runnerId: runnerIdSchema,
    workspaceId: workspaceIdSchema,
    runtimeKind: runtimeKindSchema,
    workingDirectory: nonEmptyStringSchema.optional(),
  })
  .strict();
export type AgentSessionLiveScope = z.infer<typeof agentSessionLiveScopeSchema>;

/**
 * The host numbers live state and transcript changes in publication order. A snapshot with sequence N covers
 * every `snapshot`, `session_upsert`, and `session_removed` envelope and every
 * `task_session_records_updated` `liveSession` up to N. It does not cover transcript content.
 */
const liveStateSequenceSchema = z.number().int().nonnegative();

export const agentSessionLiveSnapshotEnvelopeSchema = z
  .object({
    type: z.literal("snapshot"),
    runnerId: runnerIdSchema,
    workspaceId: workspaceIdSchema,
    sessions: z.array(agentSessionLiveSnapshotSchema),
    /** Every message queue of the checkout, including queues of missing sessions. */
    messageQueues: z.array(agentMessageQueueSnapshotSchema),
    subagentRuns: z.array(liveSubagentRunSchema).optional(),
    sessionOperations: z.array(sessionOperationObservationSchema).optional(),
    submissionAcknowledgements: z.array(submissionAcknowledgementSchema).optional(),
    taskCompletions: z.array(taskCompletionObservationSchema).optional(),
    /** Every auto-resume of a usage-limit stop that the host plans or runs in the repository. */
    usageLimitAutoResumes: z.array(usageLimitAutoResumeSchema).optional(),
    isConnectionSnapshot: z.boolean().optional(),
    /** The transport attaches the epoch of the host that supplied this connection snapshot. */
    hostEpoch: z.string().min(1).optional(),
    /** The transport replaced a baseline after a replay gap or host change. */
    historyReplayGap: z.boolean().optional(),
    sequence: liveStateSequenceSchema.optional(),
  })
  .strict();
export type AgentSessionLiveSnapshotEnvelope = z.infer<
  typeof agentSessionLiveSnapshotEnvelopeSchema
>;

export const agentSessionLiveEnvelopeSchema = z.discriminatedUnion("type", [
  z.strictObject({
    type: z.literal("session_operation_updated"),
    observation: sessionOperationObservationSchema,
    sequence: liveStateSequenceSchema.optional(),
  }),
  z.strictObject({
    type: z.literal("submission_acknowledged"),
    acknowledgement: submissionAcknowledgementSchema,
    sequence: liveStateSequenceSchema.optional(),
  }),
  z.strictObject({
    type: z.literal("task_completion_updated"),
    observation: taskCompletionObservationSchema,
    sequence: liveStateSequenceSchema.optional(),
  }),
  /** Sets the auto-resume of one session. `null` removes it. */
  z.strictObject({
    type: z.literal("usage_limit_auto_resume_updated"),
    ref: agentSessionLiveRefSchema,
    autoResume: usageLimitAutoResumeSchema.nullable(),
    sequence: liveStateSequenceSchema.optional(),
  }),
  z.strictObject({
    type: z.literal("runtime_notice"),
    scope: agentSessionLiveScopeSchema,
    message: nonEmptyStringSchema,
  }),
  runnerWorkspaceRefSchema.extend({
    type: z.literal("subagent_link_changed"),
    subagentId: nonEmptyStringSchema,
    link: subagentLinkSchema.nullable(),
  }),
  runnerWorkspaceRefSchema.extend({
    type: z.literal("subagent_run_changed"),
    ...liveSubagentRunSchema.shape,
  }),
  runnerWorkspaceRefSchema.extend({
    type: z.literal("side_chat_record_changed"),
    id: nonEmptyStringSchema,
    record: sideChatSchema.nullable(),
    sequence: liveStateSequenceSchema.optional(),
  }),
  /**
   * Sets the snooze of one conversation. `null` ends it. `timedWake`: the wake time ended it, so
   * clients mark the row unread.
   */
  runnerWorkspaceRefSchema.extend({
    type: z.literal("session_snooze_changed"),
    chat: agentChatRefSchema,
    snooze: sessionSnoozeSchema.nullable(),
    timedWake: z.literal(true).optional(),
  }),
  taskAgentSessionsSchema
    .extend({
      type: z.literal("task_session_records_updated"),
      runnerId: runnerIdSchema,
      workspaceId: workspaceIdSchema,
      liveSession: agentSessionLiveSnapshotSchema.optional(),
      sequence: liveStateSequenceSchema.optional(),
    })
    .strict(),
  agentSessionLiveSnapshotEnvelopeSchema,
  z
    .object({
      type: z.literal("session_upsert"),
      session: agentSessionLiveSnapshotSchema,
      sequence: liveStateSequenceSchema.optional(),
      provenance: z.enum(["baseline", "live"]).optional(),
    })
    .strict(),
  z
    .object({
      type: z.literal("session_removed"),
      ref: agentSessionLiveRefSchema,
      sequence: liveStateSequenceSchema.optional(),
    })
    .strict(),
  z
    .object({
      type: z.literal("message_queue_updated"),
      sequence: liveStateSequenceSchema.optional(),
      queue: agentMessageQueueSnapshotSchema,
    })
    .strict(),
  z
    .object({
      type: z.literal("transcript_event"),
      event: agentSessionTranscriptEventSchema,
      sequence: liveStateSequenceSchema.optional(),
      provenance: z.enum(["baseline", "live"]).optional(),
    })
    .strict(),
  z
    .object({
      type: z.literal("catalog_invalidated"),
      scope: agentSessionLiveScopeSchema,
    })
    .strict(),
  z
    .object({
      /**
       * The catalog of a folder that a client reads now, without the prompts of the MCP servers that
       * still connect. The answer of the read brings the complete catalog.
       */
      type: z.literal("runtime_catalog_partial"),
      scope: agentSessionLiveScopeSchema.extend({
        workingDirectory: nonEmptyStringSchema,
        runtimeProfileId: runtimeProfileIdSchema,
      }),
      catalog: agentRuntimeCatalogSchema,
    })
    .strict(),
  z
    .object({
      type: z.literal("slash_command_catalog_updated"),
      scope: agentSessionLiveScopeSchema.extend({
        workingDirectory: nonEmptyStringSchema,
      }),
      catalog: slashCommandCatalogSchema,
    })
    .strict(),
  z
    .object({
      type: z.literal("fault"),
      runnerId: runnerIdSchema,
      workspaceId: workspaceIdSchema,
      message: nonEmptyStringSchema,
      operation: nonEmptyStringSchema.optional(),
      ref: agentSessionLiveRefSchema.optional(),
      /**
       * True when the current status of `ref` could not be read. The last snapshot of that
       * session stays, but its status can be out of date until a newer update.
       */
      statusUnavailable: z.literal(true).optional(),
      runtimeOperationFailure: runtimeOperationFailureSchema.optional(),
    })
    .strict(),
]);
export type AgentSessionLiveEnvelope = z.infer<typeof agentSessionLiveEnvelopeSchema>;

export type AgentSessionLiveStateEnvelope = Extract<
  AgentSessionLiveEnvelope,
  {
    type:
      | "snapshot"
      | "session_upsert"
      | "session_removed"
      | "task_session_records_updated"
      | "session_operation_updated"
      | "submission_acknowledged"
      | "task_completion_updated"
      | "message_queue_updated"
      | "usage_limit_auto_resume_updated";
  }
>;

/** Reports whether the envelope carries live state that a later snapshot covers. */
export const isAgentSessionLiveStateEnvelope = (
  envelope: AgentSessionLiveEnvelope,
): envelope is AgentSessionLiveStateEnvelope =>
  envelope.type === "snapshot" ||
  envelope.type === "session_upsert" ||
  envelope.type === "session_removed" ||
  envelope.type === "task_session_records_updated" ||
  envelope.type === "session_operation_updated" ||
  envelope.type === "submission_acknowledged" ||
  envelope.type === "task_completion_updated" ||
  envelope.type === "message_queue_updated" ||
  envelope.type === "usage_limit_auto_resume_updated";

export const agentSessionLiveListInputSchema = runnerWorkspaceRefSchema;
export type AgentSessionLiveListInput = z.infer<typeof agentSessionLiveListInputSchema>;

export const agentSessionLiveRefreshInputSchema = runnerWorkspaceRefSchema;
export type AgentSessionLiveRefreshInput = z.infer<typeof agentSessionLiveRefreshInputSchema>;

export const agentSessionLiveAttachInputSchema = runnerWorkspaceRefSchema;
export type AgentSessionLiveAttachInput = z.infer<typeof agentSessionLiveAttachInputSchema>;

export const agentSessionLiveReadInputSchema = agentSessionLiveRefSchema;
export type AgentSessionLiveReadInput = z.infer<typeof agentSessionLiveReadInputSchema>;

export const agentSessionLiveLoadContextInputSchema = agentSessionLiveRefSchema
  .extend({
    sessionScope: agentSessionScopeSchema.optional(),
  })
  .strict();
export type AgentSessionLiveLoadContextInput = z.infer<
  typeof agentSessionLiveLoadContextInputSchema
> & { handoffModelId?: string | undefined };

export const agentSessionLiveLoadContextResultSchema = agentSessionContextUsageSchema.nullable();
export type AgentSessionLiveLoadContextResult = z.infer<
  typeof agentSessionLiveLoadContextResultSchema
>;

export const agentSessionLiveLoadDiffInputSchema = agentSessionLiveRefSchema
  .extend({ runtimeHistoryAnchor: nonEmptyStringSchema.optional() })
  .strict();
export type AgentSessionLiveLoadDiffInput = z.infer<typeof agentSessionLiveLoadDiffInputSchema>;

export const agentSessionLiveLoadDiffResultSchema = z.array(fileDiffSchema);
export type AgentSessionLiveLoadDiffResult = z.infer<typeof agentSessionLiveLoadDiffResultSchema>;

export const agentSessionLiveReplyApprovalInputSchema = agentSessionLiveRefSchema.extend({
  requestId: agentPendingRequestIdSchema,
  outcome: runtimeApprovalReplyOutcomeSchema,
  message: z.string().optional(),
});
export type AgentSessionLiveReplyApprovalInput = z.infer<
  typeof agentSessionLiveReplyApprovalInputSchema
>;

export const agentSessionLiveReplyQuestionInputSchema = agentSessionLiveRefSchema.extend({
  requestInstanceId: z.string().optional(),
  requestId: agentPendingRequestIdSchema,
  answers: z.array(z.array(z.string())),
  blocking: z.boolean().optional(),
  sessionScope: agentSessionScopeSchema.optional(),
});
export type AgentSessionLiveReplyQuestionInput = z.infer<
  typeof agentSessionLiveReplyQuestionInputSchema
>;

export const agentSessionLiveAllowDeniedActionInputSchema = agentSessionLiveRefSchema
  .extend({ callId: nonEmptyStringSchema })
  .strict();
export type AgentSessionLiveAllowDeniedActionInput = z.infer<
  typeof agentSessionLiveAllowDeniedActionInputSchema
>;
