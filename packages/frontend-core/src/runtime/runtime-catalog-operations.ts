import type { HostClient } from "@openducktor/host-client";
import type {
  AgentFileSearchResult,
  AgentRuntimeCatalog,
  RuntimeWorkingDirectoryRef,
} from "@openducktor/core";
import type { RuntimeCatalogRef } from "../queries/runtime-catalog";

export type RuntimeCatalogOperations = {
  loadRuntimeCatalog(runtimeRef: RuntimeCatalogRef): Promise<AgentRuntimeCatalog>;
  loadRepoRuntimeFileSearch(
    runtimeRef: RuntimeWorkingDirectoryRef,
    query: string,
  ): Promise<AgentFileSearchResult[]>;
};

export const createHostRuntimeCatalogOperations = (
  hostClient: Pick<HostClient, "agentRuntimeLoadCatalog" | "agentRuntimeSearchFiles">,
): RuntimeCatalogOperations => ({
  loadRuntimeCatalog: async (runtimeRef) => hostClient.agentRuntimeLoadCatalog(runtimeRef),
  loadRepoRuntimeFileSearch: async (runtimeRef, query) =>
    hostClient.agentRuntimeSearchFiles({
      ...runtimeRef,
      query,
    }),
});
