import { runnerIdSchema } from "./runner-id-schemas";
import { workspaceIdSchema } from "./workspace-id-schemas";
import { z } from "zod";
import { startupOperationContextSchema } from "./session-startup-context-schemas";
import { startupOperationSnapshotSchema } from "./session-startup-schemas";
import { agentSessionControlSummarySchema } from "./agent-session-summary-schemas";
import { runtimeKindSchema } from "./agent-runtime-schemas";
import { matchesSessionRuntimeProfile, runtimeProfileIdSchema } from "./runtime-profile-schemas";
import {
  type AgentSessionTranscriptEvent,
  type AcceptedAgentUserMessage,
  acceptedAgentUserMessageSchema,
} from "./agent-session-event-schemas";
import {
  agentModelSelectionSchema,
  agentSessionLiveRefSchema,
  agentSessionForkPointSchema,
  agentSessionRepositoryScopeSchema,
  agentSessionScopeSchema,
  agentSessionWorkflowScopeSchema,
} from "./agent-session-schemas";
import { skillDescriptorSchema } from "./skill-schemas";
import { GOAL_SLASH_COMMAND, slashCommandDescriptorSchema } from "./slash-command-schemas";
import { subagentDescriptorSchema } from "./subagent-schemas";
import { WORKSPACE_SESSION_MANUAL_TITLE_LIMIT } from "./workspace-session-limits";
import { agentSessionRecordSchema } from "./session-schemas";
import type { NativeHandoffInput } from "./agent-chat-handoff-schemas";

export {
  agentSessionControlSummarySchema,
  type AgentSessionControlSummary,
} from "./agent-session-summary-schemas";

const nonEmptyStringSchema = z.string().trim().min(1);

const agentSessionControlWorkingDirectoryFields = {
  runnerId: runnerIdSchema,
  workspaceId: workspaceIdSchema,
  runtimeKind: runtimeKindSchema,
  workingDirectory: nonEmptyStringSchema,
};

const fileReferenceSchema = z
  .object({
    id: nonEmptyStringSchema,
    path: nonEmptyStringSchema,
    name: nonEmptyStringSchema,
    kind: z.enum(["directory", "css", "code", "image", "video", "default"]),
  })
  .strict();

const attachmentReferenceSchema = z
  .object({
    id: nonEmptyStringSchema,
    path: nonEmptyStringSchema,
    name: nonEmptyStringSchema,
    kind: z.enum(["image", "audio", "video", "pdf"]),
    mime: nonEmptyStringSchema.optional(),
  })
  .strict();

export const agentSessionUserMessagePartSchema = z.discriminatedUnion("kind", [
  z.object({ kind: z.literal("text"), text: z.string() }).strict(),
  z
    .object({
      kind: z.literal("slash_command"),
      command: slashCommandDescriptorSchema.strict(),
    })
    .strict(),
  z
    .object({
      kind: z.literal("file_reference"),
      file: fileReferenceSchema,
    })
    .strict(),
  z
    .object({
      kind: z.literal("skill_mention"),
      skill: skillDescriptorSchema,
    })
    .strict(),
  z
    .object({
      kind: z.literal("subagent_reference"),
      subagent: subagentDescriptorSchema,
    })
    .strict(),
  z
    .object({
      kind: z.literal("attachment"),
      attachment: attachmentReferenceSchema,
    })
    .strict(),
]);
export type AgentSessionUserMessagePart = z.infer<typeof agentSessionUserMessagePartSchema>;

/** The parts of a `/goal <argument>` message. */
export const goalCommandParts = (argument: string): AgentSessionUserMessagePart[] => [
  { kind: "slash_command", command: { ...GOAL_SLASH_COMMAND, hints: [] } },
  { kind: "text", text: ` ${argument}` },
];

export const agentSessionControlStartInputSchema = z
  .object({
    ...agentSessionControlWorkingDirectoryFields,
    runtimeProfileId: runtimeProfileIdSchema.optional(),
    sessionScope: agentSessionScopeSchema,
    systemPrompt: z.string(),
    model: agentModelSelectionSchema.optional(),
    startup: startupOperationContextSchema.optional(),
  })
  .strict();
export type AgentSessionControlStartInput = z.infer<typeof agentSessionControlStartInputSchema>;

export const agentRepositorySessionStartInputSchema = agentSessionControlStartInputSchema.extend({
  sessionScope: agentSessionRepositoryScopeSchema,
});
export type AgentRepositorySessionStartInput = z.infer<
  typeof agentRepositorySessionStartInputSchema
>;

export const agentWorkflowSessionStartInputSchema = z
  .object({
    runnerId: runnerIdSchema,
    workspaceId: workspaceIdSchema,
    runtimeKind: runtimeKindSchema,
    runtimeProfileId: runtimeProfileIdSchema.optional(),
    sessionScope: agentSessionWorkflowScopeSchema,
    systemPrompt: z.string(),
    model: agentModelSelectionSchema,
    targetWorkingDirectory: nonEmptyStringSchema.optional(),
    startup: startupOperationContextSchema.optional(),
  })
  .strict()
  .superRefine((input, context) => {
    if (input.model.runtimeKind && input.model.runtimeKind !== input.runtimeKind) {
      context.addIssue({
        code: "custom",
        path: ["model", "runtimeKind"],
        message: "Selected model runtimeKind must match the workflow session runtimeKind.",
      });
    }
    if (
      (!input.model.runtimeKind || input.model.runtimeKind === input.runtimeKind) &&
      !matchesSessionRuntimeProfile(
        input.runtimeKind,
        input.runtimeProfileId,
        input.model.runtimeProfileId,
      )
    ) {
      context.addIssue({
        code: "custom",
        path: ["model", "runtimeProfileId"],
        message:
          "Selected model runtimeProfileId must match the workflow session runtimeProfileId.",
      });
    }
  });
export type AgentWorkflowSessionStartInput = z.infer<typeof agentWorkflowSessionStartInputSchema>;

export const agentSessionResumeModeSchema = z.enum(["reattach", "continue_interrupted_turn"]);
export type AgentSessionResumeMode = z.infer<typeof agentSessionResumeModeSchema>;

export const agentSessionControlResumeInputSchema = agentSessionLiveRefSchema
  .extend({
    sessionScope: agentSessionScopeSchema,
    resumeMode: agentSessionResumeModeSchema,
    model: agentModelSelectionSchema.optional(),
    systemPrompt: z.string().optional(),
  })
  .strict();
export type AgentSessionControlResumeInput = z.infer<typeof agentSessionControlResumeInputSchema>;

/** Public intent. The host prepares native context and model settings. */
export const agentSessionResumeIntentSchema = agentSessionLiveRefSchema
  .extend({
    sessionScope: agentSessionScopeSchema,
    resumeMode: agentSessionResumeModeSchema,
    startup: startupOperationContextSchema.optional(),
  })
  .strict();
export type AgentSessionResumeIntent = z.infer<typeof agentSessionResumeIntentSchema>;

export const agentWorkflowSessionForkInputSchema = agentSessionLiveRefSchema
  .extend({
    sessionScope: agentSessionWorkflowScopeSchema,
    forkPoint: agentSessionForkPointSchema,
    startup: startupOperationContextSchema.optional(),
  })
  .strict();
export type AgentWorkflowSessionForkInput = z.infer<typeof agentWorkflowSessionForkInputSchema>;

export const agentSessionControlForkInputSchema = z
  .object({
    ...agentSessionControlWorkingDirectoryFields,
    runtimeProfileId: runtimeProfileIdSchema.optional(),
    sessionScope: agentSessionScopeSchema,
    systemPrompt: z.string(),
    model: agentModelSelectionSchema.optional(),
    parentExternalSessionId: nonEmptyStringSchema,
    sourceWorkingDirectory: nonEmptyStringSchema.optional(),
    forkPoint: agentSessionForkPointSchema.optional(),
    runtimeHistoryAnchor: nonEmptyStringSchema.optional(),
    startup: startupOperationContextSchema.optional(),
  })
  .strict()
  .refine((input) => input.forkPoint === undefined || input.runtimeHistoryAnchor === undefined, {
    path: ["forkPoint"],
    message: "Choose either a completed reply or a runtime history anchor for the fork.",
  });
export type AgentSessionControlForkInput = z.infer<typeof agentSessionControlForkInputSchema>;

/** Rejects a message that combines a slash command with attachments. */
export const refineAgentSessionUserMessageParts = (
  { parts }: { parts: ReadonlyArray<AgentSessionUserMessagePart> },
  ctx: z.RefinementCtx,
): void => {
  const hasAttachment = parts.some((part) => part.kind === "attachment");
  const hasSlashCommand = parts.some((part) => part.kind === "slash_command");
  if (hasAttachment && hasSlashCommand) {
    ctx.addIssue({
      code: "custom",
      path: ["parts"],
      message: "Slash commands and attachments cannot be combined in one message.",
    });
  }
};

/**
 * How a runtime receives a user message. `new_turn` starts a turn and fails while native work
 * runs. `steer` joins the running turn, or starts a turn when the session is idle.
 */
export const agentUserMessageDeliverySchema = z.enum(["new_turn", "steer"]);
export type AgentUserMessageDelivery = z.infer<typeof agentUserMessageDeliverySchema>;

export const agentSessionMessageContentFields = {
  parts: z.array(agentSessionUserMessagePartSchema).min(1),
  resolvedQuestionRequestIds: z.array(nonEmptyStringSchema).optional(),
  systemPrompt: z.string().optional(),
};

export const agentSessionControlSendInputSchema = agentSessionLiveRefSchema
  .extend({
    sessionScope: agentSessionScopeSchema,
    ...agentSessionMessageContentFields,
    delivery: agentUserMessageDeliverySchema,
    /** Correlates the accepted message with its queue submission. */
    submissionId: nonEmptyStringSchema.optional(),
  })
  .strict()
  .superRefine(refineAgentSessionUserMessageParts);
export type AgentSessionControlSendInput = z.infer<typeof agentSessionControlSendInputSchema> & {
  handoff?: NativeHandoffInput | undefined;
};

export const agentSessionModelSettingsSchema = z
  .object({
    providerId: z.string(),
    modelId: z.string(),
    variant: z.string().optional(),
    profileId: z.string().optional(),
    speed: z.string().min(1).optional(),
  })
  .strict();
export type AgentSessionModelSettings = z.infer<typeof agentSessionModelSettingsSchema>;

export const agentSessionControlUpdateModelInputSchema = agentSessionLiveRefSchema
  .extend({
    sessionScope: agentSessionScopeSchema,
    model: agentSessionModelSettingsSchema.nullable(),
  })
  .strict()
  .refine((input) => input.model?.profileId === undefined || input.runtimeKind === "opencode", {
    message: "Only OpenCode supports changing the agent of an existing session.",
    path: ["model", "profileId"],
  });
export type AgentSessionControlUpdateModelInput = z.infer<
  typeof agentSessionControlUpdateModelInputSchema
>;

const agentSessionControlUpdateTitleInputSchema = agentSessionLiveRefSchema
  .extend({
    title: nonEmptyStringSchema.max(WORKSPACE_SESSION_MANUAL_TITLE_LIMIT),
  })
  .strict();
export type AgentSessionControlUpdateTitleInput = z.infer<
  typeof agentSessionControlUpdateTitleInputSchema
>;

export const agentSessionControlStopInputSchema = agentSessionLiveRefSchema;
export type AgentSessionControlStopInput = z.infer<typeof agentSessionControlStopInputSchema>;

/** Stops one background task of the session tree of `externalSessionId`. */
export const agentSessionBackgroundTaskStopInputSchema = agentSessionLiveRefSchema
  .extend({ taskId: nonEmptyStringSchema })
  .strict();
export type AgentSessionBackgroundTaskStopInput = z.infer<
  typeof agentSessionBackgroundTaskStopInputSchema
>;

/** Cancels the auto-resume of one usage-limit stop. A later stop is eligible again. */
export const agentSessionUsageLimitAutoResumeCancelInputSchema = agentSessionLiveRefSchema
  .extend({
    sessionScope: agentSessionScopeSchema,
    stopId: z.string().trim().min(1),
  })
  .strict();
export type AgentSessionUsageLimitAutoResumeCancelInput = z.infer<
  typeof agentSessionUsageLimitAutoResumeCancelInputSchema
>;

const agentSessionGoalControlActionValues = ["pause", "resume", "clear"] as const;
export const agentSessionGoalControlActionSchema = z.enum(agentSessionGoalControlActionValues);
export type AgentSessionGoalControlAction = z.infer<typeof agentSessionGoalControlActionSchema>;

/** A goal row action. The runtime owns the goal, so the result carries no goal state. */
export const agentSessionGoalControlInputSchema = agentSessionLiveRefSchema
  .extend({
    sessionScope: agentSessionScopeSchema,
    action: agentSessionGoalControlActionSchema,
  })
  .strict();
export type AgentSessionGoalControlInput = z.infer<typeof agentSessionGoalControlInputSchema>;

export const agentSessionControlReleaseInputSchema = agentSessionLiveRefSchema;
export type AgentSessionControlReleaseInput = z.infer<typeof agentSessionControlReleaseInputSchema>;

export const agentWorkflowSessionForkResultSchema = z.strictObject({
  record: agentSessionRecordSchema,
  runtimeSession: agentSessionControlSummarySchema,
  syncWarning: nonEmptyStringSchema.optional(),
  startupProgress: startupOperationSnapshotSchema.optional(),
});
export type AgentWorkflowSessionForkResult = z.infer<typeof agentWorkflowSessionForkResultSchema>;

/**
 * True for a user message that the runtime admitted. Only an accepted message starts a turn, counts
 * as session activity, or confirms a sent message. A `pending` message does none of these.
 */
export const isAcceptedUserMessage = (
  event: AgentSessionTranscriptEvent,
): event is Extract<AgentSessionTranscriptEvent, { type: "user_message" }> &
  AcceptedAgentUserMessage => event.type === "user_message" && event.state !== "pending";
export const acceptedAgentCommandSchema = z.strictObject({
  type: z.literal("command_accepted"),
  commandName: nonEmptyStringSchema,
  inputId: nonEmptyStringSchema.optional(),
});
export const acceptedAgentInputSchema = z.discriminatedUnion("type", [
  acceptedAgentUserMessageSchema,
  acceptedAgentCommandSchema,
]);
export type AcceptedAgentInput = z.infer<typeof acceptedAgentInputSchema>;

export const agentSessionStartupResultSchema = agentSessionControlSummarySchema.extend({
  startupProgress: startupOperationSnapshotSchema.optional(),
});
export type AgentSessionStartupResult = z.infer<typeof agentSessionStartupResultSchema>;
