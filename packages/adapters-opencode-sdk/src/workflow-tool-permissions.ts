import {
  type AgentSessionRepositoryScope,
  ODT_MCP_TOOL_NAMES,
  odtToolNamesForRepositoryScope,
  ODT_WORKFLOW_DESIGNER_TOOL_NAMES,
  ODT_WORKFLOW_DESIGNER_TOOLS,
  ODT_WORKFLOWS_MCP_SERVER_NAME,
  type OdtWorkflowDesignerToolName,
  OPENCODE_ODT_TOOL_ID_PREFIXES,
  OPENCODE_RUNTIME_DESCRIPTOR,
  opencodeOdtToolIdPrefixes,
  toOpencodeExposedOdtToolIds,
  toOpencodeOdtToolIds,
} from "@openducktor/contracts";
import type { WorkflowRolePolicy } from "@openducktor/core";

type PermissionAction = "allow" | "deny" | "ask";

export type OpencodePermissionRule = {
  permission: string;
  pattern: string;
  action: PermissionAction;
};

export const buildRoleScopedPermissionRules = (
  rolePolicy: WorkflowRolePolicy,
): OpencodePermissionRule[] => {
  const blockedTools = rolePolicy.readOnly
    ? OPENCODE_RUNTIME_DESCRIPTOR.readOnlyRoleBlockedTools
    : [];
  return [
    ...blockedTools.map((permission): OpencodePermissionRule => ({
      permission,
      pattern: "*",
      action: "deny",
    })),
    ...buildToolRules(rolePolicy.tools),
  ];
};

/**
 * A repository session allows every ODT tool that its workspace supports. A workflow session allows
 * only the tools of its role.
 */
export const buildRepositoryScopedPermissionRules = (
  scope: Pick<AgentSessionRepositoryScope, "workspaceId">,
): OpencodePermissionRule[] => buildToolRules(odtToolNamesForRepositoryScope(scope));

/** Denies every ODT tool except `allowedTools`. */
const buildToolRules = (allowedTools: readonly string[]): OpencodePermissionRule[] => {
  const allowed = new Set(allowedTools);
  const actions = new Map<string, PermissionAction>([["odt_*", "deny"]]);
  for (const prefix of OPENCODE_ODT_TOOL_ID_PREFIXES) {
    actions.set(`${prefix}*`, "deny");
  }
  for (const toolName of ODT_MCP_TOOL_NAMES) {
    for (const permission of toOpencodeExposedOdtToolIds(toolName)) {
      actions.set(permission, allowed.has(toolName) ? "allow" : "deny");
    }
  }

  return Array.from(actions, ([permission, action]) => ({ permission, pattern: "*", action }));
};

/**
 * The mandatory rules of the `openducktor_workflows` tools. They come last in the rules of a
 * session, and OpenCode uses the last matching rule (`packages/core/src/permission/policy.ts`), so
 * they override user and project rules. A Workflow designer session runs the safe tools without a
 * prompt and asks for each approval tool. Every other session cannot run any of them.
 */
export const buildWorkflowsToolPermissionRules = (
  workflowDesigner: boolean,
): OpencodePermissionRule[] => {
  const rule = (permission: string, action: PermissionAction): OpencodePermissionRule => ({
    permission,
    pattern: "*",
    action,
  });
  const toolAction = (tool: OdtWorkflowDesignerToolName): PermissionAction => {
    if (!workflowDesigner) return "deny";
    return ODT_WORKFLOW_DESIGNER_TOOLS[tool].access === "approval" ? "ask" : "allow";
  };
  return [
    ...opencodeOdtToolIdPrefixes(ODT_WORKFLOWS_MCP_SERVER_NAME).map((prefix) =>
      rule(`${prefix}*`, "deny"),
    ),
    ...ODT_WORKFLOW_DESIGNER_TOOL_NAMES.flatMap((tool) =>
      [tool, ...toOpencodeOdtToolIds(ODT_WORKFLOWS_MCP_SERVER_NAME, tool)].map((permission) =>
        rule(permission, toolAction(tool)),
      ),
    ),
  ];
};
