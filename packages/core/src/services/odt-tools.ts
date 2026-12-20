import {
  isOdtBrowserToolName,
  isOdtWorkflowDesignerToolName,
  ODT_MCP_TOOL_NAMES,
  ODT_READ_ONLY_TOOL_NAMES,
  ODT_TOOL_NAMES,
  odtToolNameSchema,
  parseOdtWorkflowsToolId,
  toClaudeOdtToolAliases,
  toOpencodeOdtToolAliases,
  type OdtToolName,
  type OdtWorkflowDesignerToolName,
} from "@openducktor/contracts";
import type { AgentApprovalMutation } from "../types/agent-orchestrator";

export type OdtToolAliasResolver = (canonicalToolName: OdtToolName) => readonly string[];

const ODT_READ_ONLY_TOOL_NAME_SET = new Set<OdtToolName>(ODT_READ_ONLY_TOOL_NAMES);

/** Each name that a runtime gives an ODT tool, in lower case, with its canonical name. */
const ODT_TOOL_BY_ALIAS: ReadonlyMap<string, OdtToolName> = new Map(
  ODT_TOOL_NAMES.flatMap((name) =>
    [name, ...toOpencodeOdtToolAliases(name), ...toClaudeOdtToolAliases(name)].map(
      (alias) => [alias.toLowerCase(), name] as const,
    ),
  ),
);

/** The ODT tool of a call under its canonical name, or null for another tool. */
export const readOdtToolName = (tool: string): OdtToolName | null =>
  ODT_TOOL_BY_ALIAS.get(tool.trim().toLowerCase()) ?? null;

/**
 * The tool of the `openducktor_workflows` server that a call names, in any runtime form, or null
 * for another tool. The canonical name, such as `odt_read_workflow`, also matches, because a
 * runtime adapter can report the tool by it.
 */
export const readOdtWorkflowsToolCallName = (tool: string): OdtWorkflowDesignerToolName | null => {
  const name = tool.trim().toLowerCase();
  return isOdtWorkflowDesignerToolName(name) ? name : parseOdtWorkflowsToolId(name);
};

export const normalizeOdtToolName = (
  toolName: string,
  aliasesForTool?: OdtToolAliasResolver,
): OdtToolName | null => {
  const trimmedToolName = toolName.trim();
  const parsedToolName = odtToolNameSchema.safeParse(trimmedToolName);
  if (parsedToolName.success) {
    return parsedToolName.data;
  }
  if (!aliasesForTool) {
    return null;
  }
  for (const canonicalToolName of ODT_MCP_TOOL_NAMES) {
    if (aliasesForTool(canonicalToolName).includes(trimmedToolName)) {
      return canonicalToolName;
    }
  }
  return null;
};

/**
 * Classifies an approval request for an ODT tool. Task and page reads are read-only. Task and
 * workflow writes are mutating. Browser actions never change the workspace or the task store, but
 * they can change the app behind the page, so their class is unknown. Returns null for a tool
 * that is not an ODT tool.
 */
export const classifyOdtToolMutation = (
  toolName: string,
  aliasesForTool?: OdtToolAliasResolver,
): AgentApprovalMutation | null => {
  const normalized = normalizeOdtToolName(toolName, aliasesForTool);
  if (normalized === null) {
    return null;
  }
  if (ODT_READ_ONLY_TOOL_NAME_SET.has(normalized)) {
    return "read_only";
  }
  return isOdtBrowserToolName(normalized) ? "unknown" : "mutating";
};
