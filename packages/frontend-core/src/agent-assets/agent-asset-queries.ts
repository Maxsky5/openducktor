import {
  AGENT_ASSET_RUNTIME_KINDS,
  type AgentAssetKind,
  RUNTIME_DESCRIPTORS_BY_KIND,
  type RuntimeAgentAssets,
  type RuntimeKind,
  type RuntimeMcpConnections,
  type AgentAssetScope,
  type WorkspaceRecord,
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
import { readRuntimeProfileReadiness } from "../lib/runtime-readiness";
import { useHostRuntimeStatusContext } from "../sessions/session-contexts";
import { runtimeCatalogQueryKeys } from "../queries/runtime-catalog";
import { agentAssetQueryKeys } from "./agent-asset-query-keys";
import { type AgentAssetRuntimeSnapshot, toAgentAssetRuntimeSnapshot } from "./agent-asset-rows";
import { useSharedValue } from "../lib/use-shared-value";
import { useRunnerSelection } from "../queries/runners";
import { skippedQueryOptions } from "../queries/skipped-query";

const AGENT_ASSET_STALE_TIME_MS = 0;

const agentAssetListQueryOptions = (runtimeKind: RuntimeKind, scope: AgentAssetScope | null) =>
  scope === null
    ? skippedQueryOptions<RuntimeAgentAssets, QueryKey>({
        queryKey: agentAssetQueryKeys.skippedList(runtimeKind),
        staleTime: AGENT_ASSET_STALE_TIME_MS,
      })
    : queryOptions<RuntimeAgentAssets, Error, RuntimeAgentAssets, QueryKey>({
        queryKey: agentAssetQueryKeys.list(runtimeKind, scope),
        queryFn: ({ client }) => connectionHost(client).agentAssetsList({ ...scope, runtimeKind }),
        staleTime: AGENT_ASSET_STALE_TIME_MS,
        retry: false,
      });

export const agentAssetMcpConnectionsQueryOptions = (
  runtimeKind: RuntimeKind,
  scope: AgentAssetScope | null,
  workingDirectory?: string | null,
) =>
  scope === null
    ? skippedQueryOptions<RuntimeMcpConnections, QueryKey>({
        queryKey: agentAssetQueryKeys.skippedMcpConnections(runtimeKind),
        staleTime: AGENT_ASSET_STALE_TIME_MS,
      })
    : queryOptions<RuntimeMcpConnections, Error, RuntimeMcpConnections, QueryKey>({
        queryKey: agentAssetQueryKeys.mcpConnections(runtimeKind, scope, workingDirectory),
        queryFn: ({ client }) =>
          connectionHost(client).agentAssetsMcpConnections(
            workingDirectory
              ? { ...scope, runtimeKind, workingDirectory }
              : { ...scope, runtimeKind },
          ),
        staleTime: AGENT_ASSET_STALE_TIME_MS,
        retry: false,
      });

/**
 * The asset scope of a workspace on the runner of its checkout, or of the user on the runner of
 * the host process. Null while the runner list loads or when the workspace has no checkout.
 */
export const useAgentAssetScope = (
  workspace: Pick<WorkspaceRecord, "workspaceId" | "checkouts"> | null,
): AgentAssetScope | null => {
  const selected = useRunnerSelection();
  const runnerId = selected.ready ? selected.runnerId : null;
  const workspaceId = workspace?.checkouts.some(
    (entry) => entry.runnerId === runnerId && entry.checkout,
  )
    ? workspace.workspaceId
    : null;
  return useMemo(
    () =>
      runnerId === null
        ? null
        : { runnerId, workspace: workspaceId === null ? null : { workspaceId } },
    [runnerId, workspaceId],
  );
};

const dataAndError = <T>(results: UseQueryResult<T, Error>[]) =>
  results.map(({ data, error }) => ({ data, error }));

/** The asset reads of `scope`. A null scope reads nothing. */
export const useAgentAssetSnapshots = (
  scope: AgentAssetScope | null,
): AgentAssetRuntimeSnapshot[] => {
  const runtimeStatus = useHostRuntimeStatusContext(scope?.runnerId);
  const gates = useSharedValue(
    useMemo(
      () =>
        AGENT_ASSET_RUNTIME_KINDS.map((runtimeKind) => ({
          readiness: readRuntimeProfileReadiness(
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
      ...agentAssetListQueryOptions(runtimeKind, scope),
      enabled: scope !== null && gates[index]?.readiness.state === "ready",
    })),
    combine: dataAndError,
  });
  const connections = useQueries({
    queries: AGENT_ASSET_RUNTIME_KINDS.map((runtimeKind, index) => ({
      ...agentAssetMcpConnectionsQueryOptions(runtimeKind, scope),
      enabled: scope !== null && gates[index]?.readiness.state === "ready",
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
