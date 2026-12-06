import type { RuntimeKind, SessionKey } from "@openducktor/contracts";
import { skipToken, useQuery } from "@tanstack/react-query";
import { agentModelName } from "../lib/agent-model-presentation";
import {
  type CachedRuntimeCatalog,
  resolveRuntimeModelCatalogSurface,
  runtimeCatalogQueryKeys,
} from "../queries/runtime-catalog";
import { useSessionDirectoryEntry } from "../queries/session-directory";
import { workspaceListQueryOptions } from "../queries/workspace";

/** The agent of a session: its runtime, and the name of its model when its record names one. */
export type SessionAgent = { runtimeKind: RuntimeKind; modelName: string | null };

/**
 * The agent of a session, once its directory entry loads. The model name comes from the catalog
 * of its runtime that the client already loaded for the workspace of the session. This hook starts
 * no catalog read, so a catalog that is not loaded shows the model ID.
 */
export const useSessionAgent = (address: SessionKey | null): SessionAgent | null => {
  const lookup = useSessionDirectoryEntry(address);
  const entry = lookup.status === "available" ? lookup.entry : null;
  // The directory entry read already loaded the workspace list.
  const workspaces = useQuery({ ...workspaceListQueryOptions(), enabled: entry !== null });
  const repoPath =
    workspaces.data?.find((workspace) => workspace.workspaceId === address?.workspaceId)
      ?.repoPath ?? null;
  const catalogKey =
    entry && repoPath
      ? runtimeCatalogQueryKeys.catalog({
          repoPath,
          runtimeKind: entry.runtimeKind,
          workingDirectory: repoPath,
        })
      : runtimeCatalogQueryKeys.skipped;
  const { data } = useQuery<CachedRuntimeCatalog>({ queryKey: catalogKey, queryFn: skipToken });
  if (!entry) return null;
  const catalog = resolveRuntimeModelCatalogSurface(data?.models, null).catalog;
  return {
    runtimeKind: entry.runtimeKind,
    modelName: entry.model ? agentModelName(entry.model, catalog) : null,
  };
};
