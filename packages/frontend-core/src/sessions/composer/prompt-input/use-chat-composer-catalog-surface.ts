import type { AgentRuntimeCatalog, AgentRuntimeCatalogSurface } from "@openducktor/core";
import { useQueryClient } from "@tanstack/react-query";
import { useMemo } from "react";
import {
  retryRuntimeCatalog,
  resolveRuntimeCatalogSurface,
} from "../../../queries/runtime-catalog";
import {
  isMcpPromptReadRunning,
  useRuntimeCatalogQuery,
} from "../../../queries/use-runtime-catalog-query";
import type { RuntimeCatalogRef } from "../../../queries/runtime-catalog";
import type { ChatComposerPromptInputRuntime } from "./chat-composer-prompt-input-runtime";

type UseChatComposerCatalogSurfaceArgs<Catalog> = {
  promptInputRuntime: ChatComposerPromptInputRuntime;
  supports: boolean;
  loadRuntimeCatalog: (runtimeRef: RuntimeCatalogRef) => Promise<AgentRuntimeCatalog>;
  selectSurface: (
    catalog: AgentRuntimeCatalog | undefined,
  ) => AgentRuntimeCatalogSurface<Catalog> | undefined;
  emptyCatalog: Catalog;
};

export const useChatComposerCatalogSurface = <Catalog>({
  promptInputRuntime,
  supports,
  loadRuntimeCatalog,
  selectSurface,
  emptyCatalog,
}: UseChatComposerCatalogSurfaceArgs<Catalog>) => {
  const queryClient = useQueryClient();
  const catalogQuery = useRuntimeCatalogQuery({
    runtimeRef: promptInputRuntime.state === "available" ? promptInputRuntime.runtimeRef : null,
    loadRuntimeCatalog,
    enabled: supports,
  });
  const resolved = resolveRuntimeCatalogSurface(
    selectSurface(catalogQuery.data),
    catalogQuery.error,
  );

  let catalog = emptyCatalog;
  let error: string | null = null;
  let isLoading = false;
  if (supports && promptInputRuntime.state === "unavailable") {
    error = promptInputRuntime.error;
  } else if (supports && promptInputRuntime.state === "available") {
    catalog = resolved.catalog ?? emptyCatalog;
    error = resolved.error;
    isLoading = catalogQuery.isLoading;
  }

  // The retry reads the combined catalog, so a partial response cannot mix data
  // from two runtime instances.
  const runtimeRef =
    promptInputRuntime.state === "available" ? promptInputRuntime.runtimeRef : null;
  const retry = useMemo(
    () =>
      supports && runtimeRef !== null
        ? () => {
            void retryRuntimeCatalog({
              queryClient,
              runtimeRef,
              loadRuntimeCatalog,
            });
          }
        : null,
    [loadRuntimeCatalog, queryClient, runtimeRef, supports],
  );

  // A chat composer reads these values, so they keep their identity while they hold.
  const isMcpPromptsLoading = isMcpPromptReadRunning(catalogQuery);
  return useMemo(
    () => ({ catalog, error, isLoading, isMcpPromptsLoading, retry }),
    [isMcpPromptsLoading, catalog, error, isLoading, retry],
  );
};
