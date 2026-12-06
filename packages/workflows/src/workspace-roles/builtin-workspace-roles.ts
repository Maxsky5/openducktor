import {
  BUILTIN_WORKFLOW_DESIGNER_ROLE_ID,
  type BuiltinWorkspaceSessionRoleId,
  isBuiltinWorkspaceSessionRoleId,
} from "@openducktor/contracts";
import { WORKFLOW_DESIGNER_SYSTEM_PROMPT } from "./workflow-designer-prompt";

/** A workspace session role that OpenDucktor supplies. Settings cannot change it. */
export type BuiltinWorkspaceSessionRole = {
  readonly id: BuiltinWorkspaceSessionRoleId;
  readonly name: string;
  /** One short sentence for the role picker. */
  readonly description: string;
  /** The current instructions. A session always runs with this text, not its saved copy. */
  readonly systemPrompt: string;
};

export const BUILTIN_WORKFLOW_DESIGNER_ROLE: BuiltinWorkspaceSessionRole = Object.freeze({
  id: BUILTIN_WORKFLOW_DESIGNER_ROLE_ID,
  name: "Workflow designer",
  description: "Creates, edits, tests, and publishes workflows with the workflow tools.",
  systemPrompt: WORKFLOW_DESIGNER_SYSTEM_PROMPT,
});

/** The built-in workspace session roles, in picker order. */
export const BUILTIN_WORKSPACE_SESSION_ROLES: readonly BuiltinWorkspaceSessionRole[] =
  Object.freeze([BUILTIN_WORKFLOW_DESIGNER_ROLE]);

/** The built-in role with this ID, or null for a user custom role ID or no role. */
export const resolveBuiltinWorkspaceSessionRole = (
  id: string | null | undefined,
): BuiltinWorkspaceSessionRole | null =>
  isBuiltinWorkspaceSessionRoleId(id) ? BUILTIN_WORKFLOW_DESIGNER_ROLE : null;
