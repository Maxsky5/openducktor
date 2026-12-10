import {
  RUNTIME_DESCRIPTORS_BY_KIND,
  type RuntimeKind,
  type RuntimeMcpConnection,
  type RuntimeMcpConnections,
  type RuntimeProfileId,
  type SessionLiveMcpServersResponse,
  type SessionMcpOptionsInput,
  type SessionMcpOptionsResponse,
  type SessionMcpOptionsTarget,
  type SessionMcpServerOverrides,
  type WorkspaceRef,
} from "@openducktor/contracts";
import type { AgentSessionStartMode, SessionRef } from "@openducktor/core";
import {
  keepPreviousData,
  queryOptions,
  skipToken,
  useQuery,
  useQueryClient,
} from "@tanstack/react-query";
import { useCallback, useMemo, useState } from "react";
import { agentAssetMcpConnectionsQueryOptions } from "../agent-assets/agent-asset-queries";
import { agentAssetQueryKeys } from "../agent-assets/agent-asset-query-keys";
import { connectionHost } from "../connection/client-connection";
import type { SessionStartModalModel } from "../sessions/start/session-start-modal-model";
import { useSessionMcpCapability } from "./session-mcp-capabilities";
import { compactSessionMcpOverrides } from "./session-mcp-overrides";

const SESSION_MCP_OPTIONS_STALE_TIME_MS = 60_000;
const SESSION_MCP_CONNECTIONS_STALE_TIME_MS = 30_000;
const SESSION_MCP_LIVE_STALE_TIME_MS = 15_000;

export const sessionMcpQueryKeys = {
  liveServers: (ref: SessionRef) =>
    [
      "session-mcp",
      "live-servers",
      ref.repoPath,
      ref.runtimeKind,
      ref.workingDirectory,
      ref.externalSessionId,
    ] as const,
};

const toWorkspaceRef = (workspace: WorkspaceRef): WorkspaceRef => ({
  workspaceId: workspace.workspaceId,
  repoPath: workspace.repoPath,
});

export const sessionMcpOptionsQueryOptions = ({
  workspace,
  runtimeKind,
  runtimeProfileId,
  target,
}: {
  workspace: WorkspaceRef;
  runtimeKind: RuntimeKind;
  runtimeProfileId?: RuntimeProfileId | undefined;
  target: SessionMcpOptionsTarget;
}) => {
  const workspaceRef = toWorkspaceRef(workspace);
  return queryOptions<SessionMcpOptionsResponse, Error>({
    queryKey: agentAssetQueryKeys.sessionMcpOptions(
      runtimeKind,
      workspaceRef,
      target,
      runtimeProfileId,
    ),
    queryFn: ({ client }) => {
      const input: SessionMcpOptionsInput = {
        workspace: workspaceRef,
        runtimeKind,
        target,
      };
      if (runtimeProfileId) input.runtimeProfileId = runtimeProfileId;
      return connectionHost(client).sessionMcpOptions(input);
    },
    staleTime: SESSION_MCP_OPTIONS_STALE_TIME_MS,
    placeholderData: keepPreviousData,
    retry: false,
  });
};

export const sessionLiveMcpServersQueryOptions = (ref: SessionRef) => {
  const sessionRef: SessionRef = {
    repoPath: ref.repoPath,
    runtimeKind: ref.runtimeKind,
    workingDirectory: ref.workingDirectory,
    externalSessionId: ref.externalSessionId,
  };
  return queryOptions<SessionLiveMcpServersResponse, Error>({
    queryKey: sessionMcpQueryKeys.liveServers(sessionRef),
    queryFn: ({ client }) => connectionHost(client).agentRuntimeLoadSessionMcpServers(sessionRef),
    staleTime: SESSION_MCP_LIVE_STALE_TIME_MS,
    placeholderData: keepPreviousData,
    retry: false,
  });
};

const EMPTY_CONNECTIONS_MAP: ReadonlyMap<string, RuntimeMcpConnection> = new Map();

const indexConnections = (
  data: RuntimeMcpConnections | undefined,
): ReadonlyMap<string, RuntimeMcpConnection> => {
  if (!data || data.servers.length === 0) return EMPTY_CONNECTIONS_MAP;
  return new Map(data.servers.map((connection) => [connection.name, connection]));
};

const supportsRuntimeMcpStatus = (runtimeKind: RuntimeKind | null): boolean =>
  runtimeKind !== null &&
  RUNTIME_DESCRIPTORS_BY_KIND[runtimeKind].capabilities.optionalSurfaces.supportsMcpStatus;

/** Daemon-backed runtimes answer MCP connection status via RPC without spawning a throwaway CLI. */
const supportsFastPreSessionMcpStatus = (runtimeKind: RuntimeKind | null): boolean =>
  runtimeKind === "opencode" || runtimeKind === "codex";

export const useSessionMcpOptions = ({
  workspace,
  runtimeKind,
  runtimeProfileId,
  target,
  enabled = true,
  loadConnections = true,
}: {
  workspace: WorkspaceRef | null;
  runtimeKind: RuntimeKind | null;
  runtimeProfileId?: RuntimeProfileId | undefined;
  target: SessionMcpOptionsTarget | null;
  enabled?: boolean;
  loadConnections?: boolean;
}) => {
  const supported = useSessionMcpCapability();
  const canQuery = supported && enabled;

  const optionsQuery = useQuery(
    workspace !== null && runtimeKind !== null && target !== null
      ? {
          ...sessionMcpOptionsQueryOptions({ workspace, runtimeKind, runtimeProfileId, target }),
          enabled: canQuery,
        }
      : {
          queryKey: ["session-mcp", "options-disabled"] as const,
          queryFn: skipToken,
        },
  );

  const knownDirectory =
    workspace !== null && target !== null && "workingDirectory" in target
      ? (target.workingDirectory ?? workspace.repoPath)
      : (optionsQuery.data?.workingDirectory ?? null);
  const connectionsQuery = useQuery(
    workspace !== null &&
      runtimeKind !== null &&
      supportsFastPreSessionMcpStatus(runtimeKind) &&
      knownDirectory !== null
      ? {
          ...agentAssetMcpConnectionsQueryOptions(runtimeKind, workspace, knownDirectory),
          staleTime: SESSION_MCP_CONNECTIONS_STALE_TIME_MS,
          placeholderData: keepPreviousData,
          enabled: canQuery && loadConnections,
        }
      : {
          queryKey: ["session-mcp", "connections-disabled"] as const,
          queryFn: skipToken,
        },
  );

  const connectionsByName = useMemo(
    () => indexConnections(connectionsQuery.data),
    [connectionsQuery.data],
  );

  return { supported, optionsQuery, connectionsQuery, connectionsByName };
};

export const useSessionLiveMcpServers = ({
  session,
  enabled,
}: {
  session: SessionRef | null;
  enabled: boolean;
}) => {
  const supported = useSessionMcpCapability();
  const supportsMcpStatus = session !== null && supportsRuntimeMcpStatus(session.runtimeKind);
  const query = useQuery(
    session !== null && supportsMcpStatus
      ? { ...sessionLiveMcpServersQueryOptions(session), enabled: supported && enabled }
      : {
          queryKey: ["session-mcp", "live-disabled"] as const,
          queryFn: skipToken,
        },
  );
  return { supported, supportsMcpStatus, query };
};

/**
 * Paired read-only session MCP queries for desktop, web, and mobile: uses live runtime status when
 * the runtime supports it and falls back to static global config (Antigravity) otherwise.
 */
export const useReadOnlySessionMcp = ({
  workspace,
  session,
  enabled,
}: {
  workspace: WorkspaceRef | null;
  session: SessionRef;
  enabled: boolean;
}) => {
  const queryClient = useQueryClient();
  const live = useSessionLiveMcpServers({ session, enabled });
  const staticTarget = useMemo(
    () => ({ workingDirectory: session.workingDirectory }),
    [session.workingDirectory],
  );
  const staticOptions = useSessionMcpOptions({
    workspace,
    runtimeKind: session.runtimeKind,
    runtimeProfileId: session.runtimeProfileId,
    target: staticTarget,
    enabled: enabled && !live.supportsMcpStatus,
    loadConnections: false,
  });
  const prefetch = useCallback(() => {
    if (!live.supported) return;
    if (live.supportsMcpStatus) {
      void queryClient.prefetchQuery(sessionLiveMcpServersQueryOptions(session));
    } else if (workspace) {
      void queryClient.prefetchQuery(
        sessionMcpOptionsQueryOptions({
          workspace,
          runtimeKind: session.runtimeKind,
          runtimeProfileId: session.runtimeProfileId,
          target: staticTarget,
        }),
      );
    }
  }, [live.supported, live.supportsMcpStatus, queryClient, session, staticTarget, workspace]);
  return {
    supported: live.supported,
    supportsMcpStatus: live.supportsMcpStatus,
    liveQuery: live.query,
    staticQuery: staticOptions.optionsQuery,
    prefetch,
  };
};

/** Resolves the pre-start MCP options target for Task Start (`fresh` or `fork`) flows. */
export function resolveTaskStartMcpTarget(input: {
  selectedStartMode: AgentSessionStartMode;
  sourceWorkingDirectory?: string | null | undefined;
  targetWorkingDirectory?: string | null | undefined;
  taskId?: string | undefined;
  role?: string | undefined;
}): SessionMcpOptionsTarget | null {
  if (input.selectedStartMode === "reuse") return null;
  if (input.selectedStartMode === "fork") {
    return input.sourceWorkingDirectory ? { workingDirectory: input.sourceWorkingDirectory } : null;
  }
  if (input.targetWorkingDirectory) return { workingDirectory: input.targetWorkingDirectory };
  if (input.taskId && input.role) return { taskId: input.taskId, role: input.role };
  return null;
}

export type SessionStartMcpModelInput = Pick<
  SessionStartModalModel,
  | "requestId"
  | "selectedStartMode"
  | "selectedSourceSessionValue"
  | "selectedRuntimeKind"
  | "selectedModelSelection"
  | "targetWorkingDirectory"
  | "taskId"
  | "role"
> & {
  readonly existingSessionOptions: ReadonlyArray<{
    readonly value: string;
    readonly mcpServerOverrides?: SessionMcpServerOverrides | undefined;
    readonly sourceSession: { readonly workingDirectory: string };
  }>;
};

/**
 * Shared local MCP override state for Task Start (`Start fresh` / `Fork existing`) forms across
 * desktop, web, and mobile. Resets on mode, source session, runtime, profile, or request changes
 * and prefills inherited overrides when forking.
 */
export function useSessionStartMcpState(model: SessionStartMcpModelInput) {
  const supportsSessionMcp = useSessionMcpCapability();
  const selectedSourceOption = useMemo(
    () =>
      model.existingSessionOptions.find(
        (option) => option.value === model.selectedSourceSessionValue,
      ) ?? null,
    [model.existingSessionOptions, model.selectedSourceSessionValue],
  );
  const selectedProfileId = model.selectedModelSelection?.runtimeProfileId ?? "";
  const resetKey =
    model.selectedStartMode === "fork"
      ? `${model.requestId ?? ""}:fork:${model.selectedSourceSessionValue}:${model.selectedRuntimeKind ?? ""}:${selectedProfileId}:${supportsSessionMcp ? "1" : "0"}`
      : `${model.requestId ?? ""}:${model.selectedStartMode}:${model.selectedRuntimeKind ?? ""}:${selectedProfileId}:${supportsSessionMcp ? "1" : "0"}`;
  const defaultOverrides = useMemo(
    () =>
      supportsSessionMcp && model.selectedStartMode === "fork"
        ? compactSessionMcpOverrides(selectedSourceOption?.mcpServerOverrides)
        : undefined,
    [model.selectedStartMode, selectedSourceOption?.mcpServerOverrides, supportsSessionMcp],
  );
  const [prevResetKey, setPrevResetKey] = useState(resetKey);
  const [mcpServerOverrides, setMcpServerOverrides] = useState<
    SessionMcpServerOverrides | undefined
  >(defaultOverrides);
  if (prevResetKey !== resetKey) {
    setPrevResetKey(resetKey);
    setMcpServerOverrides(defaultOverrides);
  }
  const mcpTarget = useMemo(
    () =>
      resolveTaskStartMcpTarget({
        selectedStartMode: model.selectedStartMode,
        sourceWorkingDirectory: selectedSourceOption?.sourceSession.workingDirectory,
        targetWorkingDirectory: model.targetWorkingDirectory,
        taskId: model.taskId,
        role: model.role,
      }),
    [
      model.role,
      model.selectedStartMode,
      model.targetWorkingDirectory,
      model.taskId,
      selectedSourceOption?.sourceSession.workingDirectory,
    ],
  );
  return {
    mcpServerOverrides: supportsSessionMcp ? mcpServerOverrides : undefined,
    setMcpServerOverrides,
    mcpTarget,
  };
}
