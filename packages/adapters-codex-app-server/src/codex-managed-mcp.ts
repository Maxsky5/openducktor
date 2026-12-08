import {
  type AgentAssetMcpConnectionState,
  type CodexAppServerMcpServerStatus,
  isManagedOdtMcpServerName,
  ODT_WORKFLOW_DESIGNER_APPROVAL_TOOL_NAMES,
  ODT_WORKFLOW_DESIGNER_TOOL_NAMES,
  type OdtWorkflowDesignerApprovalToolName,
} from "@openducktor/contracts";
import {
  type ManagedMcpServer,
  type ManagedMcpServerResolver,
  toWorkflowsMcpEnvironment,
} from "@openducktor/core";

export type CodexSessionMcpOverride = {
  readonly name: string;
  readonly enabled: boolean;
};

type OpenDucktorThreadConfig = {
  "mcp_servers.openducktor.command": string;
  "mcp_servers.openducktor.args": string[];
  "mcp_servers.openducktor.env": Record<string, string>;
  "mcp_servers.openducktor.enabled": true;
  "mcp_servers.openducktor.required": true;
  "mcp_servers.openducktor.default_tools_approval_mode": "approve";
  "mcp_servers.openducktor.enabled_tools": string[];
  mcp_servers?: Record<string, { enabled: boolean }>;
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
 * Per-thread config overrides. Codex applies the map in no fixed order, so managed servers use
 * independent leaf keys. User server overrides use a nested `mcp_servers` table (which supports
 * server names containing dots) and never name `openducktor` or `openducktor_workflows`.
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
  mcpOverrides?: ReadonlyArray<CodexSessionMcpOverride>,
): OpenDucktorThreadConfig => {
  const [command, ...args] = server.command;
  const userOverrides = (mcpOverrides ?? []).filter(
    (entry) => !isManagedOdtMcpServerName(entry.name),
  );
  const config: OpenDucktorThreadConfig = {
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
  if (userOverrides.length > 0) {
    config.mcp_servers = Object.fromEntries(
      userOverrides.map((entry) => [entry.name, { enabled: entry.enabled }]),
    );
  }
  return config;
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
  mcpOverrides?: ReadonlyArray<CodexSessionMcpOverride>,
): Promise<CodexThreadConfig> => {
  const server = await resolveServer(resolveManagedMcpServer, repoPath, workspaceId);
  const config = openDucktorThreadConfig(server, enabledTools, mcpOverrides);
  return workflowDesigner ? { ...config, ...openDucktorWorkflowsThreadConfig(server) } : config;
};

export type MappedMcpStatus = {
  readonly state: AgentAssetMcpConnectionState;
  readonly error: string | null;
};

export const mapCodexMcpRuntimeStatus = (
  status: Pick<CodexAppServerMcpServerStatus, "runtimeStatus" | "toolsError">,
): MappedMcpStatus | null => {
  switch (status.runtimeStatus) {
    case null:
      return null;
    case "connected":
      return { state: "connected", error: null };
    case "starting":
      return { state: "connecting", error: null };
    case "notStarted":
      return { state: "not_started", error: null };
    case "authenticationRequired":
      return { state: "needs_sign_in", error: status.toolsError ?? null };
    case "failed":
    case "cancelled":
      return {
        state: "failed",
        error: status.toolsError ?? `Codex reported the server as ${status.runtimeStatus}.`,
      };
    case "disabled":
      return { state: "disabled", error: null };
  }
};
