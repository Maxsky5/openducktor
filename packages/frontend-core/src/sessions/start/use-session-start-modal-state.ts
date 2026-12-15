import type { WorkspaceCheckoutRef } from "../../workspaces/workspace-runner";
import { modelEffortOptions, modelEffortLabel } from "../model-selection/model-selection-options";
import { supportsTaskTargetBranchSelection } from "@openducktor/workflows";
import {
  resolveRuntimeProfileId,
  type GitBranch,
  type RuntimeDescriptor,
  type RuntimeKind,
  type RuntimeProfileId,
} from "@openducktor/contracts";
import {
  type AgentModelCatalog,
  type AgentModelSelection,
  type AgentRuntimeCatalog,
  type AgentSessionStartMode,
  type RuntimeWorkingDirectoryRef,
  findCatalogModel,
  resolveSavedModelAlias,
} from "@openducktor/core";
import { useCallback, useMemo, useState } from "react";
import { toPrimaryAgentOptions } from "../model-selection/catalog-select-options";
import type { ModelPickerRuntime, ModelPickerValue } from "../model-selection/model-picker-model";
import {
  buildModelPickerRuntimesFromCatalogs,
  findSelectableCatalogForPickerValue,
} from "../model-selection/model-picker-model";
import type { SelectOption } from "../../lib/select-option";
import {
  filterRuntimeDefinitionsForStartMode,
  resolveRuntimeKindSelection,
} from "../../lib/agent-runtime";
import {
  effectiveTaskTargetBranch,
  targetBranchSelectionValueOrEmpty,
} from "../../lib/target-branch";
import { useRuntimeAvailabilityContext } from "../../app-state/app-state-contexts";
import { useHostRuntimeProfiles } from "../session-contexts";
import type { RepoSettingsInput } from "../../types/session-slices";
import { orderStartModesForDisplay } from "./session-start-display";
import { useSessionStartModalReuseState } from "./session-start-modal-reuse-state";
import { useSessionStartModalRuntimeState } from "./session-start-modal-runtime-state";
import type { SessionStartModalIntent } from "./session-start-modal-types";
import { defaultSessionSelectionFor } from "../session-start-selection";
import type { SessionStartExistingSessionOption } from "./session-start-types";
import { resolveSessionStartTargetBranchChoices } from "./session-start-target-branch";
import { useSessionStartModalSelectionState } from "./use-session-start-modal-selection-state";

export type { SessionStartModalIntent, SessionStartModalSource } from "./session-start-modal-types";
export type { SessionStartPostAction } from "./session-start-workflow";

type UseSessionStartModalStateArgs = {
  branches?: GitBranch[];
  repoSettings: RepoSettingsInput | null;
  initialCatalog?: AgentModelCatalog | null;
  loadCatalog?: (runtimeRef: RuntimeWorkingDirectoryRef) => Promise<AgentRuntimeCatalog>;
  workspaceCheckout: WorkspaceCheckoutRef | null;
};

type UseSessionStartModalStateResult = {
  intent: SessionStartModalIntent | null;
  isOpen: boolean;
  selection: AgentModelSelection | null;
  initialFreshSpeed: string | undefined;
  eligibleRuntimeDefinitions: RuntimeDescriptor[];
  selectedRuntimeDescriptor: RuntimeDescriptor | null;
  selectedRuntimeKind: RuntimeKind | null;
  selectedRuntimeProfileId: RuntimeProfileId | null;
  modelPickerRuntimes: ModelPickerRuntime[];
  supportsProfiles: boolean;
  supportsVariants: boolean;
  catalogError: string | null;
  disabledModelReason: string | null;
  isCatalogLoading: boolean;
  runtimeDefinitionsError: string | null;
  isRuntimeDefinitionsLoading: boolean;
  retryRuntimeDefinitions: () => Promise<RuntimeDescriptor[]>;
  runtimeSettingsError: string | null;
  isRuntimeSettingsLoading: boolean;
  hasRuntimeSettingsSnapshot: boolean;
  retryRuntimeSettings: () => Promise<void>;
  runtimeProfileOptions: SelectOption[];
  variantOptions: SelectOption[];
  availableStartModes: AgentSessionStartMode[];
  selectedStartMode: AgentSessionStartMode;
  existingSessionOptions: SessionStartExistingSessionOption[];
  selectedSourceSessionValue: string;
  showTargetBranchSelector: boolean;
  targetBranchOptions: SelectOption[];
  /** Empty while the configured target is missing from the repository. */
  selectedTargetBranch: string;
  /** Why the start cannot use the configured target branch, or null. */
  targetBranchError: string | null;
  openStartModal: (nextIntent: SessionStartModalIntent) => void;
  closeStartModal: () => void;
  handleSelectStartMode: (startMode: AgentSessionStartMode) => void;
  handleSelectSourceSessionValue: (sourceSessionValue: string) => void;
  handleSelectTargetBranch: (branch: string) => void;
  handleSelectRuntimeProfile: (profileId: string) => void;
  handleSelectModelPair: (value: ModelPickerValue) => void;
  handleSelectVariant: (variant: string) => void;
};

export function useSessionStartModalState({
  branches = [],
  repoSettings,
  initialCatalog,
  loadCatalog,
  workspaceCheckout,
}: UseSessionStartModalStateArgs): UseSessionStartModalStateResult {
  const {
    availableRuntimeDefinitions,
    hasRuntimeSettingsSnapshot,
    isLoadingRuntimeDefinitions,
    isLoadingRuntimeSettings,
    loadRepoRuntimeCatalog,
    refreshRuntimeDefinitions,
    refreshRuntimeSettings,
    runtimeDefinitionsError,
    runtimeSettingsError,
  } = useRuntimeAvailabilityContext();
  const allProfiles = useHostRuntimeProfiles();
  const retryRuntimeSettings = useCallback(async (): Promise<void> => {
    await refreshRuntimeSettings();
  }, [refreshRuntimeSettings]);
  const loadRuntimeCatalog = loadCatalog ?? loadRepoRuntimeCatalog;
  const [intent, setIntent] = useState<SessionStartModalIntent | null>(null);
  const [selection, setSelection] = useState<AgentModelSelection | null>(null);
  const [targetBranch, setSelectedTargetBranch] = useState<string | null>(null);
  const selectedInitialTargetBranch = useMemo(
    () => effectiveTaskTargetBranch(intent?.initialTargetBranch, repoSettings?.defaultTargetBranch),
    [intent?.initialTargetBranch, repoSettings?.defaultTargetBranch],
  );
  const selectedTargetBranch =
    targetBranch ?? targetBranchSelectionValueOrEmpty(selectedInitialTargetBranch);
  const [selectedStartModeForRuntime, setSelectedStartModeForRuntime] =
    useState<AgentSessionStartMode>("fresh");
  const [forkLockedProfileId, setForkLockedProfileId] = useState<RuntimeProfileId | null>(null);
  const activeRole = intent?.role ?? null;
  const activeRoleDefaultSelection = useMemo(
    () => (activeRole ? defaultSessionSelectionFor(repoSettings, activeRole) : null),
    [activeRole, repoSettings],
  );
  const {
    catalog,
    catalogResources,
    catalogError,
    eligibleRuntimeDefinitions,
    eligibleRuntimeProfiles,
    isCatalogLoading,
    selectedRuntimeDescriptor,
    selectedRuntimeKind,
    selectedRuntimeProfileId,
    setRequestedRuntimeKind,
    setRequestedRuntimeProfileId,
  } = useSessionStartModalRuntimeState({
    initialCatalog,
    defaultRuntimeKind: activeRoleDefaultSelection?.runtimeKind ?? null,
    defaultRuntimeProfileId: activeRoleDefaultSelection?.runtimeKind
      ? resolveRuntimeProfileId(
          activeRoleDefaultSelection.runtimeKind,
          activeRoleDefaultSelection.runtimeProfileId,
        )
      : null,
    lockedRuntimeProfileId: selectedStartModeForRuntime === "fork" ? forkLockedProfileId : null,
    isOpen: intent !== null,
    loadRuntimeCatalog,
    runtimeDefinitions: availableRuntimeDefinitions,
    selectedStartMode: selectedStartModeForRuntime,
    workspaceCheckout,
  });
  const handleSetReuseRequestedProfileId = useCallback(
    (profileId: RuntimeProfileId | null): void => {
      setRequestedRuntimeProfileId(profileId);
      setForkLockedProfileId(profileId);
    },
    [setRequestedRuntimeProfileId],
  );
  const {
    availableStartModes,
    existingSessionOptions,
    initializeStartState,
    resetStartState,
    reuseSelection,
    selectedSourceSessionValue,
    selectedStartMode,
    handleSelectSourceSessionValue,
    handleSelectStartMode,
  } = useSessionStartModalReuseState({
    catalog,
    intent,
    runtimeDefinitions: availableRuntimeDefinitions,
    setRequestedRuntimeKind,
    setRequestedRuntimeProfileId: handleSetReuseRequestedProfileId,
    setSelection,
  });

  const {
    resolvedSelection,
    disabledModelReason,
    resetSelection,
    initializeSelection,
    handleSelectRuntimeProfile,
    handleSelectPair,
    handleSelectVariant,
  } = useSessionStartModalSelectionState({
    catalog,
    defaultSelection: activeRoleDefaultSelection,
    intentSelectedModel: intent?.selectedModel ?? null,
    isSelectionActive: activeRole !== null,
    selection,
    selectedRuntimeKind,
    selectedRuntimeProfileId,
    selectedStartMode,
    setSelection,
  });

  const visibleSelection = selectedStartMode === "reuse" ? reuseSelection : resolvedSelection;

  const closeStartModal = useCallback(() => {
    setIntent(null);
    setSelectedTargetBranch(null);
    setSelectedStartModeForRuntime("fresh");
    setForkLockedProfileId(null);
    setRequestedRuntimeKind(null);
    setRequestedRuntimeProfileId(null);
    resetSelection();
    resetStartState();
  }, [resetSelection, resetStartState, setRequestedRuntimeKind, setRequestedRuntimeProfileId]);

  const openStartModal = useCallback(
    (nextIntent: SessionStartModalIntent) => {
      const roleDefault = defaultSessionSelectionFor(repoSettings, nextIntent.role);
      const requestedRuntimeKind =
        nextIntent.requestedRuntimeKind ??
        nextIntent.selectedModel?.runtimeKind ??
        roleDefault?.runtimeKind ??
        null;
      const requestedRuntimeProfileId =
        nextIntent.requestedRuntimeProfileId ??
        nextIntent.selectedModel?.runtimeProfileId ??
        roleDefault?.runtimeProfileId ??
        null;
      const initialStartState = initializeStartState(nextIntent);
      const initialStartMode = initialStartState.selectedStartMode;
      const initialRuntimeKind = resolveRuntimeKindSelection({
        runtimeDefinitions: filterRuntimeDefinitionsForStartMode(
          availableRuntimeDefinitions,
          initialStartMode,
        ),
        requestedRuntimeKind,
      });
      if (initialStartMode === "fresh") {
        setForkLockedProfileId(null);
        setRequestedRuntimeKind(requestedRuntimeKind);
        setRequestedRuntimeProfileId(
          requestedRuntimeProfileId ??
            (nextIntent.requestedRuntimeKind
              ? resolveRuntimeProfileId(nextIntent.requestedRuntimeKind)
              : null),
        );
      }
      setSelectedStartModeForRuntime(initialStartMode);
      setIntent(nextIntent);
      setSelectedTargetBranch(
        repoSettings
          ? targetBranchSelectionValueOrEmpty(
              effectiveTaskTargetBranch(
                nextIntent.initialTargetBranch,
                repoSettings.defaultTargetBranch,
              ),
            )
          : null,
      );
      if (initialStartMode === "fresh") {
        if (repoSettings || nextIntent.selectedModel) {
          initializeSelection(
            roleDefault,
            initialRuntimeKind,
            nextIntent.selectedModel ?? null,
            requestedRuntimeProfileId,
          );
        } else {
          setSelection(null);
        }
      }
    },
    [
      initializeSelection,
      initializeStartState,
      availableRuntimeDefinitions,
      repoSettings,
      setRequestedRuntimeKind,
      setRequestedRuntimeProfileId,
    ],
  );

  const modelPickerRuntimes = useMemo<ModelPickerRuntime[]>(
    () =>
      buildModelPickerRuntimesFromCatalogs({
        runtimeDefinitions: eligibleRuntimeDefinitions,
        profileTargets: eligibleRuntimeProfiles,
        profiles: allProfiles,
        resources: catalogResources,
        availableKinds: new Set(availableRuntimeDefinitions.map((candidate) => candidate.kind)),
        requireResource: true,
      }),
    [
      allProfiles,
      availableRuntimeDefinitions,
      catalogResources,
      eligibleRuntimeDefinitions,
      eligibleRuntimeProfiles,
    ],
  );

  const handleSelectModelPair = useCallback(
    (value: ModelPickerValue): void => {
      if (selectedStartMode === "reuse") {
        return;
      }
      const catalog = findSelectableCatalogForPickerValue(modelPickerRuntimes, value);
      if (!catalog) {
        return;
      }
      setRequestedRuntimeKind(value.runtimeKind);
      setRequestedRuntimeProfileId(
        resolveRuntimeProfileId(value.runtimeKind, value.runtimeProfileId),
      );
      handleSelectPair(value, catalog);
    },
    [
      handleSelectPair,
      modelPickerRuntimes,
      selectedStartMode,
      setRequestedRuntimeKind,
      setRequestedRuntimeProfileId,
    ],
  );

  const handleSelectedStartModeChange = useCallback(
    (startMode: AgentSessionStartMode): void => {
      setSelectedStartModeForRuntime(startMode);
      handleSelectStartMode(startMode);
    },
    [handleSelectStartMode],
  );

  const selectedModelEntry = useMemo(
    () =>
      catalog && visibleSelection
        ? findCatalogModel(catalog, resolveSavedModelAlias(catalog, visibleSelection))
        : null,
    [catalog, visibleSelection],
  );
  const initialFreshSpeed = intent?.selectedModel
    ? intent.selectedModel.speed
    : activeRoleDefaultSelection?.speed;

  const runtimeProfileOptions = useMemo<SelectOption[]>(() => {
    const options = toPrimaryAgentOptions(catalog);
    if (options.length > 0 || (selectedStartMode !== "reuse" && catalog?.profiles !== undefined)) {
      return options;
    }

    const fallbackProfileId = visibleSelection?.profileId;
    if (!fallbackProfileId) {
      return [];
    }
    const fallbackOption: SelectOption = {
      value: fallbackProfileId,
      label: fallbackProfileId,
      description: "Current default agent",
    };
    return [fallbackOption];
  }, [catalog, selectedStartMode, visibleSelection?.profileId]);

  const variantOptions = useMemo<SelectOption[]>(() => {
    if (selectedModelEntry) {
      return modelEffortOptions(selectedModelEntry);
    }

    if (!visibleSelection?.variant) {
      return [];
    }

    return [{ value: visibleSelection.variant, label: modelEffortLabel(visibleSelection.variant) }];
  }, [selectedModelEntry, visibleSelection?.variant]);

  const orderedStartModes = useMemo<AgentSessionStartMode[]>(() => {
    return orderStartModesForDisplay(availableStartModes);
  }, [availableStartModes]);

  const showTargetBranchSelector = supportsTaskTargetBranchSelection(
    intent?.role,
    intent?.launchActionId,
    intent?.taskWorkflow,
  );
  const targetBranchChoices = useMemo(
    () => resolveSessionStartTargetBranchChoices(branches, selectedInitialTargetBranch),
    [branches, selectedInitialTargetBranch],
  );
  // A missing configured target stays unselected until the user chooses a branch.
  const targetBranchMissing =
    targetBranchChoices.missingValue !== null &&
    selectedTargetBranch === targetBranchChoices.missingValue;

  const handleSelectTargetBranch = useCallback((branch: string) => {
    setSelectedTargetBranch(branch);
  }, []);

  return {
    intent,
    isOpen: intent !== null,
    selection: visibleSelection,
    initialFreshSpeed,
    eligibleRuntimeDefinitions,
    selectedRuntimeDescriptor,
    selectedRuntimeKind,
    selectedRuntimeProfileId,
    modelPickerRuntimes,
    supportsProfiles:
      selectedRuntimeDescriptor?.capabilities.optionalSurfaces.supportsProfiles ?? false,
    supportsVariants:
      selectedRuntimeDescriptor?.capabilities.optionalSurfaces.supportsVariants ?? false,
    catalogError,
    disabledModelReason,
    isCatalogLoading,
    runtimeDefinitionsError,
    isRuntimeDefinitionsLoading: isLoadingRuntimeDefinitions,
    retryRuntimeDefinitions: refreshRuntimeDefinitions,
    runtimeSettingsError,
    isRuntimeSettingsLoading: isLoadingRuntimeSettings,
    hasRuntimeSettingsSnapshot,
    retryRuntimeSettings,
    runtimeProfileOptions,
    variantOptions,
    availableStartModes: orderedStartModes,
    selectedStartMode,
    existingSessionOptions,
    selectedSourceSessionValue,
    showTargetBranchSelector,
    targetBranchOptions: targetBranchChoices.options,
    selectedTargetBranch: targetBranchMissing ? "" : selectedTargetBranch,
    targetBranchError: targetBranchMissing ? targetBranchChoices.missingMessage : null,
    openStartModal,
    closeStartModal,
    handleSelectStartMode: handleSelectedStartModeChange,
    handleSelectSourceSessionValue,
    handleSelectTargetBranch,
    handleSelectRuntimeProfile,
    handleSelectModelPair,
    handleSelectVariant,
  };
}
