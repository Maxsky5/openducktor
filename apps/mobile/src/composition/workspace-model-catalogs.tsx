import { useRuntimeDefinitionsContext } from "@openducktor/frontend-core/app-state/app-state-contexts";
import { useRuntimeCatalogBootstrap } from "@openducktor/frontend-core/queries/use-runtime-catalog-bootstrap";
import { useHostRuntimeStatusDirectory } from "@openducktor/frontend-core/sessions/session-contexts";
import { useMobileWorkspaces } from "./workspace-selection";

export function WorkspaceModelCatalogs(): null {
  const { selectedWorkspace, workspaces } = useMobileWorkspaces();
  const { runtimeDefinitions, loadRepoRuntimeCatalog } = useRuntimeDefinitionsContext();
  const runtimeStatus = useHostRuntimeStatusDirectory();
  useRuntimeCatalogBootstrap({
    workspaces,
    activeWorkspace: selectedWorkspace,
    runtimeDefinitions,
    statusForRunner: runtimeStatus.forRunner,
    loadRepoRuntimeCatalog,
  });
  return null;
}
