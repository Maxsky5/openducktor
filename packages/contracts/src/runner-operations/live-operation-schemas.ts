import { agentChatRefSchema } from "../agent-chat-handoff-schemas";
import { z } from "zod";
import { runtimeProfileIdSchema } from "../runtime-profile-schemas";
import { runtimeKindSchema } from "../agent-runtime-schemas";
import { runnerIdSchema } from "../runner-id-schemas";
import { runnerWorkspaceRefSchema, workspaceIdSchema } from "../workspace-id-schemas";
import {
  agentSessionLiveRefSchema,
  agentSessionForkPointSchema,
  agentSessionRepositoryScopeSchema,
  agentSessionWorkflowScopeSchema,
} from "../agent-session-schemas";
import { builtinWorkspaceSessionRoleIdSchema } from "../workspace-session-builtin-roles";
import {
  subagentActivationSchema,
  subagentBindingSchema,
  subagentLaunchSchema,
  workflowRolePolicySchema,
} from "../subagent-policy-schemas";
export { workflowRolePolicySchema } from "../subagent-policy-schemas";
import {
  acceptedAgentInputSchema,
  agentSessionBackgroundTaskStopInputSchema,
  agentSessionControlForkInputSchema,
  agentSessionControlResumeInputSchema,
  agentSessionControlSendInputSchema,
  agentSessionControlStartInputSchema,
  agentSessionControlSummarySchema,
  agentSessionControlUpdateModelInputSchema,
} from "../agent-session-control-schemas";
import {
  agentSessionContextUsageSchema,
  agentSessionLiveAllowDeniedActionInputSchema,
  agentSessionLiveLoadContextInputSchema,
  agentSessionLiveLoadDiffInputSchema,
  agentSessionLiveReadResultSchema,
  agentSessionLiveReplyQuestionInputSchema,
  agentSessionLiveSnapshotEnvelopeSchema,
  agentSessionLiveSnapshotSchema,
} from "../agent-session-live-schemas";
import { fileDiffSchema } from "../git-schemas";
import { startupPreparedHandoffSchema } from "../session-startup-schemas";
import {
  sessionOperationObservationSchema,
  submissionAcknowledgementSchema,
  taskCompletionObservationSchema,
} from "../workflow-operation-schemas";
import { taskAgentSessionsSchema } from "../session-schemas";
import { sessionMcpLaunchPlanSchema, sessionMcpNoticeSchema } from "../session-mcp-schemas";
import { voidOperationResultSchema, type RunnerLinkOperationSchema } from "./runner-operation-base";

// The operations of the live sessions of a runner: `AgentSessionLiveStateService` methods that the
// server calls. A control carries no closure. The server keeps its work start checks and gets the
// native progress of the control as operation events.

const nonEmptyStringSchema = z.string().trim().min(1);

/** The session scope that the host gives a runtime, with the built-in role of a chat. */
export const runtimeSessionScopeSchema = z.discriminatedUnion("kind", [
  agentSessionWorkflowScopeSchema.extend({ subagent: subagentActivationSchema.optional() }),
  agentSessionRepositoryScopeSchema.extend({
    subagent: subagentActivationSchema.optional(),
    builtinRole: builtinWorkspaceSessionRoleIdSchema.optional(),
  }),
]);

const sideChat = z.strictObject({ id: z.uuid(), parent: agentChatRefSchema }).optional();
/** A session that a task or a workspace session owns. */
export const agentSessionAuthorizedRootSchema = agentSessionLiveRefSchema.extend({
  sessionScope: runtimeSessionScopeSchema,
});

/** The events that a live control reports before its result. */
export const liveOperationEventTypeSchema = z.enum([
  "work_issued",
  "work_accepted",
  "message_sent",
  "startup",
]);
export type LiveOperationEventType = z.infer<typeof liveOperationEventTypeSchema>;

export const liveOperationEventSchema = z.discriminatedUnion("type", [
  z.strictObject({ type: z.literal("work_issued") }),
  z.strictObject({ type: z.literal("work_accepted") }),
  z.strictObject({ type: z.literal("message_sent") }),
  /** The startup of the session now waits for this runtime. */
  z.strictObject({ type: z.literal("startup"), preparationRuntimeId: nonEmptyStringSchema }),
]);
export type LiveOperationEvent = z.infer<typeof liveOperationEventSchema>;

/**
 * The role policy that a start, fork, or resume of a workflow session binds to its session on the
 * runner. A failed resume gets its previous policy back. Null keeps the policy that the session
 * has, as for a session of a repository.
 */
const rolePolicyFields = { rolePolicy: workflowRolePolicySchema.nullable() };

/** A work start check of the server. A revoked check fails the control on the runner. */
export const liveWorkStartGuardSchema = z.strictObject({
  guardId: nonEmptyStringSchema.nullable(),
});

/** The types of the events that the server asks for. The runner sends only these events. */
const liveEventFields = {
  events: z.array(liveOperationEventTypeSchema),
};

const workStartFields = { ...liveEventFields, workStart: liveWorkStartGuardSchema };

const scopeInput = z.strictObject({ scope: runnerWorkspaceRefSchema });
const refInput = z.strictObject({ ref: agentSessionLiveRefSchema });
const eventRefInput = z.strictObject({ ref: agentSessionLiveRefSchema, ...liveEventFields });

/**
 * The session MCP overrides that a launch applies, which the server resolved on the runner, and
 * the notices of saved overrides that could not apply.
 */
const mcpLaunchFields = {
  mcpPlan: sessionMcpLaunchPlanSchema.optional(),
  preLaunchMcpNotices: z.array(sessionMcpNoticeSchema).optional(),
};

// Inputs of the runtime controls. The server already checked them, so they drop fields that the
// control does not read.
const startInputSchema = z.object({
  ...agentSessionControlStartInputSchema.shape,
  delegation: subagentLaunchSchema.optional(),
  sessionScope: runtimeSessionScopeSchema,
  ...mcpLaunchFields,
});
const forkInputSchema = agentSessionControlForkInputSchema
  .safeExtend({
    /**
     * Codex, OpenCode and Claude require this accepted user message in the current snapshot.
     * Antigravity uses the last item of a completed turn to resolve an exact native cursor.
     */
    activeForkMessageId: nonEmptyStringSchema.optional(),
    sessionScope: runtimeSessionScopeSchema,
    ...mcpLaunchFields,
  })
  .strip()
  .refine(
    (input) => !input.activeForkMessageId || (!input.forkPoint && !input.runtimeHistoryAnchor),
    {
      path: ["activeForkMessageId"],
      message: "Choose only one target for the fork.",
    },
  );
const resumeInputSchema = z.object({
  ...agentSessionControlResumeInputSchema.shape,
  delegation: subagentActivationSchema.optional(),
  sessionScope: runtimeSessionScopeSchema,
  ...mcpLaunchFields,
});
const { resumeMode: _resumeMode, ...continueInputFields } = resumeInputSchema.shape;
const sendInputSchema = z.object({
  ...agentSessionControlSendInputSchema.shape,
  notice: z.literal(true).optional(),
  sessionScope: runtimeSessionScopeSchema,
  handoff: z
    .object({ admissionId: nonEmptyStringSchema, historyPrefix: z.string().nullable() })
    .optional(),
});
const goalCommandSchema = z.discriminatedUnion("kind", [
  z.object({ kind: z.literal("set"), objective: z.string() }),
  z.object({ kind: z.literal("pause") }),
  z.object({ kind: z.literal("resume") }),
  z.object({ kind: z.literal("clear") }),
]);
const goalInputSchema = z.object({
  ...agentSessionLiveRefSchema.shape,
  sessionScope: runtimeSessionScopeSchema,
  command: goalCommandSchema,
  systemPrompt: z.string().optional(),
  submissionId: nonEmptyStringSchema.optional(),
});
const updateModelInputSchema = z.object({
  ...agentSessionControlUpdateModelInputSchema.shape,
  sessionScope: runtimeSessionScopeSchema,
  systemPrompt: z.string().optional(),
});
const replyQuestionInputSchema = z.object({
  ...agentSessionLiveReplyQuestionInputSchema.shape,
  sessionScope: runtimeSessionScopeSchema.optional(),
});
const loadContextInputSchema = z.object({
  ...agentSessionLiveLoadContextInputSchema.shape,
  sessionScope: runtimeSessionScopeSchema.optional(),
  handoffModelId: z.string().optional(),
});
const sendGuardSchema = z.strictObject({ guardId: nonEmptyStringSchema.nullable() });

const sequenceSchema = z.number().int().nonnegative().optional();
const operationEnvelopeSchema = z.discriminatedUnion("type", [
  z.strictObject({
    type: z.literal("session_operation_updated"),
    observation: sessionOperationObservationSchema,
    sequence: sequenceSchema,
  }),
  z.strictObject({
    type: z.literal("submission_acknowledged"),
    acknowledgement: submissionAcknowledgementSchema,
    sequence: sequenceSchema,
  }),
  z.strictObject({
    type: z.literal("task_completion_updated"),
    observation: taskCompletionObservationSchema,
    sequence: sequenceSchema,
  }),
]);

export const LIVE_OPERATIONS = {
  // Reads.
  /** The current snapshot of a workspace. The first call restores its sessions. */
  "live.attach": {
    input: scopeInput,
    result: agentSessionLiveSnapshotEnvelopeSchema,
    access: "read",
  },
  "live.list": {
    input: scopeInput,
    result: z.array(agentSessionLiveSnapshotSchema),
    access: "read",
  },
  "live.read": {
    input: z.strictObject({ ref: agentSessionLiveRefSchema, ...liveEventFields }),
    result: agentSessionLiveReadResultSchema,
    event: liveOperationEventSchema,
    access: "read",
  },
  "live.loadContext": {
    input: z.strictObject({ input: loadContextInputSchema }),
    result: agentSessionContextUsageSchema.nullable(),
    access: "read",
  },
  /**
   * Selects the fork target of a side chat. `live.forkSession` creates the session. Null selects
   * bounded context transfer. A whole-session fork has no target fields.
   */
  "live.sideChatFork": {
    input: z.strictObject({
      input: agentSessionAuthorizedRootSchema.extend({
        runtimeProfileId: runtimeProfileIdSchema,
        active: z.boolean(),
        lastCompleted: agentSessionForkPointSchema.optional(),
        completedTurnEndId: nonEmptyStringSchema.optional(),
        acceptedMessageId: nonEmptyStringSchema,
      }),
    }),
    // Declare both fields in each branch so readWire cannot drop a conflicting target.
    result: z
      .union([
        z.strictObject({
          forkPoint: agentSessionForkPointSchema.optional(),
          activeForkMessageId: z.never().optional(),
        }),
        z.strictObject({
          forkPoint: z.never().optional(),
          activeForkMessageId: nonEmptyStringSchema,
        }),
      ])
      .nullable(),
    access: "read",
  },
  "live.loadSessionDiff": {
    input: z.strictObject({ input: z.object(agentSessionLiveLoadDiffInputSchema.shape) }),
    result: z.array(fileDiffSchema),
    access: "read",
  },
  /** The sessions that started on the runner and have no saved record yet. */
  "live.readStartedRoots": {
    input: scopeInput,
    result: z.array(agentSessionAuthorizedRootSchema.extend({ sideChat })),
    access: "read",
  },
  "live.readScheduledAutoResume": {
    input: refInput,
    result: z.strictObject({ scheduled: z.boolean() }),
    access: "read",
  },
  "live.resolveSessionProfileId": {
    input: z.strictObject({
      ref: z.strictObject({
        runnerId: runnerIdSchema,
        workspaceId: workspaceIdSchema,
        runtimeKind: runtimeKindSchema,
        externalSessionId: nonEmptyStringSchema,
        workingDirectory: z.string().optional(),
      }),
    }),
    result: runtimeProfileIdSchema.nullable(),
    access: "read",
  },
  "live.finalizeStartupPreparation": {
    input: z.strictObject({
      ref: agentSessionLiveRefSchema,
      expectedRuntimeId: nonEmptyStringSchema.nullable(),
      ...liveEventFields,
    }),
    result: startupPreparedHandoffSchema,
    event: liveOperationEventSchema,
  },
  // Publications.
  "live.publishOperation": {
    input: z.strictObject({ envelope: operationEnvelopeSchema }),
    result: voidOperationResultSchema,
  },
  "live.retainOperation": {
    input: z.strictObject({ observation: sessionOperationObservationSchema }),
    result: voidOperationResultSchema,
  },
  /** Publishes the saved session records of a task with the live session of `ref`. */
  "live.sessionRecordsUpdate": {
    input: z.strictObject({
      ref: agentSessionLiveRefSchema,
      records: taskAgentSessionsSchema.extend({ workspaceId: workspaceIdSchema }),
      ...liveEventFields,
    }),
    result: voidOperationResultSchema,
    event: liveOperationEventSchema,
  },
  "live.reportLaunchFailure": {
    input: z.strictObject({
      ref: agentSessionLiveRefSchema,
      message: z.string(),
      ...liveEventFields,
    }),
    result: z.string().nullable(),
    event: liveOperationEventSchema,
  },
  "live.holdWorkflowLaunch": {
    input: z.strictObject({ ref: agentSessionLiveRefSchema, held: z.boolean() }),
    result: voidOperationResultSchema,
  },
  "live.refresh": { input: scopeInput, result: voidOperationResultSchema, access: "read" },
  "live.updateSessionTitle": {
    input: z.strictObject({
      input: z.object({ ...agentSessionLiveRefSchema.shape, title: nonEmptyStringSchema }),
      ...liveEventFields,
    }),
    result: z.discriminatedUnion("status", [
      z.strictObject({ status: z.literal("renamed") }),
      z.strictObject({ status: z.literal("not_attached") }),
    ]),
    event: liveOperationEventSchema,
  },
  // Controls.
  "live.startSession": {
    input: z.strictObject({
      input: startInputSchema,
      sideChat,
      ...workStartFields,
      ...rolePolicyFields,
    }),
    result: agentSessionControlSummarySchema.extend({
      delegation: subagentBindingSchema.optional(),
    }),
    event: liveOperationEventSchema,
  },
  "live.forkSession": {
    input: z.strictObject({
      input: forkInputSchema,
      sideChat,
      ...workStartFields,
      ...rolePolicyFields,
    }),
    result: agentSessionControlSummarySchema,
    event: liveOperationEventSchema,
  },
  "live.resumeSession": {
    input: z.strictObject({ input: resumeInputSchema, ...workStartFields, ...rolePolicyFields }),
    result: agentSessionControlSummarySchema,
    event: liveOperationEventSchema,
  },
  "live.continueInterruptedTurn": {
    input: z.strictObject({ input: z.object(continueInputFields), ...workStartFields }),
    result: agentSessionControlSummarySchema,
    event: liveOperationEventSchema,
  },
  "live.sendUserMessage": {
    input: z.strictObject({ input: sendInputSchema, send: sendGuardSchema, ...workStartFields }),
    result: acceptedAgentInputSchema,
    event: liveOperationEventSchema,
  },
  "live.controlGoal": {
    input: z.strictObject({ input: goalInputSchema, send: sendGuardSchema, ...workStartFields }),
    result: acceptedAgentInputSchema,
    event: liveOperationEventSchema,
  },
  "live.updateSessionModel": {
    input: z.strictObject({
      input: updateModelInputSchema,
      restoreSavedModel: z.literal(true).optional(),
      ...workStartFields,
    }),
    result: voidOperationResultSchema,
    event: liveOperationEventSchema,
  },
  "live.stopSession": {
    input: eventRefInput,
    result: voidOperationResultSchema,
    event: liveOperationEventSchema,
  },
  "live.releaseSession": {
    input: eventRefInput,
    result: voidOperationResultSchema,
    event: liveOperationEventSchema,
  },
  "live.stopBackgroundTask": {
    input: z.strictObject({
      input: z.object(agentSessionBackgroundTaskStopInputSchema.shape),
      ...liveEventFields,
    }),
    result: voidOperationResultSchema,
    event: liveOperationEventSchema,
  },
  "live.replyQuestion": {
    input: z.strictObject({ input: replyQuestionInputSchema, ...liveEventFields }),
    result: voidOperationResultSchema,
    event: liveOperationEventSchema,
  },
  "live.allowDeniedAction": {
    input: z.strictObject({
      input: z.object(agentSessionLiveAllowDeniedActionInputSchema.shape),
      ...liveEventFields,
    }),
    result: voidOperationResultSchema,
    event: liveOperationEventSchema,
  },
  /** Fails the work start checks that the server revoked, such as the checks of a stopped session. */
  "live.revokeWorkStarts": {
    input: z.strictObject({
      guards: z.array(z.strictObject({ guardId: nonEmptyStringSchema, message: z.string() })),
    }),
    result: voidOperationResultSchema,
  },
} satisfies Record<string, RunnerLinkOperationSchema>;
