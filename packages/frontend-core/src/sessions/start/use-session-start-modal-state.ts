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
  type AgentSessionStartMode,
  findCatalogModel,
  isSameSelection,
  resolveInitialModelSelection,
  resolveSavedModelAlias,
} from "@openducktor/core";
import { useCallback, useMemo, useState } from "react";
import { toPrimaryAgentOptions } from "../model-selection/catalog-select-options";
import type { ModelPickerRuntime, ModelPickerValue } from "../model-selection/model-picker-model";
import {
  buildModelPickerRuntimesFromCatalogs,
  findSelectableCatalogForPickerValue,
} from "../model-selection/model-picker-model";
import { useRunnerSwitchModelValidation } from "../model-selection/runner-model-availability";
import type { SelectOption } from "../../lib/select-option";
import {
  filterRuntimeDefinitionsForStartMode,
  resolveRuntimeKindSelection,
} from "../../lib/agent-runtime";
import {
  effectiveTaskTargetBranch,
  targetBranchSelectionValueOrEmpty,
} from "../../lib/target-branch";
import { runtimeReadinessTargetForRuntime } from "../../lib/runtime-readiness";
import { useRuntimeReadiness } from "../../lib/use-runtime-readiness";
import {
  useAreRuntimesPending,
  useRuntimeAvailabilityContext,
} from "../../app-state/app-state-contexts";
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

type UseSessionStartModalStateArgs = {
  intent: SessionStartModalIntent | null;
  setIntent(intent: SessionStartModalIntent | null): void;
  branches?: GitBranch[];
  repoSettings: RepoSettingsInput | null;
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
  modelUnavailableReason: string | null;
  /** Why the selected runtime is not ready for a start, or null. */
  runtimeBlockedReason: string | null;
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

function useTargetBranch(
  intent: SessionStartModalIntent | null,
  repoSettings: RepoSettingsInput | null,
  branches: GitBranch[],
) {
  const [targetBranch, setSelectedTargetBranch] = useState<string | null>(null);
  const selectedInitialTargetBranch = useMemo(
    () => effectiveTaskTargetBranch(intent?.initialTargetBranch, repoSettings?.defaultTargetBranch),
    [intent?.initialTargetBranch, repoSettings?.defaultTargetBranch],
  );
  const selectedTargetBranch =
    targetBranch ?? targetBranchSelectionValueOrEmpty(selectedInitialTargetBranch);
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
    setSelectedTargetBranch,
    branchState: {
      showTargetBranchSelector,
      targetBranchOptions: targetBranchChoices.options,
      selectedTargetBranch: targetBranchMissing ? "" : selectedTargetBranch,
      targetBranchError: targetBranchMissing ? targetBranchChoices.missingMessage : null,
      handleSelectTargetBranch,
    },
  };
}

function useModelOptions(
  catalog: AgentModelCatalog | null,
  visibleSelection: AgentModelSelection | null,
  selectedStartMode: AgentSessionStartMode,
) {
  const selectedModelEntry = useMemo(
    () =>
      catalog && visibleSelection
        ? findCatalogModel(catalog, resolveSavedModelAlias(catalog, visibleSelection))
        : null,
    [catalog, visibleSelection],
  );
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

  return { runtimeProfileOptions, variantOptions };
}

function stripStartModalIntentFields(
  intent: SessionStartModalIntent,
  clearTargetDirectory: boolean,
): SessionStartModalIntent | null {
  const stripModel =
    intent.selectedModel !== undefined || intent.requestedRuntimeKind !== undefined;
  const stripDir = clearTargetDirectory && intent.targetWorkingDirectory !== undefined;
  if (!stripModel && !stripDir) return null;
  const {
    selectedModel: _,
    requestedRuntimeKind: _runtime,
    targetWorkingDirectory: _directory,
    ...rest
  } = intent;
  return clearTargetDirectory || intent.targetWorkingDirectory === undefined
    ? rest
    : { ...rest, targetWorkingDirectory: intent.targetWorkingDirectory };
}

function resolveFreshOpenStartState({
  nextIntent,
  repoSettings,
  availableRuntimeDefinitions,
  catalog,
}: {
  nextIntent: SessionStartModalIntent;
  repoSettings: RepoSettingsInput | null;
  availableRuntimeDefinitions: RuntimeDescriptor[];
  catalog: AgentModelCatalog | null;
}) {
  const roleDefault = defaultSessionSelectionFor(repoSettings, nextIntent.role);
  const requestedRuntimeKind =
    nextIntent.requestedRuntimeKind ??
    nextIntent.selectedModel?.runtimeKind ??
    roleDefault?.runtimeKind ??
    null;
  const requestedRuntimeProfileId =
    nextIntent.selectedModel?.runtimeProfileId ?? roleDefault?.runtimeProfileId ?? null;
  const explicitRuntimeKind =
    nextIntent.selectedModel?.runtimeKind ?? nextIntent.requestedRuntimeKind ?? null;
  const initialRuntimeKind = resolveRuntimeKindSelection({
    runtimeDefinitions: filterRuntimeDefinitionsForStartMode(availableRuntimeDefinitions, "fresh"),
    requestedRuntimeKind,
  });
  const selection =
    repoSettings || nextIntent.selectedModel
      ? resolveInitialModelSelection({
          catalog,
          defaultSelection: roleDefault,
          runtimeKind: initialRuntimeKind,
          runtimeProfileId:
            requestedRuntimeProfileId !== initialRuntimeKind ? requestedRuntimeProfileId : null,
          selectedModel: nextIntent.selectedModel ?? null,
        })
      : null;
  return {
    selection,
    requestedRuntimeKind,
    requestedRuntimeProfileId:
      requestedRuntimeProfileId ??
      (explicitRuntimeKind ? resolveRuntimeProfileId(explicitRuntimeKind) : null),
  };
}

function resolveVisibleModalSelection({
  selectedStartMode,
  reuseSelection,
  resolvedSelection,
  isPending,
  validatedSelection,
}: {
  selectedStartMode: AgentSessionStartMode;
  reuseSelection: AgentModelSelection | null;
  resolvedSelection: AgentModelSelection | null;
  isPending: boolean;
  validatedSelection: AgentModelSelection | null;
}): AgentModelSelection | null {
  if (selectedStartMode === "reuse") return reuseSelection;
  if (isPending) return validatedSelection;
  return resolvedSelection;
}

function stripTargetWorkingDirectory(
  intent: SessionStartModalIntent,
): SessionStartModalIntent | null {
  if (intent.targetWorkingDirectory === undefined) return null;
  const { targetWorkingDirectory: _directory, ...next } = intent;
  return next;
}

function resolveModalRuntimeCapabilities(
  descriptor: RuntimeDescriptor | null,
  selectedRuntimeKind: RuntimeKind | null,
  readiness: { state: string; message: string | null },
) {
  return {
    supportsProfiles: descriptor?.capabilities.optionalSurfaces.supportsProfiles ?? false,
    supportsVariants: descriptor?.capabilities.optionalSurfaces.supportsVariants ?? false,
    runtimeBlockedReason:
      selectedRuntimeKind && readiness.state !== "ready" ? readiness.message : null,
  };
}

function resolveDefaultRuntimeProfileId(
  selection: AgentModelSelection | null,
): RuntimeProfileId | null {
  return selection?.runtimeKind
    ? resolveRuntimeProfileId(selection.runtimeKind, selection.runtimeProfileId)
    : null;
}

function resolveInitialOpenTargetBranch(
  nextIntent: SessionStartModalIntent,
  repoSettings: RepoSettingsInput | null,
): string | null {
  if (!repoSettings) return null;
  return targetBranchSelectionValueOrEmpty(
    effectiveTaskTargetBranch(nextIntent.initialTargetBranch, repoSettings.defaultTargetBranch),
  );
}

function resolveInitialFreshSpeed(
  intent: SessionStartModalIntent | null,
  activeRoleDefaultSelection: AgentModelSelection | null,
) {
  return intent?.selectedModel ? intent.selectedModel.speed : activeRoleDefaultSelection?.speed;
}

function useStartModalRunnerSwitch({
  intent,
  setIntent,
  openInstance,
  workspaceCheckout,
  selectedStartMode,
  hasExplicitModelChoice,
  setHasExplicitModelChoice,
  selection,
  setSelection,
  setSelectedTargetBranch,
  setRequestedRuntimeKind,
  setRequestedRuntimeProfileId,
  lockRuntimeForSelection,
  runtimeAvailability,
  eligibleRuntimeProfiles,
  catalogResources,
}: {
  intent: SessionStartModalIntent | null;
  setIntent(intent: SessionStartModalIntent | null): void;
  openInstance: number;
  workspaceCheckout: WorkspaceCheckoutRef | null;
  selectedStartMode: AgentSessionStartMode;
  hasExplicitModelChoice: boolean;
  setHasExplicitModelChoice: (value: boolean) => void;
  selection: AgentModelSelection | null;
  setSelection: (selection: AgentModelSelection | null) => void;
  setSelectedTargetBranch: (branch: string | null) => void;
  setRequestedRuntimeKind: (runtimeKind: RuntimeKind | null) => void;
  setRequestedRuntimeProfileId: (profileId: RuntimeProfileId | null) => void;
  lockRuntimeForSelection: (next: AgentModelSelection | null) => void;
  runtimeAvailability: ReturnType<typeof useRuntimeAvailabilityContext>;
  eligibleRuntimeProfiles: ReturnType<
    typeof useSessionStartModalRuntimeState
  >["eligibleRuntimeProfiles"];
  catalogResources: ReturnType<typeof useSessionStartModalRuntimeState>["catalogResources"];
}) {
  const resetFreshModelSelection = useCallback(
    (clearTargetDirectory = false) => {
      setHasExplicitModelChoice(false);
      setSelection(null);
      setRequestedRuntimeKind(null);
      setRequestedRuntimeProfileId(null);
      if (!intent) return;
      const nextIntent = stripStartModalIntentFields(intent, clearTargetDirectory);
      if (nextIntent) setIntent(nextIntent);
    },
    [
      intent,
      setHasExplicitModelChoice,
      setIntent,
      setRequestedRuntimeKind,
      setRequestedRuntimeProfileId,
      setSelection,
    ],
  );

  const switchCandidateSelection = selection ?? intent?.selectedModel ?? null;
  const handleRunnerSwitchAvailable = useCallback(
    (next: AgentModelSelection) => {
      lockRuntimeForSelection(next);
      if (!isSameSelection(selection, next)) {
        setSelection(next);
      }
    },
    [lockRuntimeForSelection, selection, setSelection],
  );
  const handleRunnerSwitchUnavailable = useCallback(() => {
    resetFreshModelSelection();
  }, [resetFreshModelSelection]);

  const validation = useRunnerSwitchModelValidation({
    scopeKey: intent ? String(openInstance) : null,
    runnerId: workspaceCheckout?.runnerId ?? null,
    enabled:
      selectedStartMode === "fresh" && hasExplicitModelChoice && switchCandidateSelection !== null,
    selection: switchCandidateSelection,
    isOnline: workspaceCheckout !== null,
    runtime: runtimeAvailability,
    runtimeProfiles: eligibleRuntimeProfiles,
    catalogResources,
    onAvailable: handleRunnerSwitchAvailable,
    onUnavailable: handleRunnerSwitchUnavailable,
  });

  if (intent && validation.switched) {
    setSelectedTargetBranch(null);
    if (selectedStartMode !== "fresh") {
      setSelection(null);
    } else if (!hasExplicitModelChoice) {
      resetFreshModelSelection(true);
    } else {
      const nextIntent = stripTargetWorkingDirectory(intent);
      if (nextIntent) setIntent(nextIntent);
    }
  }

  return validation;
}

export function useSessionStartModalState({
  intent,
  setIntent,
  branches = [],
  repoSettings,
  workspaceCheckout,
}: UseSessionStartModalStateArgs): UseSessionStartModalStateResult {
  const runtimeAvailability = useRuntimeAvailabilityContext(workspaceCheckout?.runnerId);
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
  } = runtimeAvailability;
  const allProfiles = useHostRuntimeProfiles(workspaceCheckout?.runnerId);
  const areRuntimesPending = useAreRuntimesPending(workspaceCheckout?.runnerId);
  const retryRuntimeSettings = useCallback(async (): Promise<void> => {
    await refreshRuntimeSettings();
  }, [refreshRuntimeSettings]);
  const [selection, setSelection] = useState<AgentModelSelection | null>(null);
  const [hasExplicitModelChoice, setHasExplicitModelChoice] = useState(false);
  const [openInstance, setOpenInstance] = useState(0);
  const { setSelectedTargetBranch, branchState } = useTargetBranch(intent, repoSettings, branches);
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
    defaultRuntimeProfileId: resolveDefaultRuntimeProfileId(activeRoleDefaultSelection),
    lockedRuntimeProfileId: selectedStartModeForRuntime === "fork" ? forkLockedProfileId : null,
    isOpen: intent !== null,
    loadRuntimeCatalog: loadRepoRuntimeCatalog,
    runtimeDefinitions: availableRuntimeDefinitions,
    selectedStartMode: selectedStartModeForRuntime,
    workspaceCheckout,
  });
  // The last known models show before their runtime is ready again, so they do not prove a start.
  const readiness = useRuntimeReadiness({
    hasWorkspace: workspaceCheckout !== null,
    runnerId: workspaceCheckout?.runnerId,
    runtimeTarget: runtimeReadinessTargetForRuntime(selectedRuntimeKind, selectedRuntimeProfileId),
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

  const lockRuntimeForSelection = useCallback(
    (next: AgentModelSelection | null) => {
      if (!next?.runtimeKind) return;
      setRequestedRuntimeKind(next.runtimeKind);
      setRequestedRuntimeProfileId(
        resolveRuntimeProfileId(next.runtimeKind, next.runtimeProfileId),
      );
    },
    [setRequestedRuntimeKind, setRequestedRuntimeProfileId],
  );

  const setUserSelection = useCallback(
    (next: AgentModelSelection | null) => {
      setHasExplicitModelChoice(true);
      lockRuntimeForSelection(next);
      setSelection(next);
    },
    [lockRuntimeForSelection],
  );

  const {
    resolvedSelection,
    modelUnavailableReason,
    handleSelectRuntimeProfile,
    handleSelectPair,
    handleSelectVariant,
  } = useSessionStartModalSelectionState({
    catalog,
    defaultSelection: activeRoleDefaultSelection,
    intentSelectedModel: intent?.selectedModel ?? null,
    isSelectionActive: activeRole !== null,
    profiles: allProfiles,
    areRuntimesPending,
    selection,
    selectedRuntimeKind,
    selectedRuntimeProfileId,
    selectedStartMode,
    setSelection: setUserSelection,
  });

  const runnerValidation = useStartModalRunnerSwitch({
    intent,
    setIntent,
    openInstance,
    workspaceCheckout,
    selectedStartMode,
    hasExplicitModelChoice,
    setHasExplicitModelChoice,
    selection,
    setSelection,
    setSelectedTargetBranch,
    setRequestedRuntimeKind,
    setRequestedRuntimeProfileId,
    lockRuntimeForSelection,
    runtimeAvailability,
    eligibleRuntimeProfiles,
    catalogResources,
  });

  const visibleSelection = resolveVisibleModalSelection({
    selectedStartMode,
    reuseSelection,
    resolvedSelection,
    isPending: runnerValidation.isPending,
    validatedSelection: runnerValidation.effectiveSelection,
  });

  const closeStartModal = useCallback(() => {
    setIntent(null);
    setHasExplicitModelChoice(false);
    setSelectedTargetBranch(null);
    setSelectedStartModeForRuntime("fresh");
    setForkLockedProfileId(null);
    setRequestedRuntimeKind(null);
    setRequestedRuntimeProfileId(null);
    setSelection(null);
    resetStartState();
  }, [
    setIntent,
    setSelectedTargetBranch,
    resetStartState,
    setRequestedRuntimeKind,
    setRequestedRuntimeProfileId,
  ]);

  const openStartModal = useCallback(
    (nextIntent: SessionStartModalIntent) => {
      setOpenInstance((prev) => prev + 1);
      setHasExplicitModelChoice(Boolean(nextIntent.selectedModel));
      const initialStartMode = initializeStartState(nextIntent);
      if (initialStartMode === "fresh") {
        // The open dialog keeps its model and target branch when the repository defaults change.
        const freshState = resolveFreshOpenStartState({
          nextIntent,
          repoSettings,
          availableRuntimeDefinitions,
          catalog,
        });
        setSelection(freshState.selection);
        setForkLockedProfileId(null);
        setRequestedRuntimeKind(freshState.requestedRuntimeKind);
        setRequestedRuntimeProfileId(freshState.requestedRuntimeProfileId);
      }
      setSelectedStartModeForRuntime(initialStartMode);
      setIntent(nextIntent);
      setSelectedTargetBranch(resolveInitialOpenTargetBranch(nextIntent, repoSettings));
    },
    [
      setIntent,
      setSelectedTargetBranch,
      availableRuntimeDefinitions,
      catalog,
      initializeStartState,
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

  const { runtimeProfileOptions, variantOptions } = useModelOptions(
    catalog,
    visibleSelection,
    selectedStartMode,
  );
  const initialFreshSpeed = resolveInitialFreshSpeed(intent, activeRoleDefaultSelection);

  const orderedStartModes = useMemo<AgentSessionStartMode[]>(() => {
    return orderStartModesForDisplay(availableStartModes);
  }, [availableStartModes]);

  const runtimeCapabilities = resolveModalRuntimeCapabilities(
    selectedRuntimeDescriptor,
    selectedRuntimeKind,
    readiness,
  );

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
    ...runtimeCapabilities,
    catalogError,
    modelUnavailableReason: runnerValidation.isValidating ? null : modelUnavailableReason,
    isCatalogLoading: isCatalogLoading || runnerValidation.isValidating,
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
    ...branchState,
    openStartModal,
    closeStartModal,
    handleSelectStartMode: handleSelectedStartModeChange,
    handleSelectSourceSessionValue,
    handleSelectRuntimeProfile,
    handleSelectModelPair,
    handleSelectVariant,
  };
}
