import {
  ODT_WORKFLOW_DESIGNER_APPROVAL_TOOL_NAMES,
  ODT_WORKFLOW_DESIGNER_TOOL_NAMES,
  type OdtWorkflowDesignerApprovalToolName,
} from "@openducktor/contracts";
import {
  type ManagedMcpServer,
  type ManagedMcpServerResolver,
  toWorkflowsMcpEnvironment,
} from "@openducktor/core";

type OpenDucktorThreadConfig = {
  "mcp_servers.openducktor.command": string;
  "mcp_servers.openducktor.args": string[];
  "mcp_servers.openducktor.env": Record<string, string>;
  "mcp_servers.openducktor.enabled": true;
  "mcp_servers.openducktor.required": true;
  "mcp_servers.openducktor.default_tools_approval_mode": "approve";
  "mcp_servers.openducktor.enabled_tools": string[];
};

type WorkflowsApprovalModeKey =
  `mcp_servers.openducktor_workflows.tools.${OdtWorkflowDesignerApprovalToolName}.approval_mode`;

/** The `openducktor_workflows` server of a Workflow designer thread. */
type OpenDucktorWorkflowsThreadConfig = {
  "mcp_servers.openducktor_workflows.command": string;
  "mcp_servers.openducktor_workflows.args": string[];
  "mcp_servers.openducktor_workflows.env": Record<string, string>;
  "mcp_servers.openducktor_workflows.enabled": true;
  "mcp_servers.openducktor_workflows.required": true;
  "mcp_servers.openducktor_workflows.default_tools_approval_mode": "approve";
  "mcp_servers.openducktor_workflows.enabled_tools": string[];
} & Record<WorkflowsApprovalModeKey, "prompt">;

/**
 * Per-thread config overrides. Codex applies the map in no fixed order, so every key is an
 * independent leaf. Do not add a parent table such as `mcp_servers.openducktor` next to them.
 */
export type CodexThreadConfig = OpenDucktorThreadConfig & Partial<OpenDucktorWorkflowsThreadConfig>;

const resolveServer = async (
  resolve: ManagedMcpServerResolver,
  repoPath: string,
  workspaceId: string | undefined,
): Promise<ManagedMcpServer> => {
  try {
    return await resolve(repoPath, workspaceId);
  } catch (cause) {
    const reason = cause instanceof Error ? cause.message : String(cause);
    throw new Error(
      `Cannot configure OpenDucktor workflow tools for repository '${repoPath}': ${reason}`,
      { cause },
    );
  }
};

const openDucktorThreadConfig = (
  server: ManagedMcpServer,
  enabledTools: readonly string[],
): OpenDucktorThreadConfig => {
  const [command, ...args] = server.command;
  return {
    "mcp_servers.openducktor.command": command,
    "mcp_servers.openducktor.args": args,
    "mcp_servers.openducktor.env": { ...server.environment },
    "mcp_servers.openducktor.enabled": true,
    "mcp_servers.openducktor.required": true,
    // OpenDucktor tools never ask for approval, so neither the user nor Codex auto review sees
    // them. `enabled_tools` holds only the tools of the session scope.
    "mcp_servers.openducktor.default_tools_approval_mode": "approve",
    "mcp_servers.openducktor.enabled_tools": [...enabledTools],
  };
};

/**
 * The same command as `openducktor`, in the workflows server mode. The other tools run without a
 * prompt. Codex always asks before a `prompt` tool, and it offers no session or persistent
 * approval for it.
 */
const openDucktorWorkflowsThreadConfig = (
  server: ManagedMcpServer,
): OpenDucktorWorkflowsThreadConfig => {
  const [command, ...args] = server.command;
  // SAFETY: the entries hold one key for each approval tool name.
  const approvalModes = Object.fromEntries(
    ODT_WORKFLOW_DESIGNER_APPROVAL_TOOL_NAMES.map((tool) => [
      `mcp_servers.openducktor_workflows.tools.${tool}.approval_mode`,
      "prompt",
    ]),
  ) as Record<WorkflowsApprovalModeKey, "prompt">;
  return {
    "mcp_servers.openducktor_workflows.command": command,
    "mcp_servers.openducktor_workflows.args": args,
    "mcp_servers.openducktor_workflows.env": toWorkflowsMcpEnvironment(server.environment),
    "mcp_servers.openducktor_workflows.enabled": true,
    "mcp_servers.openducktor_workflows.required": true,
    "mcp_servers.openducktor_workflows.default_tools_approval_mode": "approve",
    "mcp_servers.openducktor_workflows.enabled_tools": [...ODT_WORKFLOW_DESIGNER_TOOL_NAMES],
    ...approvalModes,
  };
};

/**
 * Binds the managed MCP servers of the session workspace to one thread request. It resolves the
 * `openducktor` server once, and a Workflow designer thread gets `openducktor_workflows` from it.
 */
export const resolveCodexThreadConfig = async (
  resolveManagedMcpServer: ManagedMcpServerResolver,
  repoPath: string,
  enabledTools: readonly string[],
  workspaceId: string | undefined,
  workflowDesigner: boolean,
): Promise<CodexThreadConfig> => {
  const server = await resolveServer(resolveManagedMcpServer, repoPath, workspaceId);
  const config = openDucktorThreadConfig(server, enabledTools);
  return workflowDesigner ? { ...config, ...openDucktorWorkflowsThreadConfig(server) } : config;
};
