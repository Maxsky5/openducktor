import type { RuntimeKind, WorkspaceRef } from "@openducktor/contracts";
import type { QueryKey } from "@tanstack/react-query";

const AGENT_ASSETS_KEY = "agent-assets";

const scopeKey = (workspace: WorkspaceRef | null): string => workspace?.workspaceId ?? "user";

export const agentAssetQueryKeys = {
  all: [AGENT_ASSETS_KEY] as const,
  lists: [AGENT_ASSETS_KEY, "list"] as const,
  allMcpConnections: [AGENT_ASSETS_KEY, "mcp-connections"] as const,
  list: (runtimeKind: RuntimeKind, workspace: WorkspaceRef | null) =>
    [AGENT_ASSETS_KEY, "list", runtimeKind, scopeKey(workspace)] as const,
  mcpConnections: (runtimeKind: RuntimeKind, workspace: WorkspaceRef | null) =>
    [AGENT_ASSETS_KEY, "mcp-connections", runtimeKind, scopeKey(workspace)] as const,
  matchesRuntimeKind: (key: QueryKey, runtimeKind: RuntimeKind): boolean =>
    key[0] === AGENT_ASSETS_KEY && key[2] === runtimeKind,
};
