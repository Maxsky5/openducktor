import type { WorkspaceCheckoutRef } from "../../workspaces/workspace-runner";
import {
  runtimeDescriptorForProfile,
  resolveRuntimeProfileId,
  type RuntimeDescriptor,
  type RuntimeKind,
  type RuntimeProfileId,
} from "@openducktor/contracts";
import type {
  AgentModelCatalog,
  AgentRuntimeCatalog,
  AgentSessionStartMode,
  RuntimeWorkingDirectoryRef,
} from "@openducktor/core";
import { useMemo, useState } from "react";
import {
  filterRuntimeDefinitionsForStartMode,
  findRuntimeDefinition,
  resolveRuntimeKindSelection,
} from "../../lib/agent-runtime";
import {
  deriveActiveRuntimeProfileTargets,
  type RuntimeCatalogProfileTarget,
  type RuntimeModelCatalogQueryResource,
  useRuntimeModelCatalogs,
} from "../../queries/use-runtime-model-catalogs";
import { useHostRuntimeProfiles } from "../session-contexts";

type UseSessionStartModalRuntimeStateArgs = {
  initialCatalog: AgentModelCatalog | null | undefined;
  defaultRuntimeKind: RuntimeKind | null;
  defaultRuntimeProfileId?: RuntimeProfileId | null | undefined;
  lockedRuntimeProfileId?: RuntimeProfileId | null | undefined;
  isOpen: boolean;
  loadRuntimeCatalog: (runtimeRef: RuntimeWorkingDirectoryRef) => Promise<AgentRuntimeCatalog>;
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
  eligibleRuntimeDefinitions,
  lockedRuntimeProfileId,
  requestedRuntimeProfileId,
  requestedRuntimeKind,
  resolvedDefaultProfileId,
  defaultRuntimeKind,
}: {
  eligibleRuntimeProfiles: readonly RuntimeCatalogProfileTarget[];
  eligibleRuntimeDefinitions: RuntimeDescriptor[];
  lockedRuntimeProfileId: RuntimeProfileId | null;
  requestedRuntimeProfileId: RuntimeProfileId | null;
  requestedRuntimeKind: RuntimeKind | null;
  resolvedDefaultProfileId: RuntimeProfileId | null;
  defaultRuntimeKind: RuntimeKind | null;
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
    if (requested) return requested;
  }
  if (requestedRuntimeKind) {
    const byRequestedKind = eligibleRuntimeProfiles.find(
      (profile) => profile.runtimeKind === requestedRuntimeKind,
    );
    if (byRequestedKind) return byRequestedKind;
  }
  if (resolvedDefaultProfileId) {
    return (
      eligibleRuntimeProfiles.find(
        (profile) => profile.runtimeProfileId === resolvedDefaultProfileId,
      ) ?? null
    );
  }
  const fallbackKind = resolveRuntimeKindSelection({
    runtimeDefinitions: eligibleRuntimeDefinitions,
    requestedRuntimeKind: requestedRuntimeKind ?? defaultRuntimeKind,
  });
  if (!fallbackKind) return null;
  return (
    eligibleRuntimeProfiles.find((profile) => profile.runtimeKind === fallbackKind) ??
    eligibleRuntimeProfiles[0] ??
    null
  );
}

function resolveEnabledStartProfileIds(
  isOpen: boolean,
  selectedStartMode: AgentSessionStartMode,
  reuseNeedsSpeedCatalog: boolean,
  usesInitialCatalog: boolean,
  selectedRuntimeProfileId: RuntimeProfileId | null,
  eligibleProfileIds: readonly RuntimeProfileId[],
): RuntimeProfileId[] {
  if (!isOpen) return EMPTY_PROFILE_IDS;
  if (selectedStartMode === "reuse") {
    return !reuseNeedsSpeedCatalog || !selectedRuntimeProfileId || usesInitialCatalog
      ? EMPTY_PROFILE_IDS
      : [selectedRuntimeProfileId];
  }
  if (!usesInitialCatalog || !selectedRuntimeProfileId) return [...eligibleProfileIds];
  return eligibleProfileIds.filter((profileId) => profileId !== selectedRuntimeProfileId);
}

function mergeInitialCatalogIntoResources(
  resources: RuntimeModelCatalogQueryResource[],
  selectedRuntimeProfileId: RuntimeProfileId | null,
  usesInitialCatalog: boolean,
  initialCatalog: AgentModelCatalog | null | undefined,
): RuntimeModelCatalogQueryResource[] {
  if (!usesInitialCatalog || !selectedRuntimeProfileId) return resources;
  return resources.map((resource) =>
    resource.runtimeProfileId === selectedRuntimeProfileId
      ? {
          ...resource,
          catalog: initialCatalog ?? null,
          isLoading: false,
          error: null,
          isEnabled: true,
        }
      : resource,
  );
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
  initialCatalog,
  defaultRuntimeKind,
  defaultRuntimeProfileId: defaultProfileId = null,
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
  const allProfiles = useHostRuntimeProfiles();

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

  const resolvedDefaultProfileId = useMemo<RuntimeProfileId | null>(
    () =>
      defaultProfileId ?? (defaultRuntimeKind ? resolveRuntimeProfileId(defaultRuntimeKind) : null),
    [defaultProfileId, defaultRuntimeKind],
  );

  const selectedProfile = useMemo<RuntimeCatalogProfileTarget | null>(
    () =>
      resolveSelectedStartModalProfile({
        eligibleRuntimeProfiles,
        eligibleRuntimeDefinitions,
        lockedRuntimeProfileId,
        requestedRuntimeProfileId,
        requestedRuntimeKind,
        resolvedDefaultProfileId,
        defaultRuntimeKind,
      }),
    [
      defaultRuntimeKind,
      eligibleRuntimeDefinitions,
      eligibleRuntimeProfiles,
      lockedRuntimeProfileId,
      requestedRuntimeKind,
      requestedRuntimeProfileId,
      resolvedDefaultProfileId,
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
  const usesInitialCatalog =
    initialCatalog !== undefined &&
    (initialCatalog === null || initialCatalog.runtime?.kind === selectedRuntimeKind);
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
        usesInitialCatalog,
        selectedRuntimeProfileId,
        eligibleProfileIds,
      ),
    [
      eligibleProfileIds,
      isOpen,
      reuseNeedsSpeedCatalog,
      selectedRuntimeProfileId,
      selectedStartMode,
      usesInitialCatalog,
    ],
  );
  const { resources } = useRuntimeModelCatalogs({
    checkout: workspaceCheckout,
    runtimeProfiles: eligibleRuntimeProfiles,
    enabledProfileIds,
    loadRuntimeCatalog,
  });
  const catalogResources = useMemo(
    () =>
      mergeInitialCatalogIntoResources(
        resources,
        selectedRuntimeProfileId,
        usesInitialCatalog,
        initialCatalog,
      ),
    [initialCatalog, resources, selectedRuntimeProfileId, usesInitialCatalog],
  );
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
