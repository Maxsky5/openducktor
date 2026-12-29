import { runnerIdSchema } from "./runner-id-schemas";
import { z } from "zod";
import { startupOperationContextSchema } from "./session-startup-context-schemas";
import { agentSessionModelSelectionSchema } from "./session-schemas";
import { sessionMcpServerOverridesSchema } from "./session-mcp-schemas";
import { agentSessionLiveRefSchema } from "./agent-session-schemas";
import { sessionLaunchResultSchema } from "./session-launch-schemas";
import { agentRoleSchema, agentSessionStartModeSchema } from "./agent-workflow-schemas";
import { agentSessionControlSendInputSchema } from "./agent-session-control-schemas";
import { gitTargetBranchSchema } from "./git-schemas";
import { agentSessionGoalObjectiveSchema } from "./agent-session-goal-schemas";
import { workflowIdSchema } from "./workflow-condition-schemas";

/** A launch action of the task workflow. */
export const sessionLaunchActionIdSchema = workflowIdSchema;

export const workflowLaunchDecisionSchema = z.discriminatedUnion("startMode", [
  z
    .object({
      startMode: z.literal("fresh"),
      selectedModel: agentSessionModelSelectionSchema,
      /**
       * The fresh session must start in this directory. The host accepts only the task worktree.
       */
      targetWorkingDirectory: z.string().min(1).optional(),
      mcpServerOverrides: sessionMcpServerOverridesSchema.optional(),
    })
    .strict(),
  z
    .object({
      startMode: z.literal("reuse"),
      sourceSession: agentSessionLiveRefSchema.omit({ runnerId: true, workspaceId: true }),
      // Omit to keep the source speed. Null sets standard speed.
      speed: z.string().min(1).nullable().optional(),
    })
    .strict(),
  z
    .object({
      startMode: z.literal("fork"),
      selectedModel: agentSessionModelSelectionSchema,
      sourceSession: agentSessionLiveRefSchema.omit({ runnerId: true, workspaceId: true }),
      mcpServerOverrides: sessionMcpServerOverridesSchema.optional(),
    })
    .strict(),
]);
/** Clients launch only manual decisions. Only the host creates automatic Autopilot launches. */
export const workflowLaunchRequestSchema = z
  .object({
    runnerId: runnerIdSchema,
    workspaceId: z.string().min(1),
    startup: startupOperationContextSchema.optional(),
    taskId: z.string().min(1),
    policy: z
      .object({
        kind: z.literal("manual"),
        actionId: sessionLaunchActionIdSchema,
        /**
         * The role of the source session. Only the core pull request launch needs it, because any
         * pull request role can run it. The host checks that the source session has this role.
         */
        role: agentRoleSchema.optional(),
        decision: workflowLaunchDecisionSchema,
      })
      .strict(),
    instruction: z.discriminatedUnion("kind", [
      z.object({ kind: z.literal("none") }).strict(),
      z
        .object({
          kind: z.literal("kickoff"),
          text: z.string().optional(),
          feedback: z.string().optional(),
        })
        .strict(),
      z
        .object({
          kind: z.literal("message"),
          parts: agentSessionControlSendInputSchema.shape.parts,
        })
        .strict(),
    ]),
    targetBranch: gitTargetBranchSchema.optional(),
    /**
     * Goal mode. The host sets this goal with the first instruction. Only a launch action that
     * declares `goal` accepts it.
     */
    goal: z.strictObject({ objective: agentSessionGoalObjectiveSchema }).optional(),
    /**
     * A workflow event that the host commits before the feedback reaches the runtime. Only a
     * launch with the `human_feedback` context accepts it.
     */
    beforeStartAction: z
      .object({ eventId: z.string().trim().min(1) })
      .strict()
      .optional(),
  })
  .strict();
export type WorkflowLaunchRequest = z.infer<typeof workflowLaunchRequestSchema>;
export type WorkflowLaunchDecision = z.infer<typeof workflowLaunchDecisionSchema>;
export const workflowLaunchResultSchema = sessionLaunchResultSchema.extend({
  taskId: z.string(),
  role: agentRoleSchema,
  /** The start mode that the host chose. It is absent when the launch ended before that choice. */
  startMode: agentSessionStartModeSchema.optional(),
});
export type WorkflowLaunchResult = z.infer<typeof workflowLaunchResultSchema>;
