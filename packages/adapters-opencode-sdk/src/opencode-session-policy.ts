import { isWorkflowDesignerSessionScope, type RuntimeDescriptor } from "@openducktor/contracts";
import type { RuntimeSessionScope, WorkflowRolePolicyResolver } from "@openducktor/core";
import { withAgentSessionTitle } from "@openducktor/core";
import {
  buildRepositoryScopedPermissionRules,
  buildRoleScopedPermissionRules,
  buildWorkflowsToolPermissionRules,
  type OpencodePermissionRule,
} from "./workflow-tool-permissions";

export type OpencodeSessionPolicy = {
  /** Runtime session title. `undefined` keeps the current title. */
  title?: string;
  permission: OpencodePermissionRule[];
  scope:
    | { kind: "workflow"; role: Extract<RuntimeSessionScope, { kind: "workflow" }>["role"] }
    | { kind: "repository" };
};

/**
 * A workflow session gets the permissions of the role policy that its root session keeps from its
 * start. `policySessionId` names that root session, or is null while a start has no session yet.
 */
export const resolveOpencodeSessionPolicy = (
  { sessionScope }: { sessionScope?: RuntimeSessionScope | null | undefined },
  policySessionId: string | null,
  runtimeDescriptor: RuntimeDescriptor,
  action: string,
  resolveWorkflowRolePolicy: WorkflowRolePolicyResolver,
): OpencodeSessionPolicy => {
  if (!sessionScope) {
    throw new Error(`Cannot ${action} without session context.`);
  }
  if (sessionScope.subagent) {
    const { rolePolicy, mcpTools } = sessionScope.subagent.binding;
    const deny = (permission: string, pattern = "*"): OpencodePermissionRule => ({
      permission,
      pattern,
      action: "deny",
    });
    // OpenCode V2 checks MCP calls against the single-character resource "*".
    // Cover late server activations without denying native external_directory paths.
    const permission = [
      deny("*_*", "?"),
      ...buildRoleScopedPermissionRules({
        rolePolicy: { ...rolePolicy, tools: mcpTools },
        runtimeDescriptor,
      }),
      ...buildWorkflowsToolPermissionRules(false),
      ...(rolePolicy.readOnly ? [deny("shell")] : []),
      deny("subagent"),
    ];
    return withAgentSessionTitle<OpencodeSessionPolicy>(
      {
        permission,
        scope:
          sessionScope.kind === "workflow"
            ? { kind: "workflow", role: sessionScope.role }
            : { kind: "repository" },
      },
      sessionScope,
    );
  }
  const policy: OpencodeSessionPolicy =
    sessionScope.kind === "workflow"
      ? {
          permission: [
            ...buildRoleScopedPermissionRules({
              rolePolicy: resolveWorkflowRolePolicy({
                ...sessionScope,
                externalSessionId: policySessionId,
              }),
              runtimeDescriptor,
            }),
            ...buildWorkflowsToolPermissionRules(false),
          ],
          scope: { kind: "workflow", role: sessionScope.role },
        }
      : {
          permission: [
            ...buildRepositoryScopedPermissionRules(runtimeDescriptor),
            ...buildWorkflowsToolPermissionRules(isWorkflowDesignerSessionScope(sessionScope)),
          ],
          scope: { kind: "repository" },
        };
  return withAgentSessionTitle(policy, sessionScope);
};
