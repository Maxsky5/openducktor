import {
  AGENT_ASSET_RUNTIME_KINDS,
  type AgentAssetKind,
  RUNTIME_DESCRIPTORS_BY_KIND,
  type RuntimeAgentAssets,
  type RuntimeKind,
  type RuntimeMcpConnections,
  type WorkspaceRef,
} from "@openducktor/contracts";
import {
  type QueryClient,
  type QueryKey,
  queryOptions,
  type UseQueryResult,
  useQueries,
} from "@tanstack/react-query";
import { useMemo } from "react";
import { connectionHost } from "../connection/client-connection";
import { readRuntimeKindReadiness } from "../lib/runtime-readiness";
import { useHostRuntimeStatusContext } from "../sessions/session-contexts";
import { runtimeCatalogQueryKeys } from "../queries/runtime-catalog";
import { agentAssetQueryKeys } from "./agent-asset-query-keys";
import { type AgentAssetRuntimeSnapshot, toAgentAssetRuntimeSnapshot } from "./agent-asset-rows";
import { useSharedValue } from "../lib/use-shared-value";

const AGENT_ASSET_STALE_TIME_MS = 0;

const toWorkspaceRef = (workspace: WorkspaceRef | null): WorkspaceRef | null =>
  workspace ? { workspaceId: workspace.workspaceId, repoPath: workspace.repoPath } : null;

const agentAssetListQueryOptions = (runtimeKind: RuntimeKind, workspace: WorkspaceRef | null) => {
  const workspaceRef = toWorkspaceRef(workspace);
  return queryOptions<RuntimeAgentAssets, Error>({
    queryKey: agentAssetQueryKeys.list(runtimeKind, workspaceRef),
    queryFn: ({ client }) =>
      connectionHost(client).agentAssetsList({ workspace: workspaceRef, runtimeKind }),
    staleTime: AGENT_ASSET_STALE_TIME_MS,
    retry: false,
  });
};

export const agentAssetMcpConnectionsQueryOptions = (
  runtimeKind: RuntimeKind,
  workspace: WorkspaceRef | null,
  workingDirectory?: string | null,
) => {
  const workspaceRef = toWorkspaceRef(workspace);
  return queryOptions<RuntimeMcpConnections, Error>({
    queryKey: agentAssetQueryKeys.mcpConnections(runtimeKind, workspaceRef, workingDirectory),
    queryFn: ({ client }) =>
      connectionHost(client).agentAssetsMcpConnections(
        workingDirectory
          ? { workspace: workspaceRef, runtimeKind, workingDirectory }
          : { workspace: workspaceRef, runtimeKind },
      ),
    staleTime: AGENT_ASSET_STALE_TIME_MS,
    retry: false,
  });
};

const dataAndError = <T>(results: UseQueryResult<T, Error>[]) =>
  results.map(({ data, error }) => ({ data, error }));

export const useAgentAssetSnapshots = (
  workspace: WorkspaceRef | null,
): AgentAssetRuntimeSnapshot[] => {
  const runtimeStatus = useHostRuntimeStatusContext();
  const gates = useSharedValue(
    useMemo(
      () =>
        AGENT_ASSET_RUNTIME_KINDS.map((runtimeKind) => ({
          readiness: readRuntimeKindReadiness(
            runtimeStatus,
            RUNTIME_DESCRIPTORS_BY_KIND[runtimeKind],
          ),
          disabled: runtimeStatus.statusByKind[runtimeKind]?.state === "disabled",
        })),
      [runtimeStatus],
    ),
  );
  const lists = useQueries({
    queries: AGENT_ASSET_RUNTIME_KINDS.map((runtimeKind, index) => ({
      ...agentAssetListQueryOptions(runtimeKind, workspace),
      enabled: gates[index]?.readiness.state === "ready",
    })),
    combine: dataAndError,
  });
  const connections = useQueries({
    queries: AGENT_ASSET_RUNTIME_KINDS.map((runtimeKind, index) => ({
      ...agentAssetMcpConnectionsQueryOptions(runtimeKind, workspace),
      enabled: gates[index]?.readiness.state === "ready",
    })),
    combine: dataAndError,
  });
  return useSharedValue(
    useMemo(
      () =>
        AGENT_ASSET_RUNTIME_KINDS.flatMap((runtimeKind, index) => {
          const gate = gates[index];
          const list = lists[index];
          const connection = connections[index];
          return gate && !gate.disabled && list && connection
            ? [
                toAgentAssetRuntimeSnapshot({
                  runtimeKind,
                  readiness: gate.readiness,
                  list,
                  connections: connection,
                }),
              ]
            : [];
        }),
      [gates, lists, connections],
    ),
  );
};

export const invalidateAgentAssetReads = async (
  queryClient: QueryClient,
  kind: AgentAssetKind,
  runtimeKind?: RuntimeKind,
): Promise<void> => {
  const ofRuntime = ({ queryKey }: { queryKey: QueryKey }) =>
    runtimeKind === undefined || agentAssetQueryKeys.matchesRuntimeKind(queryKey, runtimeKind);
  void queryClient.invalidateQueries({
    queryKey: runtimeCatalogQueryKeys.allCatalogs,
    predicate: ({ queryKey }) =>
      runtimeKind === undefined ||
      runtimeCatalogQueryKeys.matchesCatalogRuntimeKind(queryKey, runtimeKind),
  });
  await queryClient.invalidateQueries({
    queryKey: agentAssetQueryKeys.lists,
    predicate: ofRuntime,
  });
  if (kind === "mcp_server") {
    void queryClient.invalidateQueries({
      queryKey: agentAssetQueryKeys.allMcpConnections,
      predicate: ofRuntime,
    });
    void queryClient.invalidateQueries({
      queryKey: agentAssetQueryKeys.allSessionMcpOptions,
      predicate: ofRuntime,
    });
  }
};

export const invalidateAgentAssetReadsOfRuntime = (
  queryClient: QueryClient,
  runtimeKind: RuntimeKind,
): Promise<void> =>
  queryClient.invalidateQueries({
    predicate: ({ queryKey }) => agentAssetQueryKeys.matchesRuntimeKind(queryKey, runtimeKind),
  });

export const refreshAgentAssetReads = (queryClient: QueryClient): Promise<void> =>
  queryClient.refetchQueries({ queryKey: agentAssetQueryKeys.all, type: "active" });
