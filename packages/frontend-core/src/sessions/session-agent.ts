import type { RuntimeKind, SessionKey } from "@openducktor/contracts";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { connectionHost } from "../connection/client-connection";
import { agentModelName } from "../lib/agent-model-presentation";
import {
  resolveRuntimeModelCatalogSurface,
  runtimeCatalogQueryOptions,
  skippedRuntimeCatalogQueryOptions,
} from "../queries/runtime-catalog";
import { useSessionDirectoryEntry } from "../queries/session-directory";
import { workspaceListQueryOptions } from "../queries/workspace";
import { workspaceCheckoutRef } from "../workspaces/workspace-runner";
import { checkoutRuntimeRef } from "./agent-orchestrator/support/session-runtime-ref";

/** The agent of a session: its runtime, and the name of its model when its record names one. */
export type SessionAgent = { runtimeKind: RuntimeKind; modelName: string | null };

/**
 * The agent of a session, once its directory entry loads. The model name comes from the catalog
 * of its runtime that the client already loaded for the workspace of the session. This hook starts
 * no catalog read, so a catalog that is not loaded shows the model ID.
 */
export const useSessionAgent = (address: SessionKey | null): SessionAgent | null => {
  const queryClient = useQueryClient();
  const lookup = useSessionDirectoryEntry(address);
  const entry = lookup.status === "available" ? lookup.entry : null;
  // The directory entry read already loaded the workspace list.
  const workspaces = useQuery({ ...workspaceListQueryOptions(), enabled: entry !== null });
  const workspace = workspaces.data?.find(
    (candidate) => candidate.workspaceId === address?.workspaceId,
  );
  const checkout = workspace && entry ? workspaceCheckoutRef(workspace, entry.runnerId) : null;
  const { data } = useQuery({
    ...(entry && checkout
      ? runtimeCatalogQueryOptions(
          checkoutRuntimeRef(checkout, {
            runtimeKind: entry.runtimeKind,
            runtimeProfileId: entry.runtimeProfileId,
          }),
          (runtimeRef) => connectionHost(queryClient).agentRuntimeLoadCatalog(runtimeRef),
        )
      : skippedRuntimeCatalogQueryOptions()),
    // The card shows the catalog that the workspace already loaded, and starts no read.
    enabled: false,
  });
  if (!entry) return null;
  const catalog = resolveRuntimeModelCatalogSurface(data?.models, null).catalog;
  return {
    runtimeKind: entry.runtimeKind,
    modelName: entry.model ? agentModelName(entry.model, catalog) : null,
  };
};
