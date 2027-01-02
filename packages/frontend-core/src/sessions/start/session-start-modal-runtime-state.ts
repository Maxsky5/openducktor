import type { WorkspaceCheckoutRef } from "../../workspaces/workspace-runner";
import {
  runtimeDescriptorForProfile,
  type RuntimeDescriptor,
  type RuntimeKind,
  type RuntimeProfileId,
} from "@openducktor/contracts";
import type {
  AgentModelCatalog,
  AgentRuntimeCatalog,
  AgentSessionStartMode,
} from "@openducktor/core";
import { useMemo, useState } from "react";
import type { RuntimeCatalogRef } from "../../queries/runtime-catalog";
import {
  filterRuntimeDefinitionsForStartMode,
  findRuntimeDefinition,
} from "../../lib/agent-runtime";
import {
  deriveActiveRuntimeProfileTargets,
  type RuntimeCatalogProfileTarget,
  type RuntimeModelCatalogQueryResource,
  useRuntimeModelCatalogs,
} from "../../queries/use-runtime-model-catalogs";
import { useHostRuntimeProfiles } from "../session-contexts";

type UseSessionStartModalRuntimeStateArgs = {
  defaultRuntimeProfileId?: RuntimeProfileId | null | undefined;
  lockedRuntimeProfileId?: RuntimeProfileId | null | undefined;
  isOpen: boolean;
  loadRuntimeCatalog: (runtimeRef: RuntimeCatalogRef) => Promise<AgentRuntimeCatalog>;
  runtimeDefinitions: RuntimeDescriptor[];
  selectedStartMode: AgentSessionStartMode;
  workspaceCheckout: WorkspaceCheckoutRef | null;
};

type UseSessionStartModalRuntimeStateResult = {
  catalog: AgentModelCatalog | null;
  catalogResources: RuntimeModelCatalogQueryResource[];
  catalogError: string | null;
  isCatalogLoading: boolean;
  eligibleRuntimeDefinitions: RuntimeDescriptor[];
  eligibleRuntimeProfiles: RuntimeCatalogProfileTarget[];
  selectedRuntimeDescriptor: RuntimeDescriptor | null;
  selectedRuntimeKind: RuntimeKind | null;
  selectedRuntimeProfileId: RuntimeProfileId | null;
  setRequestedRuntimeKind: (runtimeKind: RuntimeKind | null) => void;
  setRequestedRuntimeProfileId: (runtimeProfileId: RuntimeProfileId | null) => void;
};

const EMPTY_PROFILE_IDS: RuntimeProfileId[] = [];

function resolveSelectedStartModalProfile({
  eligibleRuntimeProfiles,
  lockedRuntimeProfileId,
  requestedRuntimeProfileId,
  requestedRuntimeKind,
  defaultRuntimeProfileId,
}: {
  eligibleRuntimeProfiles: readonly RuntimeCatalogProfileTarget[];
  lockedRuntimeProfileId: RuntimeProfileId | null;
  requestedRuntimeProfileId: RuntimeProfileId | null;
  requestedRuntimeKind: RuntimeKind | null;
  defaultRuntimeProfileId: RuntimeProfileId | null;
}): RuntimeCatalogProfileTarget | null {
  if (lockedRuntimeProfileId) {
    return (
      eligibleRuntimeProfiles.find(
        (profile) => profile.runtimeProfileId === lockedRuntimeProfileId,
      ) ?? null
    );
  }
  if (requestedRuntimeProfileId) {
    const requested = eligibleRuntimeProfiles.find(
      (profile) => profile.runtimeProfileId === requestedRuntimeProfileId,
    );
    return requested ?? null;
  }
  if (requestedRuntimeKind) {
    const byRequestedKind = eligibleRuntimeProfiles.find(
      (profile) => profile.runtimeKind === requestedRuntimeKind,
    );
    return byRequestedKind ?? null;
  }
  if (defaultRuntimeProfileId) {
    return (
      eligibleRuntimeProfiles.find(
        (profile) => profile.runtimeProfileId === defaultRuntimeProfileId,
      ) ?? null
    );
  }
  return null;
}

function resolveEnabledStartProfileIds(
  isOpen: boolean,
  selectedStartMode: AgentSessionStartMode,
  reuseNeedsSpeedCatalog: boolean,
  selectedRuntimeProfileId: RuntimeProfileId | null,
  eligibleProfileIds: readonly RuntimeProfileId[],
): readonly RuntimeProfileId[] {
  if (!isOpen) return EMPTY_PROFILE_IDS;
  if (selectedStartMode === "reuse") {
    return reuseNeedsSpeedCatalog && selectedRuntimeProfileId
      ? [selectedRuntimeProfileId]
      : EMPTY_PROFILE_IDS;
  }
  return eligibleProfileIds;
}

function resolveSelectedCatalogState(
  catalogResources: readonly RuntimeModelCatalogQueryResource[],
  selectedRuntimeProfileId: RuntimeProfileId | null,
  isOpen: boolean,
  selectedStartMode: AgentSessionStartMode,
  reuseNeedsSpeedCatalog: boolean,
) {
  const selectedResource = selectedRuntimeProfileId
    ? (catalogResources.find(
        (resource) => resource.runtimeProfileId === selectedRuntimeProfileId,
      ) ?? null)
    : null;
  return {
    catalog: selectedResource?.catalog ?? null,
    // A cached catalog stays usable after a failed refresh. The picker shows the error.
    catalogError: selectedResource?.catalog ? null : (selectedResource?.error ?? null),
    isCatalogLoading:
      isOpen &&
      (selectedStartMode !== "reuse" || reuseNeedsSpeedCatalog) &&
      selectedRuntimeProfileId !== null &&
      selectedResource?.isLoading === true,
  };
}

export function useSessionStartModalRuntimeState({
  defaultRuntimeProfileId = null,
  lockedRuntimeProfileId = null,
  isOpen,
  loadRuntimeCatalog,
  runtimeDefinitions,
  selectedStartMode,
  workspaceCheckout,
}: UseSessionStartModalRuntimeStateArgs): UseSessionStartModalRuntimeStateResult {
  const [requestedRuntimeKind, setRequestedRuntimeKind] = useState<RuntimeKind | null>(null);
  const [requestedRuntimeProfileId, setRequestedRuntimeProfileId] =
    useState<RuntimeProfileId | null>(null);
  const allProfiles = useHostRuntimeProfiles(workspaceCheckout?.runnerId);

  const eligibleRuntimeDefinitions = useMemo(() => {
    const locked = allProfiles.find(
      (entry) => entry.id === lockedRuntimeProfileId && !entry.removed,
    );
    return filterRuntimeDefinitionsForStartMode(
      runtimeDefinitions.map((definition) =>
        runtimeDescriptorForProfile(definition, locked?.status),
      ),
      selectedStartMode,
    );
  }, [allProfiles, lockedRuntimeProfileId, runtimeDefinitions, selectedStartMode]);

  const eligibleRuntimeProfiles = useMemo<RuntimeCatalogProfileTarget[]>(() => {
    const profiles = deriveActiveRuntimeProfileTargets(
      allProfiles,
      eligibleRuntimeDefinitions.map((runtime) => runtime.kind),
    );
    return lockedRuntimeProfileId
      ? profiles.filter((profile) => profile.runtimeProfileId === lockedRuntimeProfileId)
      : profiles;
  }, [allProfiles, eligibleRuntimeDefinitions, lockedRuntimeProfileId]);

  const selectedProfile = useMemo<RuntimeCatalogProfileTarget | null>(
    () =>
      resolveSelectedStartModalProfile({
        eligibleRuntimeProfiles,
        lockedRuntimeProfileId,
        requestedRuntimeProfileId,
        requestedRuntimeKind,
        defaultRuntimeProfileId,
      }),
    [
      defaultRuntimeProfileId,
      eligibleRuntimeProfiles,
      lockedRuntimeProfileId,
      requestedRuntimeKind,
      requestedRuntimeProfileId,
    ],
  );

  const selectedRuntimeKind = selectedProfile?.runtimeKind ?? null;
  const selectedRuntimeProfileId = selectedProfile?.runtimeProfileId ?? null;
  const selectedRuntimeDescriptor = useMemo(
    () =>
      selectedRuntimeKind
        ? findRuntimeDefinition(eligibleRuntimeDefinitions, selectedRuntimeKind)
        : null,
    [eligibleRuntimeDefinitions, selectedRuntimeKind],
  );

  const eligibleProfileIds = useMemo(
    () => eligibleRuntimeProfiles.map((profile) => profile.runtimeProfileId),
    [eligibleRuntimeProfiles],
  );
  // The catalog hook reads each requested profile only when that profile is ready.
  const reuseNeedsSpeedCatalog =
    selectedStartMode === "reuse" &&
    selectedRuntimeKind !== null &&
    selectedRuntimeDescriptor?.capabilities.speed.support !== "none";
  const enabledProfileIds = useMemo(
    () =>
      resolveEnabledStartProfileIds(
        isOpen,
        selectedStartMode,
        reuseNeedsSpeedCatalog,
        selectedRuntimeProfileId,
        eligibleProfileIds,
      ),
    [
      eligibleProfileIds,
      isOpen,
      reuseNeedsSpeedCatalog,
      selectedRuntimeProfileId,
      selectedStartMode,
    ],
  );
  const { resources: catalogResources } = useRuntimeModelCatalogs({
    checkout: workspaceCheckout,
    runtimeProfiles: eligibleRuntimeProfiles,
    enabledProfileIds,
    loadRuntimeCatalog,
  });
  return {
    ...resolveSelectedCatalogState(
      catalogResources,
      selectedRuntimeProfileId,
      isOpen,
      selectedStartMode,
      reuseNeedsSpeedCatalog,
    ),
    catalogResources,
    eligibleRuntimeDefinitions,
    eligibleRuntimeProfiles,
    selectedRuntimeDescriptor,
    selectedRuntimeKind,
    selectedRuntimeProfileId,
    setRequestedRuntimeKind,
    setRequestedRuntimeProfileId,
  };
}
