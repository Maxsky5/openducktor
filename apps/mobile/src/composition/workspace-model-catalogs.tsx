import { useRuntimeAvailabilityContext } from "@openducktor/frontend-core/app-state/app-state-contexts";
import { useRuntimeModelCatalogs } from "@openducktor/frontend-core/queries/use-runtime-model-catalogs";
import { useDeferredValue, useMemo } from "react";
import { useMobileWorkspaces } from "./workspace-selection";

/**
 * Warms the model catalogs of the selected workspace after higher-priority workspace updates.
 * Sessions in other folders can use these models while their own catalog loads.
 */
export function WorkspaceModelCatalogs(): null {
  const { selectedWorkspace } = useMobileWorkspaces();
  const { availableRuntimeDefinitions, loadRepoRuntimeCatalog } = useRuntimeAvailabilityContext();
  const runtimeKinds = useMemo(
    () => availableRuntimeDefinitions.map((definition) => definition.kind),
    [availableRuntimeDefinitions],
  );
  const repoPath = selectedWorkspace?.repoPath ?? null;
  const deferredRepoPath = useDeferredValue(repoPath);
  useRuntimeModelCatalogs({
    repoPath: deferredRepoPath === repoPath ? repoPath : null,
    runtimeKinds,
    enabledRuntimeKinds: runtimeKinds,
    loadRuntimeCatalog: loadRepoRuntimeCatalog,
  });
  return null;
}
