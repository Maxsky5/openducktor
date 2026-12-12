import type {
  AgentAssetScope,
  RuntimeKind,
  SessionMcpOptionsInput,
  SessionMcpOptionsTarget,
} from "@openducktor/contracts";
import type { QueryKey } from "@tanstack/react-query";
import { SKIPPED_QUERY_KEY_SEGMENT } from "../queries/skipped-query";

const AGENT_ASSETS_KEY = "agent-assets";

const scopeKey = ({ workspace }: AgentAssetScope): string => workspace?.workspaceId ?? "user";

const targetKey = (target: SessionMcpOptionsTarget): string =>
  "workingDirectory" in target
    ? `dir:${target.workingDirectory ?? ""}`
    : `task:${target.taskId}:${target.role}`;

export const agentAssetQueryKeys = {
  all: [AGENT_ASSETS_KEY] as const,
  lists: [AGENT_ASSETS_KEY, "list"] as const,
  allMcpConnections: [AGENT_ASSETS_KEY, "mcp-connections"] as const,
  allSessionMcpOptions: [AGENT_ASSETS_KEY, "session-mcp-options"] as const,
  list: (runtimeKind: RuntimeKind, scope: AgentAssetScope) =>
    [AGENT_ASSETS_KEY, "list", runtimeKind, scope.runnerId, scopeKey(scope)] as const,
  /** A list read before the runner is known. Its key matches no runtime kind. */
  skippedList: (runtimeKind: RuntimeKind) =>
    [AGENT_ASSETS_KEY, "list", SKIPPED_QUERY_KEY_SEGMENT, runtimeKind] as const,
  mcpConnections: (
    runtimeKind: RuntimeKind,
    scope: AgentAssetScope,
    workingDirectory?: string | null,
  ) =>
    workingDirectory
      ? ([
          AGENT_ASSETS_KEY,
          "mcp-connections",
          runtimeKind,
          scope.runnerId,
          scopeKey(scope),
          workingDirectory,
        ] as const)
      : ([
          AGENT_ASSETS_KEY,
          "mcp-connections",
          runtimeKind,
          scope.runnerId,
          scopeKey(scope),
        ] as const),
  skippedMcpConnections: (runtimeKind: RuntimeKind) =>
    [AGENT_ASSETS_KEY, "mcp-connections", SKIPPED_QUERY_KEY_SEGMENT, runtimeKind] as const,
  sessionMcpOptions: ({
    runnerId,
    workspace,
    runtimeKind,
    runtimeProfileId,
    target,
  }: SessionMcpOptionsInput) =>
    runtimeProfileId
      ? ([
          AGENT_ASSETS_KEY,
          "session-mcp-options",
          runtimeKind,
          runnerId,
          workspace.workspaceId,
          targetKey(target),
          runtimeProfileId,
        ] as const)
      : ([
          AGENT_ASSETS_KEY,
          "session-mcp-options",
          runtimeKind,
          runnerId,
          workspace.workspaceId,
          targetKey(target),
        ] as const),
  matchesRuntimeKind: (key: QueryKey, runtimeKind: RuntimeKind): boolean =>
    key[0] === AGENT_ASSETS_KEY && key[2] === runtimeKind,
};
