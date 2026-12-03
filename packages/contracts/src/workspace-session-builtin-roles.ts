import { z } from "zod";

/** The ID prefix of built-in workspace session roles. User custom roles never use it. */
export const BUILTIN_WORKSPACE_ROLE_ID_PREFIX = "builtin:" as const;

/** The built-in workspace session role that gets the `openducktor_workflows` MCP server. */
export const BUILTIN_WORKFLOW_DESIGNER_ROLE_ID = "builtin:workflow-designer" as const;

export const builtinWorkspaceSessionRoleIdSchema = z.literal(BUILTIN_WORKFLOW_DESIGNER_ROLE_ID);
export type BuiltinWorkspaceSessionRoleId = z.infer<typeof builtinWorkspaceSessionRoleIdSchema>;

export const isBuiltinWorkspaceSessionRoleId = (
  id: string | null | undefined,
): id is BuiltinWorkspaceSessionRoleId => id === BUILTIN_WORKFLOW_DESIGNER_ROLE_ID;

/** Tells if a session scope belongs to a Workflow designer Workspace Session. */
export const isWorkflowDesignerSessionScope = (
  scope: { readonly kind: string; readonly builtinRole?: string | undefined } | null | undefined,
): boolean =>
  scope?.kind === "repository" && scope.builtinRole === BUILTIN_WORKFLOW_DESIGNER_ROLE_ID;
