import type { CodexThreadStartParams } from "./types";
import {
  type AgentAssetMcpConnectionState,
  type CodexAppServerMcpServerStatus,
  isManagedOdtMcpServerName,
  ODT_WORKFLOW_DESIGNER_APPROVAL_TOOL_NAMES,
  ODT_WORKFLOW_DESIGNER_TOOL_NAMES,
} from "@openducktor/contracts";
import {
  type ManagedMcpServer,
  type ManagedMcpServerResolver,
  toManagedMcpHttpServer,
  toWorkflowsMcpEnvironment,
} from "@openducktor/core";

export type CodexSessionMcpOverride = {
  readonly name: string;
  readonly enabled: boolean;
};

export type CodexThreadConfig = NonNullable<CodexThreadStartParams["config"]>;

type ManagedServer = {
  url: string;
  http_headers: Record<string, string>;
  enabled: true;
  required: true;
  default_tools_approval_mode: "approve";
  enabled_tools: string[];
};

const resolveServer = async (
  resolve: ManagedMcpServerResolver,
  workspaceId: string,
): Promise<ManagedMcpServer> => {
  try {
    return await resolve(workspaceId);
  } catch (cause) {
    const reason = cause instanceof Error ? cause.message : String(cause);
    throw new Error(
      `Cannot configure OpenDucktor workflow tools for workspace '${workspaceId}': ${reason}`,
      { cause },
    );
  }
};

/**
 * Codex applies overrides in no fixed order. A table and a dotted key below it
 * would overwrite each other. Use one table for server overrides, including names with dots.
 * Without overrides keep the managed keys independent of profile-level CLI servers.
 */
export const resolveCodexThreadConfig = async (
  resolveManagedMcpServer: ManagedMcpServerResolver,
  workspaceId: string,
  enabledTools: readonly string[],
  mode: "session" | "designer" | "delegated",
  overrides: readonly CodexSessionMcpOverride[] = [],
): Promise<CodexThreadConfig> => {
  const { environment } = await resolveServer(resolveManagedMcpServer, workspaceId);
  const endpoint = ({ url, headers }: ReturnType<typeof toManagedMcpHttpServer>) => ({
    url,
    http_headers: headers,
  });
  const openducktor: ManagedServer = {
    ...endpoint(
      toManagedMcpHttpServer(
        mode === "delegated"
          ? { ...environment, ODT_ALLOWED_TOOLS: enabledTools.join(",") }
          : environment,
      ),
    ),
    enabled: true,
    required: true,
    default_tools_approval_mode: "approve",
    enabled_tools: [...enabledTools],
  };
  const workflows: ManagedServer | undefined =
    mode === "designer"
      ? {
          ...openducktor,
          ...endpoint(toManagedMcpHttpServer(toWorkflowsMcpEnvironment(environment))),
          enabled_tools: [...ODT_WORKFLOW_DESIGNER_TOOL_NAMES],
        }
      : undefined;
  const servers =
    mode === "delegated"
      ? overrides
      : overrides.filter(({ name }) => !isManagedOdtMcpServerName(name));
  if (servers.length || mode === "delegated") {
    const mcp_servers: CodexThreadConfig = Object.fromEntries(
      servers.map(({ name, enabled }) => [name, { enabled }]),
    );
    mcp_servers.openducktor = openducktor;
    if (workflows) {
      const tools = Object.fromEntries(
        ODT_WORKFLOW_DESIGNER_APPROVAL_TOOL_NAMES.map((name) => [
          name,
          { approval_mode: "prompt" },
        ]),
      );
      mcp_servers.openducktor_workflows = { ...workflows, tools };
    }
    return { mcp_servers };
  }

  const config: CodexThreadConfig = {};
  for (const [field, value] of Object.entries(openducktor))
    config[`mcp_servers.openducktor.${field}`] = value;
  if (workflows) {
    for (const [field, value] of Object.entries(workflows))
      config[`mcp_servers.openducktor_workflows.${field}`] = value;
    for (const tool of ODT_WORKFLOW_DESIGNER_APPROVAL_TOOL_NAMES)
      config[`mcp_servers.openducktor_workflows.tools.${tool}.approval_mode`] = "prompt";
  }
  return config;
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
