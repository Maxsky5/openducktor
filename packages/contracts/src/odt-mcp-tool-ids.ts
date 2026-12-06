import { ODT_MCP_SERVER_NAME } from "./odt-tool-names";
import { ODT_WORKFLOWS_MCP_SERVER_NAME } from "./workflow-designer-schemas";
import {
  isOdtWorkflowDesignerApprovalToolName,
  isOdtWorkflowDesignerToolName,
  ODT_WORKFLOW_DESIGNER_APPROVAL_TEXTS,
  type OdtWorkflowDesignerToolName,
} from "./workflow-designer-tools";

export type OdtMcpServerName = typeof ODT_MCP_SERVER_NAME | typeof ODT_WORKFLOWS_MCP_SERVER_NAME;

/** The Claude tool ID of a server tool, such as `mcp__openducktor__odt_read_task`. */
export const toClaudeOdtToolId = (server: OdtMcpServerName, tool: string): string =>
  `mcp__${server}__${tool}`;

export const opencodeOdtToolIdPrefixes = (server: OdtMcpServerName) =>
  [`${server}_`, `functions.${server}_`] as const;

export const toOpencodeOdtToolIds = (server: OdtMcpServerName, tool: string): string[] =>
  opencodeOdtToolIdPrefixes(server).map((prefix) => `${prefix}${tool}`);

/** The runtime forms of a server tool ID. Each pattern captures the tool part. */
const runtimeToolIdPatterns = (server: OdtMcpServerName): RegExp[] => [
  // Claude: `mcp__<server>__<tool>`. Codex history items can add a dot before the tool.
  new RegExp(`^mcp__${server}__\\.?(.*)$`),
  // OpenCode: `<server>_<tool>` or `functions.<server>_<tool>`.
  new RegExp(`^(?:functions\\.)?${server}_(.*)$`),
  // Codex: `<server>.<tool>`, or `mcp/<server>/<tool>` in some history items.
  new RegExp(`^(?:${server}\\.|mcp/${server}/)(.*)$`),
  // Antigravity: `mcp_<server>_<tool>`, sometimes with a hex hash after the server name.
  new RegExp(`^mcp_${server}_(?:[0-9a-f]+_)?(.*)$`),
];

// `openducktor_workflows` comes first, because its tool IDs also match the `openducktor` forms.
const SERVERS: readonly OdtMcpServerName[] = [ODT_WORKFLOWS_MCP_SERVER_NAME, ODT_MCP_SERVER_NAME];
const PATTERNS_BY_SERVER = SERVERS.map(
  (server) => [server, runtimeToolIdPatterns(server)] as const,
);

/**
 * The tool part of a runtime tool ID or permission pattern of one server, also an unknown tool or
 * `*`, or null for another server. It reads the Claude, OpenCode, Codex, and Antigravity forms.
 */
export const parseOdtRuntimeToolId = (server: OdtMcpServerName, toolId: string): string | null => {
  for (const [owner, patterns] of PATTERNS_BY_SERVER) {
    for (const pattern of patterns) {
      const tool = pattern.exec(toolId)?.[1];
      if (tool !== undefined) return owner === server ? tool : null;
    }
  }
  return null;
};

/** The tool of a runtime tool ID of the `openducktor_workflows` server, or null for another tool. */
export const parseOdtWorkflowsToolId = (toolId: string): OdtWorkflowDesignerToolName | null => {
  const tool = parseOdtRuntimeToolId(ODT_WORKFLOWS_MCP_SERVER_NAME, toolId);
  return tool !== null && isOdtWorkflowDesignerToolName(tool) ? tool : null;
};

/**
 * The approval text of a Workflow designer approval tool, from its name or a runtime tool ID, or
 * null for another tool.
 */
export const odtWorkflowDesignerApprovalText = (
  tool: string,
):
  | (typeof ODT_WORKFLOW_DESIGNER_APPROVAL_TEXTS)[keyof typeof ODT_WORKFLOW_DESIGNER_APPROVAL_TEXTS]
  | null => {
  const name = tool.trim().toLowerCase();
  const canonical = isOdtWorkflowDesignerToolName(name) ? name : parseOdtWorkflowsToolId(name);
  return canonical !== null && isOdtWorkflowDesignerApprovalToolName(canonical)
    ? ODT_WORKFLOW_DESIGNER_APPROVAL_TEXTS[canonical]
    : null;
};
