import type { AgentAssetRecord } from "../../ports/runtime-agent-asset-port";
import { storesOf } from "./agent-asset-locations";
import { type Context, decidingRule, isManagedSource, MCP_POLICY } from "./opencode-asset-settings";
import { apiRecord, NO_RUNTIME_TOGGLE } from "./runtime-agent-asset-adapter";

export const mcpPolicyDenial = (context: Context, serverName: string) => {
  const decision = decidingRule(context.settings.policies, MCP_POLICY, serverName);
  return decision?.rule.effect === "deny"
    ? `A mcp.use policy in ${decision.file.file ?? "a managed OpenCode config"} denies this server.`
    : null;
};

export const configMcpRecords = (context: Context): AgentAssetRecord[] => {
  const edited = new Set([
    ...context.settings.configFiles,
    ...storesOf(context.locations, "opencode", "mcp_server").map((store) => store.path),
  ]);
  const { systemDir } = context.settings;
  return context.settings.sources.flatMap((source, index) => {
    if (source.kind !== "document") return [];
    if (
      (source.path !== null && edited.has(source.path)) ||
      (source.realPath !== null && edited.has(source.realPath))
    ) {
      return [];
    }
    const label = source.path ?? "the OpenCode config";
    return source.servers.map((server) => {
      const denied = mcpPolicyDenial(context, server.name);
      return apiRecord({
        runtimeKind: "opencode",
        kind: "mcp_server",
        name: server.name,
        description: null,
        source: isManagedSource(source, systemDir) ? "managed" : "other",
        sourceLabel: label,
        sourceKey: `${index}:${label}`,
        loadOrder: index,
        path: source.realPath,
        level: "user",
        enabled: !server.disabled && denied === null,
        stateReason: denied,
        toggleReason: NO_RUNTIME_TOGGLE,
      });
    });
  });
};
