import type {
  RuntimeKind,
  RuntimeProfileId,
  SessionMcpOptionsTarget,
  WorkspaceRef,
} from "@openducktor/contracts";
import type { QueryKey } from "@tanstack/react-query";

const AGENT_ASSETS_KEY = "agent-assets";

const scopeKey = (workspace: WorkspaceRef | null): string => workspace?.workspaceId ?? "user";

const targetKey = (target: SessionMcpOptionsTarget): string =>
  "workingDirectory" in target
    ? `dir:${target.workingDirectory ?? ""}`
    : `task:${target.taskId}:${target.role}`;

export const agentAssetQueryKeys = {
  all: [AGENT_ASSETS_KEY] as const,
  lists: [AGENT_ASSETS_KEY, "list"] as const,
  allMcpConnections: [AGENT_ASSETS_KEY, "mcp-connections"] as const,
  allSessionMcpOptions: [AGENT_ASSETS_KEY, "session-mcp-options"] as const,
  list: (runtimeKind: RuntimeKind, workspace: WorkspaceRef | null) =>
    [AGENT_ASSETS_KEY, "list", runtimeKind, scopeKey(workspace)] as const,
  mcpConnections: (
    runtimeKind: RuntimeKind,
    workspace: WorkspaceRef | null,
    workingDirectory?: string | null,
  ) =>
    workingDirectory
      ? ([
          AGENT_ASSETS_KEY,
          "mcp-connections",
          runtimeKind,
          scopeKey(workspace),
          workingDirectory,
        ] as const)
      : ([AGENT_ASSETS_KEY, "mcp-connections", runtimeKind, scopeKey(workspace)] as const),
  sessionMcpOptions: (
    runtimeKind: RuntimeKind,
    workspace: WorkspaceRef | null,
    target: SessionMcpOptionsTarget,
    runtimeProfileId?: RuntimeProfileId | undefined,
  ) =>
    runtimeProfileId
      ? ([
          AGENT_ASSETS_KEY,
          "session-mcp-options",
          runtimeKind,
          scopeKey(workspace),
          targetKey(target),
          runtimeProfileId,
        ] as const)
      : ([
          AGENT_ASSETS_KEY,
          "session-mcp-options",
          runtimeKind,
          scopeKey(workspace),
          targetKey(target),
        ] as const),
  matchesRuntimeKind: (key: QueryKey, runtimeKind: RuntimeKind): boolean =>
    key[0] === AGENT_ASSETS_KEY && key[2] === runtimeKind,
};
