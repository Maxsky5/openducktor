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
import type { WorkspaceRunnerRef } from "../workspaces/workspace-runner";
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
      ref.runnerId,
      ref.workspaceId,
      ref.runtimeKind,
      ref.workingDirectory,
      ref.externalSessionId,
    ] as const,
};

/** The options of a session folder, read by the runner that owns the folder. */
export const sessionMcpOptionsQueryOptions = ({
  runnerId,
  workspaceId,
  runtimeKind,
  runtimeProfileId,
  target,
}: {
  runnerId: string;
  workspaceId: string;
  runtimeKind: RuntimeKind;
  runtimeProfileId?: RuntimeProfileId | undefined;
  target: SessionMcpOptionsTarget;
}) => {
  const input: SessionMcpOptionsInput = {
    runnerId,
    workspace: { workspaceId },
    runtimeKind,
    target,
  };
  if (runtimeProfileId) input.runtimeProfileId = runtimeProfileId;
  return queryOptions<SessionMcpOptionsResponse, Error>({
    queryKey: agentAssetQueryKeys.sessionMcpOptions(input),
    queryFn: ({ client }) => connectionHost(client).sessionMcpOptions(input),
    staleTime: SESSION_MCP_OPTIONS_STALE_TIME_MS,
    retry: false,
  });
};

export const sessionLiveMcpServersQueryOptions = (ref: SessionRef) => {
  const sessionRef: SessionRef = {
    runnerId: ref.runnerId,
    workspaceId: ref.workspaceId,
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

/** The connection status of the MCP servers of a folder, from a runtime that answers it fast. */
const useSessionMcpConnections = ({
  workspace,
  runtimeKind,
  directory,
  enabled,
}: {
  workspace: WorkspaceRunnerRef | null;
  runtimeKind: RuntimeKind | null;
  directory: string | null;
  enabled: boolean;
}) => {
  const connectionsQuery = useQuery(
    workspace !== null &&
      runtimeKind !== null &&
      supportsFastPreSessionMcpStatus(runtimeKind) &&
      directory !== null
      ? {
          ...agentAssetMcpConnectionsQueryOptions(
            runtimeKind,
            { runnerId: workspace.runnerId, workspace: { workspaceId: workspace.workspaceId } },
            directory,
          ),
          staleTime: SESSION_MCP_CONNECTIONS_STALE_TIME_MS,
          enabled,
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
  return { connectionsQuery, connectionsByName };
};

export const useSessionMcpOptions = ({
  workspace,
  runtimeKind,
  runtimeProfileId,
  target,
  enabled = true,
  loadConnections = true,
}: {
  /** An offline runner reads nothing and keeps the last options. */
  workspace: WorkspaceRunnerRef | null;
  runtimeKind: RuntimeKind | null;
  runtimeProfileId?: RuntimeProfileId | undefined;
  target: SessionMcpOptionsTarget | null;
  enabled?: boolean;
  loadConnections?: boolean;
}) => {
  const supported = useSessionMcpCapability();
  const canQuery = supported && enabled && workspace !== null && workspace.repoPath !== null;

  const optionsQuery = useQuery(
    workspace !== null && runtimeKind !== null && target !== null
      ? {
          ...sessionMcpOptionsQueryOptions({
            runnerId: workspace.runnerId,
            workspaceId: workspace.workspaceId,
            runtimeKind,
            runtimeProfileId,
            target,
          }),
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
  const connections = useSessionMcpConnections({
    workspace,
    runtimeKind,
    directory: knownDirectory,
    enabled: canQuery && loadConnections,
  });

  return { supported, optionsQuery, ...connections };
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
  session,
  enabled,
}: {
  session: SessionRef;
  enabled: boolean;
}) => {
  const queryClient = useQueryClient();
  const live = useSessionLiveMcpServers({ session, enabled });
  const { runnerId, workspaceId, runtimeKind, runtimeProfileId, workingDirectory } = session;
  const staticOptionsQueryOptions = useMemo(
    () =>
      sessionMcpOptionsQueryOptions({
        runnerId,
        workspaceId,
        runtimeKind,
        runtimeProfileId,
        target: { workingDirectory },
      }),
    [runnerId, runtimeKind, runtimeProfileId, workingDirectory, workspaceId],
  );
  const staticQuery = useQuery({
    ...staticOptionsQueryOptions,
    enabled: live.supported && enabled && !live.supportsMcpStatus,
  });
  const prefetch = useCallback(() => {
    if (!live.supported) return;
    if (live.supportsMcpStatus) {
      void queryClient.prefetchQuery(sessionLiveMcpServersQueryOptions(session));
    } else {
      void queryClient.prefetchQuery(staticOptionsQueryOptions);
    }
  }, [live.supported, live.supportsMcpStatus, queryClient, session, staticOptionsQueryOptions]);
  return {
    supported: live.supported,
    supportsMcpStatus: live.supportsMcpStatus,
    liveQuery: live.query,
    staticQuery,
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
  | "runnerChoice"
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
 * desktop, web, and mobile. Resets on runner, mode, source session, runtime, profile, or request changes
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
  const resetKey = JSON.stringify([
    model.requestId,
    model.runnerChoice?.runnerId,
    model.selectedStartMode,
    model.selectedStartMode === "fork" ? model.selectedSourceSessionValue : null,
    model.selectedRuntimeKind,
    selectedProfileId,
    supportsSessionMcp,
  ]);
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
