import { z } from "zod";
import { runtimeKindSchema } from "../agent-runtime-schemas";
import { agentSessionWorkflowScopeSchema } from "../agent-session-schemas";
import { runtimeProfileIdSchema } from "../runtime-profile-schemas";
import { runnerWorkspaceRefSchema, workspaceIdSchema } from "../workspace-id-schemas";
import { workflowRolePolicySchema } from "../subagent-policy-schemas";
import { agentSessionAuthorizedRootSchema } from "./live-operation-schemas";
import { voidOperationResultSchema, type RunnerLinkOperationSchema } from "./runner-operation-base";

// The role policies that the live sessions of a runner keep, and the server data that the live
// sessions of a runner read. The server decides each role policy, and a start, fork, or resume
// sends it. The runner keeps it for the runtime adapters, which read it synchronously.

const nonEmptyStringSchema = z.string().trim().min(1);

/** A live workflow session. `externalSessionId` is null while a start has no runtime identity. */
export const workflowRolePolicyScopeSchema = z.strictObject({
  workspaceId: workspaceIdSchema,
  taskId: agentSessionWorkflowScopeSchema.shape.taskId,
  role: agentSessionWorkflowScopeSchema.shape.role,
  externalSessionId: nonEmptyStringSchema.nullable(),
});

/**
 * The role policy of a saved session, or the validation error that its task workflow gives.
 * `readOnlyRejection` is the reply text of a rejected approval of the role, when the read asks for it.
 */
export const sessionRolePolicyReadSchema = z.discriminatedUnion("status", [
  z.strictObject({
    status: z.literal("bound"),
    policy: workflowRolePolicySchema,
    readOnlyRejection: z.string().nullable(),
  }),
  z.strictObject({ status: z.literal("rejected"), field: z.string(), message: z.string() }),
]);
export type SessionRolePolicyRead = z.infer<typeof sessionRolePolicyReadSchema>;

export const ROLE_POLICY_OPERATIONS = {
  "rolePolicy.resolve": {
    input: z.strictObject({ scope: workflowRolePolicyScopeSchema }),
    result: workflowRolePolicySchema,
    access: "read",
  },
} satisfies Record<string, RunnerLinkOperationSchema>;

export const SESSION_SERVER_REQUESTS = {
  "session.rootsRead": {
    input: z.strictObject({ scope: runnerWorkspaceRefSchema }),
    result: z.array(agentSessionAuthorizedRootSchema),
  },
  /**
   * The role policies of saved workflow sessions, in input order. With `includeRejection`, each
   * bound session has the read-only rejection text of the current task workflow and prompt settings.
   */
  "session.policyRead": {
    input: z.strictObject({
      workspaceId: workspaceIdSchema,
      sessions: z.array(workflowRolePolicyScopeSchema.omit({ workspaceId: true })),
      includeRejection: z.boolean(),
    }),
    result: z.strictObject({ sessions: z.array(sessionRolePolicyReadSchema) }),
  },
  /** The runtime profile of a saved session. */
  "session.profileRead": {
    input: z.strictObject({
      runtimeKind: runtimeKindSchema,
      externalSessionId: nonEmptyStringSchema,
      workingDirectory: z.string().optional(),
    }),
    result: runtimeProfileIdSchema.nullable(),
  },
  /**
   * Holds a process start in a workspace that no lifecycle action holds. The server sends
   * `admitted` when it counts the start. The start counts until the runner cancels the call or the
   * link closes.
   */
  "admission.processStartHold": {
    input: z.strictObject({ workspaceId: workspaceIdSchema }),
    result: voidOperationResultSchema,
    event: z.discriminatedUnion("type", [z.strictObject({ type: z.literal("admitted") })]),
    cancellable: true,
  },
  /**
   * Checks that a workspace admits a process start, with the rule of `admission.processStartHold`,
   * and counts no start. Input to a running process, such as a terminal write, uses it.
   */
  "admission.processStartCheck": {
    input: z.strictObject({ workspaceId: workspaceIdSchema }),
    result: voidOperationResultSchema,
  },
} satisfies Record<string, RunnerLinkOperationSchema>;
