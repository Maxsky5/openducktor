import { isWorkflowDesignerSessionScope } from "@openducktor/contracts";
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
};

/**
 * A workflow session gets the permissions of the role policy that its root session keeps from its
 * start. `policySessionId` names that root session, or is null while a start has no session yet.
 */
export const resolveOpencodeSessionPolicy = (
  sessionScope: RuntimeSessionScope,
  policySessionId: string | null,
  resolveWorkflowRolePolicy: WorkflowRolePolicyResolver,
): OpencodeSessionPolicy => {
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
      ...buildRoleScopedPermissionRules({ ...rolePolicy, tools: mcpTools }),
      ...buildWorkflowsToolPermissionRules(false),
      ...(rolePolicy.readOnly ? [deny("shell")] : []),
      deny("subagent"),
    ];
    return withAgentSessionTitle<OpencodeSessionPolicy>({ permission }, sessionScope);
  }
  const policy: OpencodeSessionPolicy =
    sessionScope.kind === "workflow"
      ? {
          permission: [
            ...buildRoleScopedPermissionRules(
              resolveWorkflowRolePolicy({ ...sessionScope, externalSessionId: policySessionId }),
            ),
            ...buildWorkflowsToolPermissionRules(false),
          ],
        }
      : {
          permission: [
            ...buildRepositoryScopedPermissionRules(sessionScope),
            ...buildWorkflowsToolPermissionRules(isWorkflowDesignerSessionScope(sessionScope)),
          ],
        };
  return withAgentSessionTitle(policy, sessionScope);
};
