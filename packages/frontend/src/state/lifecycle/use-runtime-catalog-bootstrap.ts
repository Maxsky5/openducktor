import type { RuntimeDescriptor } from "@openducktor/contracts";
import type { AgentRuntimeCatalog, RuntimeWorkingDirectoryRef } from "@openducktor/core";
import { useQueryClient } from "@tanstack/react-query";
import { useEffect } from "react";
import {
  readRuntimeKindReadiness,
  type RuntimeStatusReadinessInput,
} from "@openducktor/frontend-core/lib/runtime-readiness";
import { runtimeCatalogQueryOptions } from "@openducktor/frontend-core/queries/runtime-catalog";
import { checkoutRuntimeRef } from "@openducktor/frontend-core/sessions/agent-orchestrator/support/session-runtime-ref";
import { useWorkspaceCheckout } from "@openducktor/frontend-core/workspaces/use-workspace-checkout";
import type { ActiveWorkspace } from "@/types/state-slices";

type UseRuntimeCatalogBootstrapArgs = {
  activeWorkspace: ActiveWorkspace | null;
  availableRuntimeDefinitions: RuntimeDescriptor[];
  runtimeStatus: RuntimeStatusReadinessInput;
  loadRepoRuntimeCatalog: (runtimeRef: RuntimeWorkingDirectoryRef) => Promise<AgentRuntimeCatalog>;
};

/** Prefetches the selected workspace catalog of each kind that is currently ready in the host. */
export function useRuntimeCatalogBootstrap({
  activeWorkspace,
  availableRuntimeDefinitions,
  runtimeStatus,
  loadRepoRuntimeCatalog,
}: UseRuntimeCatalogBootstrapArgs): void {
  const queryClient = useQueryClient();
  const checkout = useWorkspaceCheckout(activeWorkspace);

  useEffect(() => {
    // A workspace without a checkout on this computer has no runtime to read.
    if (checkout === null) {
      return;
    }
    for (const definition of availableRuntimeDefinitions) {
      if (readRuntimeKindReadiness(runtimeStatus, definition).state !== "ready") {
        continue;
      }
      void queryClient.prefetchQuery(
        runtimeCatalogQueryOptions(
          checkoutRuntimeRef(checkout, { runtimeKind: definition.kind }),
          loadRepoRuntimeCatalog,
        ),
      );
    }
  }, [availableRuntimeDefinitions, checkout, loadRepoRuntimeCatalog, queryClient, runtimeStatus]);
}
