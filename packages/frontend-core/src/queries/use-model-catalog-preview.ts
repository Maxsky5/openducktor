import type { RuntimeProfileId } from "@openducktor/contracts";
import { useMemo } from "react";
import { useRuntimeAvailabilityContext } from "../app-state/app-state-contexts";
import { useHostClient } from "../connection/client-connection-react";
import { useHostRuntimeProfiles } from "../sessions/session-contexts";
import type { WorkspaceCheckoutRef } from "../workspaces/workspace-runner";
import {
  deriveActiveRuntimeProfileTargets,
  type RuntimeCatalogProfileTarget,
  useRuntimeModelCatalogs,
} from "./use-runtime-model-catalogs";

const NO_PROFILE_IDS: readonly RuntimeProfileId[] = [];

export function useModelCatalogPreview(checkout: WorkspaceCheckoutRef | null, active: boolean) {
  const runtime = useRuntimeAvailabilityContext(checkout?.runnerId);
  const hostProfiles = useHostRuntimeProfiles(checkout?.runnerId);
  const host = useHostClient();
  const runtimeProfiles = useMemo<RuntimeCatalogProfileTarget[]>(
    () =>
      deriveActiveRuntimeProfileTargets(
        hostProfiles,
        runtime.availableRuntimeDefinitions.map((definition) => definition.kind),
        { includeExecutablePath: true },
      ),
    [hostProfiles, runtime.availableRuntimeDefinitions],
  );
  const enabledProfileIds = useMemo(
    () => (active ? runtimeProfiles.map((profile) => profile.runtimeProfileId) : NO_PROFILE_IDS),
    [active, runtimeProfiles],
  );
  const { resources } = useRuntimeModelCatalogs({
    checkout,
    runtimeProfiles,
    enabledProfileIds,
    agentRuntimes: runtime.agentRuntimes,
    loadPreviewModels: host.agentRuntimePreviewModels,
  });
  return { runtime, resources, runtimeProfiles, hostProfiles };
}
