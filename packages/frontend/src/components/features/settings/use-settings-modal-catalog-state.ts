import type { RuntimeKind, RuntimeProfileId } from "@openducktor/contracts";
import type { AgentModelCatalog } from "@openducktor/core";
import { useMemo } from "react";
import { useRuntimeDefinitionsContext } from "@openducktor/frontend-core/app-state/app-state-contexts";
import {
  deriveActiveRuntimeProfileTargets,
  findRuntimeCatalogResource,
  type RuntimeCatalogProfileTarget,
  type RuntimeModelCatalogQueryResource,
  useRuntimeModelCatalogs,
} from "@openducktor/frontend-core/queries/use-runtime-model-catalogs";
import { useHostRuntimeProfiles } from "@openducktor/frontend-core/sessions/session-contexts";
import type { WorkspaceCheckoutRef } from "@openducktor/frontend-core/workspaces/workspace-runner";

type UseSettingsModalCatalogStateArgs = {
  enabled: boolean;
  selectedCheckout: WorkspaceCheckoutRef | null;
  runtimeKinds: RuntimeKind[];
};

type SettingsModalCatalogState = {
  resources: RuntimeModelCatalogQueryResource[];
  isLoadingCatalog: boolean;
  getCatalogForRuntime: (
    runtimeKind: RuntimeKind,
    runtimeProfileId?: RuntimeProfileId,
  ) => AgentModelCatalog | null;
  getCatalogErrorForRuntime: (
    runtimeKind: RuntimeKind,
    runtimeProfileId?: RuntimeProfileId,
  ) => string | null;
  isCatalogLoadingForRuntime: (
    runtimeKind: RuntimeKind,
    runtimeProfileId?: RuntimeProfileId,
  ) => boolean;
};

const EMPTY_PROFILE_IDS: RuntimeProfileId[] = [];

export const useSettingsModalCatalogState = ({
  enabled,
  selectedCheckout,
  runtimeKinds,
}: UseSettingsModalCatalogStateArgs): SettingsModalCatalogState => {
  const { loadRepoRuntimeCatalog } = useRuntimeDefinitionsContext();
  const hostProfiles = useHostRuntimeProfiles(selectedCheckout?.runnerId);
  const runtimeProfiles = useMemo<RuntimeCatalogProfileTarget[]>(
    () => deriveActiveRuntimeProfileTargets(hostProfiles, runtimeKinds),
    [hostProfiles, runtimeKinds],
  );
  const enabledProfileIds = useMemo(
    () =>
      enabled ? runtimeProfiles.map((profile) => profile.runtimeProfileId) : EMPTY_PROFILE_IDS,
    [enabled, runtimeProfiles],
  );
  const { resources } = useRuntimeModelCatalogs({
    checkout: selectedCheckout,
    runtimeProfiles,
    enabledProfileIds,
    loadRuntimeCatalog: loadRepoRuntimeCatalog,
  });

  return {
    resources,
    isLoadingCatalog: resources.some((resource) => resource.isLoading),
    getCatalogForRuntime: (runtimeKind, runtimeProfileId) =>
      findRuntimeCatalogResource(resources, runtimeKind, runtimeProfileId)?.catalog ?? null,
    getCatalogErrorForRuntime: (runtimeKind, runtimeProfileId) =>
      findRuntimeCatalogResource(resources, runtimeKind, runtimeProfileId)?.error ?? null,
    isCatalogLoadingForRuntime: (runtimeKind, runtimeProfileId) =>
      findRuntimeCatalogResource(resources, runtimeKind, runtimeProfileId)?.isLoading ?? false,
  };
};
