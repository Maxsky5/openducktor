import {
  type RuntimeSessionAssociation,
  type CodexEffectivePolicy,
  isWorkflowDesignerSessionScope,
  ODT_MCP_TOOL_NAMES,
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

/**
 * The runtime policy that a session keeps for its turns. A Workflow designer session keeps user
 * review, so each `turn/start` sends it again.
 */
export const codexSessionRuntimePolicy = (
  association: RuntimeSessionAssociation,
  runtimePolicy: AgentSessionRuntimePolicy,
): AgentSessionRuntimePolicy =>
  isWorkflowDesignerSessionScope(association) && runtimePolicy.kind === "codex"
    ? { kind: "codex", policy: codexWorkflowDesignerPolicy(runtimePolicy.policy) }
    : runtimePolicy;

/**
 * A Workspace Session keeps the approval and sandbox settings of its native thread. A Workflow
 * designer session does not, because its approval tools must reach the user.
 */
export const codexAssociationPreservesNativeSettings = (
  association: RuntimeSessionAssociation,
): boolean => association.kind === "repository" && !isWorkflowDesignerSessionScope(association);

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
  const workflowDesigner = isWorkflowDesignerSessionScope(sessionScope);
  const settings = {
    runtimePolicy: workflowDesigner
      ? codexWorkflowDesignerPolicy(effectivePolicy)
      : effectivePolicy,
    workflowDesigner,
    preserveNativeSettings: codexAssociationPreservesNativeSettings(sessionScope),
  };
  const policy: CodexSessionScopePolicy =
    sessionScope.kind === "repository"
      ? {
          kind: "repository",
          sessionScope,
          ...settings,
          enabledTools: [...ODT_MCP_TOOL_NAMES],
        }
      : {
          kind: "workflow",
          sessionScope,
          ...settings,
          enabledTools: [
            ...resolveWorkflowRolePolicy({ ...sessionScope, externalSessionId }).tools,
          ],
        };
  return withAgentSessionTitle(policy, sessionScope);
};
