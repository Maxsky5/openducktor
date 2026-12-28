import type { McpServerConfig, Query } from "@anthropic-ai/claude-agent-sdk";
import {
  type AgentAssetMcpConnectionState,
  CLAUDE_RUNTIME_DESCRIPTOR,
  isManagedOdtMcpServerName,
  type SessionLiveMcpServer,
  type SessionLiveMcpServersResponse,
  type SessionMcpNotice,
} from "@openducktor/contracts";
import { compareRuntimeVersion, type StartAgentSessionInput } from "@openducktor/core";
import { HostOperationError, HostValidationError } from "../../effect/host-errors";
import { INIT_TIMEOUT_MS } from "./claude-agent-sdk-utils";
import { withTimeout } from "../../infrastructure/with-timeout";

const CLAUDE_INITIALIZE_MCP_MIN_VERSION = "2.1.332";

export type ClaudeSessionMcpPlanOutcome = {
  readonly dynamicMcpServers: Record<string, McpServerConfig>;
  readonly deniedMcpServers: Array<{ serverName: string }>;
  readonly mcpNotices: SessionMcpNotice[];
};

export const planClaudeSessionMcpOverrides = (input: {
  readonly mcpPlan: StartAgentSessionInput["mcpPlan"];
  readonly readRuntimeVersion?: (() => string | null) | undefined;
}): ClaudeSessionMcpPlanOutcome => {
  const dynamicMcpServers: Record<string, McpServerConfig> = {};
  const deniedMcpServers: Array<{ serverName: string }> = [];
  const mcpNotices: SessionMcpNotice[] = [];

  const { mcpPlan } = input;
  if (!mcpPlan || mcpPlan.overrides.length === 0) {
    return { dynamicMcpServers, deniedMcpServers, mcpNotices };
  }

  const userOverrides = mcpPlan.overrides.filter(
    (override) => !isManagedOdtMcpServerName(override.name),
  );
  const enabledOverrides = userOverrides.filter((override) => override.enabled);

  if (enabledOverrides.length > 0) {
    const versionComparison = compareRuntimeVersion(
      input.readRuntimeVersion?.() ?? null,
      CLAUDE_INITIALIZE_MCP_MIN_VERSION,
    );
    if (!versionComparison?.supported) {
      const reason = `Enabling disabled .mcp.json servers per session requires Claude Code ${CLAUDE_INITIALIZE_MCP_MIN_VERSION} or later so secrets stay off command-line arguments. ${CLAUDE_RUNTIME_DESCRIPTOR.updateAction}`;
      if (mcpPlan.onRuntimeFailure === "fail") {
        throw new HostValidationError({
          field: "mcpServerOverrides",
          message: `Cannot enable MCP server '${enabledOverrides[0]!.name}' for this session: ${reason}`,
        });
      }
      for (const override of enabledOverrides) {
        mcpNotices.push({ serverName: override.name, reason });
      }
    } else {
      for (const override of enabledOverrides) {
        if (!override.definition) continue;
        // SAFETY: SessionMcpService only supplies definitions validated from Claude .mcp.json.
        dynamicMcpServers[override.name] = override.definition as McpServerConfig;
      }
    }
  }

  for (const override of userOverrides) {
    if (!override.enabled) deniedMcpServers.push({ serverName: override.name });
  }

  return { dynamicMcpServers, deniedMcpServers, mcpNotices };
};

export const verifyClaudeSessionMcpOverrides = async (input: {
  readonly mcpPlan: StartAgentSessionInput["mcpPlan"];
  readonly existingNotices: ReadonlyArray<SessionMcpNotice>;
  readonly query: Pick<Query, "mcpServerStatus">;
  readonly externalSessionId: string;
  readonly runtimeId: string;
}): Promise<SessionMcpNotice[]> => {
  const { mcpPlan } = input;
  if (!mcpPlan || mcpPlan.overrides.length === 0) return [];
  const noticed = new Set(input.existingNotices.map((notice) => notice.serverName));
  const optedIn = mcpPlan.overrides.filter(
    (override) => override.enabled && !noticed.has(override.name),
  );
  if (optedIn.length === 0) return [];

  let statuses: Awaited<ReturnType<Query["mcpServerStatus"]>>;
  try {
    statuses = await withTimeout(
      input.query.mcpServerStatus(),
      INIT_TIMEOUT_MS,
      `Timed out while checking session MCP servers for Claude session '${input.externalSessionId}'.`,
    );
  } catch (cause) {
    const message = cause instanceof Error ? cause.message : String(cause);
    if (mcpPlan.onRuntimeFailure === "fail") {
      throw new HostOperationError({
        operation: "claudeRuntime.verifySessionMcpOverrides",
        message: `Could not verify MCP servers for Claude session '${input.externalSessionId}': ${message}`,
        cause,
        details: { externalSessionId: input.externalSessionId, runtimeId: input.runtimeId },
      });
    }
    return optedIn.map((override) => ({
      serverName: override.name,
      reason: `Could not verify MCP server status after startup: ${message}`,
    }));
  }

  const byName = new Map(statuses.map((entry) => [entry.name, entry]));
  const failures: Array<{
    readonly serverName: string;
    readonly reason: string;
    readonly status: string;
  }> = [];

  for (const override of optedIn) {
    const entry = byName.get(override.name);
    if (entry?.status === "connected" || entry?.status === "pending") continue;
    if (!entry) {
      failures.push({
        serverName: override.name,
        status: "missing",
        reason: `Claude Code did not load MCP server '${override.name}'. Check its configuration in Agent assets and retry.`,
      });
    } else if (entry.status === "needs-auth") {
      const detail = entry.error ? ` (${entry.error})` : "";
      failures.push({
        serverName: override.name,
        status: entry.status,
        reason: `MCP server '${override.name}' requires sign-in${detail}. Run \`claude mcp login ${override.name}\` in the repository folder, then retry.`,
      });
    } else if (entry.status === "failed") {
      const detail = entry.error ? `: ${entry.error}` : "";
      failures.push({
        serverName: override.name,
        status: entry.status,
        reason: `MCP server '${override.name}' failed to connect${detail}. Check its configuration in Agent assets and retry.`,
      });
    } else {
      failures.push({
        serverName: override.name,
        status: entry.status,
        reason: `MCP server '${override.name}' remained disabled in Claude Code. Check Claude settings or Agent assets and retry.`,
      });
    }
  }

  if (failures.length === 0) return [];
  if (mcpPlan.onRuntimeFailure === "fail") {
    const first = failures[0]!;
    throw new HostOperationError({
      operation: "claudeRuntime.verifySessionMcpOverrides",
      message: first.reason,
      details: {
        externalSessionId: input.externalSessionId,
        runtimeId: input.runtimeId,
        mcpServer: first.serverName,
        status: first.status,
      },
    });
  }
  return failures.map(({ serverName, reason }) => ({ serverName, reason }));
};

export const mapClaudeMcpConnectionState = (
  status: "connected" | "failed" | "needs-auth" | "pending" | "disabled",
): AgentAssetMcpConnectionState => {
  switch (status) {
    case "needs-auth":
      return "needs_sign_in";
    case "pending":
      return "connecting";
    default:
      return status;
  }
};

export const mapClaudeLiveMcpStatuses = (
  statuses: ReadonlyArray<{
    name: string;
    status: "connected" | "failed" | "needs-auth" | "pending" | "disabled";
    error?: string;
  }>,
): Extract<SessionLiveMcpServersResponse, { availability: "live" }> => ({
  availability: "live",
  note: null,
  servers: statuses
    .filter((server) => !isManagedOdtMcpServerName(server.name))
    .map((server): SessionLiveMcpServer => ({
      name: server.name,
      state: mapClaudeMcpConnectionState(server.status),
      hiddenForSession: false,
      error: server.status === "failed" ? (server.error ?? "Claude reports no reason.") : null,
    })),
});
