import {
  type RuntimeSessionAssociation,
  type CodexEffectivePolicy,
  isWorkflowDesignerSessionScope,
  odtToolNamesForRepositoryScope,
} from "@openducktor/contracts";
import {
  type AgentSessionRuntimePolicy,
  type RuntimeSessionScope,
  type WorkflowRolePolicyResolver,
  withAgentSessionTitle,
} from "@openducktor/core";
import { requireCodexRuntimePolicy } from "./codex-session-policy";

/**
 * Codex runs a `prompt` MCP tool without a prompt when the approval policy is `never`, and an
 * automatic reviewer can approve it. A Workflow designer session sends its approvals to the user.
 */
const codexWorkflowDesignerPolicy = (policy: CodexEffectivePolicy): CodexEffectivePolicy => ({
  ...policy,
  approvalPolicy: policy.approvalPolicy === "never" ? "on-request" : policy.approvalPolicy,
  approvalsReviewer: "user",
  approvalsReviewerApplies: true,
});

// A read-only child cannot ask Codex to retry a command outside its sandbox.
const sessionPolicy = (
  association: RuntimeSessionAssociation,
  policy: CodexEffectivePolicy,
): CodexEffectivePolicy => {
  if (association.kind !== "unbound" && association.subagent) {
    return association.subagent.binding.rolePolicy.readOnly
      ? {
          ...policy,
          sandboxMode: "read-only",
          commandNetworkAccess: false,
          approvalPolicy: "never",
          approvalsReviewerApplies: false,
        }
      : policy;
  }
  return isWorkflowDesignerSessionScope(association) ? codexWorkflowDesignerPolicy(policy) : policy;
};

/**
 * The runtime policy that a session keeps for its turns. A Workflow designer session keeps user
 * review, so each `turn/start` sends it again.
 */
export const codexSessionRuntimePolicy = (
  association: RuntimeSessionAssociation,
  runtimePolicy: AgentSessionRuntimePolicy,
): AgentSessionRuntimePolicy =>
  runtimePolicy.kind === "codex"
    ? { kind: "codex", policy: sessionPolicy(association, runtimePolicy.policy) }
    : runtimePolicy;

/**
 * A Workspace Session keeps the approval and sandbox settings of its native thread. A Workflow
 * designer session does not, because its approval tools must reach the user.
 */
export const codexAssociationPreservesNativeSettings = (
  association: RuntimeSessionAssociation,
): boolean =>
  association.kind === "repository" &&
  !association.subagent &&
  !isWorkflowDesignerSessionScope(association);

type CodexSessionScopePolicyBase = {
  /** Runtime session title. `undefined` keeps the current title. */
  title?: string;
  /** The final policy of the session. A Workflow designer session sends approvals to the user. */
  runtimePolicy: CodexEffectivePolicy;
  /** OpenDucktor MCP tools that the session scope allows. */
  enabledTools: string[];
  /**
   * The session also gets the `openducktor_workflows` server, and each thread request must keep
   * user review.
   */
  workflowDesigner: boolean;
  /** A thread request keeps the approval and sandbox settings of the native thread. */
  preserveNativeSettings: boolean;
};

export type CodexSessionScopePolicy =
  | (CodexSessionScopePolicyBase & {
      kind: "workflow";
      sessionScope: Extract<RuntimeSessionScope, { kind: "workflow" }>;
    })
  | (CodexSessionScopePolicyBase & {
      kind: "repository";
      sessionScope: Extract<RuntimeSessionScope, { kind: "repository" }>;
    });

/**
 * A workflow session enables the tools of the role policy that it keeps from its start.
 * `externalSessionId` is null while a start or fork has no thread yet.
 */
export const resolveCodexSessionScopePolicy = (
  {
    sessionScope,
    runtimePolicy,
  }: {
    sessionScope?: RuntimeSessionScope | null | undefined;
    runtimePolicy?: AgentSessionRuntimePolicy | undefined;
  },
  externalSessionId: string | null,
  action: string,
  resolveWorkflowRolePolicy: WorkflowRolePolicyResolver,
): CodexSessionScopePolicy => {
  if (!sessionScope) {
    throw new Error(`Cannot ${action} without session context.`);
  }
  const effectivePolicy = requireCodexRuntimePolicy(runtimePolicy, action);
  const binding = sessionScope.subagent?.binding;
  const workflowDesigner = !binding && isWorkflowDesignerSessionScope(sessionScope);
  const settings = {
    runtimePolicy: sessionPolicy(sessionScope, effectivePolicy),
    workflowDesigner,
    preserveNativeSettings: codexAssociationPreservesNativeSettings(sessionScope),
  };
  const policy: CodexSessionScopePolicy =
    sessionScope.kind === "repository"
      ? {
          kind: "repository",
          sessionScope,
          ...settings,
          enabledTools: [...(binding?.mcpTools ?? odtToolNamesForRepositoryScope(sessionScope))],
        }
      : {
          kind: "workflow",
          sessionScope,
          ...settings,
          enabledTools: binding
            ? [...binding.mcpTools]
            : [...resolveWorkflowRolePolicy({ ...sessionScope, externalSessionId }).tools],
        };
  return withAgentSessionTitle(policy, sessionScope);
};
