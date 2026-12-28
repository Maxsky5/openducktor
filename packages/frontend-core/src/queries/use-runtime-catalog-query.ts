import { RUNTIME_DESCRIPTORS_BY_KIND } from "@openducktor/contracts";
import type { AgentRuntimeCatalog } from "@openducktor/core";
import { type UseQueryResult, useQuery, useQueryClient } from "@tanstack/react-query";
import { useCallback } from "react";
import { readRuntimeProfileReadiness } from "../lib/runtime-readiness";
import {
  useHostRuntimeStatusContext,
  useHostRuntimeStatusDirectory,
} from "../sessions/session-contexts";
import {
  type CachedRuntimeCatalog,
  type RuntimeCatalogRef,
  runtimeCatalogQueryOptions,
  skippedRuntimeCatalogQueryOptions,
} from "./runtime-catalog";

type RuntimeCatalogLoader = (runtimeRef: RuntimeCatalogRef) => Promise<AgentRuntimeCatalog>;

/**
 * Reads the catalog of one runtime profile directory. The read starts only when the caller enables
 * it and the host reports that runtime profile as ready, so no catalog request reaches a starting
 * runtime.
 */
export function useRuntimeCatalogQuery({
  runtimeRef,
  loadRuntimeCatalog,
  enabled = true,
}: {
  runtimeRef: RuntimeCatalogRef | null;
  loadRuntimeCatalog: RuntimeCatalogLoader;
  enabled?: boolean;
}): UseQueryResult<CachedRuntimeCatalog, Error> {
  const runtimeStatus = useHostRuntimeStatusContext(runtimeRef?.runnerId);
  const runtime = runtimeRef ? RUNTIME_DESCRIPTORS_BY_KIND[runtimeRef.runtimeKind] : null;
  const isRuntimeReady =
    runtime !== null &&
    readRuntimeProfileReadiness(runtimeStatus, runtime, runtimeRef?.runtimeProfileId).state ===
      "ready";
  return useQuery({
    ...(runtimeRef
      ? runtimeCatalogQueryOptions(runtimeRef, loadRuntimeCatalog)
      : skippedRuntimeCatalogQueryOptions()),
    enabled: enabled && isRuntimeReady,
  });
}

/** True while the shown catalog misses only the prompts of MCP servers that still connect. */
export const isMcpPromptReadRunning = ({
  data,
  isFetching,
}: Pick<UseQueryResult<CachedRuntimeCatalog, Error>, "data" | "isFetching">): boolean =>
  isFetching && data?.mcpPromptsPending === true;

/** Refreshes a stale catalog in the background. It skips a runtime profile that is not ready. */
export function useRefreshStaleRuntimeCatalog(
  loadRuntimeCatalog: RuntimeCatalogLoader,
): (runtimeRef: RuntimeCatalogRef) => void {
  const queryClient = useQueryClient();
  const runtimeStatus = useHostRuntimeStatusDirectory();
  return useCallback(
    (runtimeRef) => {
      const runtime = RUNTIME_DESCRIPTORS_BY_KIND[runtimeRef.runtimeKind];
      if (
        readRuntimeProfileReadiness(
          runtimeStatus.forRunner(runtimeRef.runnerId),
          runtime,
          runtimeRef.runtimeProfileId,
        ).state !== "ready"
      ) {
        return;
      }
      void queryClient
        .fetchQuery(runtimeCatalogQueryOptions(runtimeRef, loadRuntimeCatalog))
        .catch(() => undefined);
    },
    [loadRuntimeCatalog, queryClient, runtimeStatus],
  );
}
