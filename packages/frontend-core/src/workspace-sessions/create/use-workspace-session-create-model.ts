import { checkoutRuntimeRef } from "../../sessions/agent-orchestrator/support/session-runtime-ref";
import { readableCheckout, type WorkspaceRunnerRef } from "../../workspaces/workspace-runner";
import {
  resolveRuntimeProfileId,
  RUNTIME_DESCRIPTORS_BY_KIND,
  type RuntimeProfileId,
} from "@openducktor/contracts";
import {
  type AgentModelSelection,
  coerceVisibleSelectionToCatalog,
  disabledSelectionMessage,
  STANDARD_SPEED,
} from "@openducktor/core";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useAreRuntimesPending } from "../../app-state/app-state-contexts";
import { useClientConnection } from "../../connection/client-connection-react";
import { readRuntimeProfileReadiness } from "../../lib/runtime-readiness";
import { useRefreshStaleRuntimeCatalog } from "../../queries/use-runtime-catalog-query";
import {
  type RuntimeModelCatalogQueryResource,
  useWorkspaceModelCatalogs,
} from "../../queries/use-runtime-model-catalogs";
import {
  buildModelPickerRuntimesFromCatalogs,
  findSelectableCatalogForPickerValue,
  type ModelPickerValue,
} from "../../sessions/model-selection/model-picker-model";
import {
  blockedSpeedReason,
  SPEED_RESET_TO_STANDARD_DESCRIPTION,
  SPEED_RESET_TO_STANDARD_NOTICE,
} from "../../sessions/model-selection/model-picker-presentation";
import { resolveModelSelectionOptions } from "../../sessions/model-selection/model-selection-options";
import { useModelSelectionActions } from "../../sessions/model-selection/use-model-selection-actions";
import { useSpeedControl } from "../../sessions/model-selection/use-speed-control";
import { useHostRuntimeStatusContext } from "../../sessions/session-contexts";

const rejectSessionUpdate = (): never => {
  throw new Error("The new session has not started yet.");
};

const resolveUnsupportedDefaultSpeedKey = ({
  workspaceId,
  draftSelection,
  defaultSelection,
  catalogDefault,
}: {
  workspaceId: string;
  draftSelection: AgentModelSelection | null;
  defaultSelection: AgentModelSelection | null;
  catalogDefault: AgentModelSelection | null;
}): string | null => {
  if (
    draftSelection !== null ||
    !defaultSelection?.speed ||
    defaultSelection.speed === STANDARD_SPEED ||
    catalogDefault === null ||
    catalogDefault.speed
  ) {
    return null;
  }
  return `${workspaceId}|${defaultSelection.runtimeKind ?? ""}|${defaultSelection.runtimeProfileId ?? ""}|${defaultSelection.providerId}|${defaultSelection.modelId}|${defaultSelection.speed}`;
};

const catalogForProfile = (
  resources: readonly RuntimeModelCatalogQueryResource[],
  profileId: RuntimeProfileId | null,
) => resources.find((entry) => entry.runtimeProfileId === profileId)?.catalog ?? null;

const isCatalogLoadingForCreate = (
  resources: readonly RuntimeModelCatalogQueryResource[],
  requiredProfileId: RuntimeProfileId | null,
): boolean => {
  const requiredCatalog = resources.find((entry) => entry.runtimeProfileId === requiredProfileId);
  if (requiredCatalog) {
    return requiredCatalog.isLoading;
  }
  return resources.length > 0 && resources.every((entry) => entry.isLoading);
};

/** Why the runner cannot use the runtime profile of `model`, such as a disabled profile, or null. */
const useRuntimeBlockedReason = (
  model: AgentModelSelection | null,
  runnerId: string | null,
): string | null => {
  const runtimeStatus = useHostRuntimeStatusContext(runnerId);
  if (!model?.runtimeKind) return null;
  const readiness = readRuntimeProfileReadiness(
    runtimeStatus,
    RUNTIME_DESCRIPTORS_BY_KIND[model.runtimeKind],
    model.runtimeProfileId,
  );
  return readiness.state === "blocked" ? readiness.message : null;
};

/**
 * The model of a new workspace session: the repository Default Model, checked against its runtime
 * profile catalog, or the model that the user chose, with its effort, speed, and agent. A new
 * session can use each enabled runtime profile.
 */
export function useWorkspaceSessionCreateModel(
  /** A stable object, such as `useWorkspaceDraftRunner` gives. */
  target: WorkspaceRunnerRef | null,
  defaultSelection: AgentModelSelection | null,
  controlled?: {
    selection: AgentModelSelection | null;
    onSelectionChange: (selection: AgentModelSelection | null) => void;
  },
) {
  const { feedback } = useClientConnection();
  const checkout = readableCheckout(target);
  const runnerId = target?.runnerId ?? null;
  const {
    runtime: { availableRuntimeDefinitions, loadRepoRuntimeCatalog },
    hostProfiles: allProfiles,
    runtimeProfiles,
    runtimeKinds,
    resources,
  } = useWorkspaceModelCatalogs(target);
  const [localSelection, setLocalSelection] = useState<AgentModelSelection | null>(null);
  const draftSelection = controlled ? controlled.selection : localSelection;
  const setDraftSelection = controlled ? controlled.onSelectionChange : setLocalSelection;
  const defaultProfileId = defaultSelection?.runtimeKind
    ? resolveRuntimeProfileId(defaultSelection.runtimeKind, defaultSelection.runtimeProfileId)
    : null;
  const defaultCatalog = catalogForProfile(resources, defaultProfileId);
  const isOffline = target !== null && checkout === null;
  const catalogDefault = useMemo(() => {
    if (defaultSelection && defaultCatalog)
      return coerceVisibleSelectionToCatalog(defaultCatalog, defaultSelection);
    // No read can check the default against the models of an offline runner.
    return isOffline ? defaultSelection : null;
  }, [defaultCatalog, defaultSelection, isOffline]);
  const notifiedUnsupportedDefaultKey = useRef<string | null>(null);
  const unsupportedDefaultSpeedKey = resolveUnsupportedDefaultSpeedKey({
    workspaceId: target?.workspaceId ?? "",
    draftSelection,
    defaultSelection,
    catalogDefault,
  });
  useEffect(() => {
    if (
      !unsupportedDefaultSpeedKey ||
      notifiedUnsupportedDefaultKey.current === unsupportedDefaultSpeedKey
    ) {
      return;
    }
    notifiedUnsupportedDefaultKey.current = unsupportedDefaultSpeedKey;
    feedback.show("info", SPEED_RESET_TO_STANDARD_NOTICE, {
      description: SPEED_RESET_TO_STANDARD_DESCRIPTION,
    });
  }, [feedback, unsupportedDefaultSpeedKey]);
  const selection = draftSelection ?? catalogDefault;
  const runtimeKind = selection?.runtimeKind ?? null;
  const runtimeProfileId = runtimeKind
    ? resolveRuntimeProfileId(runtimeKind, selection?.runtimeProfileId)
    : null;
  const catalog = catalogForProfile(resources, runtimeProfileId);
  const blockedReason = useRuntimeBlockedReason(selection ?? defaultSelection, runnerId);
  // The runtimes of an offline runner stopped with it, so its own reason explains the state.
  const runtimeBlockedReason = isOffline ? null : blockedReason;
  const runtimesPending = useAreRuntimesPending(runnerId);
  const runtimes = useMemo(
    () =>
      buildModelPickerRuntimesFromCatalogs({
        runtimeDefinitions: availableRuntimeDefinitions,
        profileTargets: runtimeProfiles,
        profiles: allProfiles,
        resources,
        unavailableReason: "Runtime catalog is unavailable.",
      }),
    [allProfiles, availableRuntimeDefinitions, resources, runtimeProfiles],
  );
  const options = useMemo(
    () =>
      resolveModelSelectionOptions({
        liveSession: false,
        selectionCatalog: catalog,
        selectedModelSelection: selection,
      }),
    [catalog, selection],
  );
  const actions = useModelSelectionActions({
    loadedSessionIdentity: null,
    updateAgentSessionModel: rejectSessionUpdate,
    applyDraftSelection: setDraftSelection,
    selectedModelSelection: selection,
    selectionCatalog: catalog,
    selectedRuntimeKind: runtimeKind,
  });
  const { handleSelectModelPair, handleSelectSpeed } = actions;
  const speed = useSpeedControl({
    key: JSON.stringify([runnerId, target?.workspaceId]),
    runtimeKind,
    catalog,
    selection,
    disabled: false,
    onSelect: handleSelectSpeed,
  });
  const speedBlockedReason = blockedSpeedReason(speed);
  const selectModel = useCallback(
    (value: ModelPickerValue) => {
      const target = findSelectableCatalogForPickerValue(runtimes, value);
      if (target) handleSelectModelPair(value, target);
    },
    [handleSelectModelPair, runtimes],
  );
  const refreshRuntimeCatalog = useRefreshStaleRuntimeCatalog(loadRepoRuntimeCatalog);
  // An open model picker reads the stale catalogs that it can show again.
  const onCatalogSelectorOpen = useCallback(() => {
    if (!checkout) return;
    for (const target of runtimeProfiles) {
      refreshRuntimeCatalog(
        checkoutRuntimeRef(checkout, {
          runtimeKind: target.runtimeKind,
          runtimeProfileId: target.runtimeProfileId,
        }),
      );
    }
  }, [checkout, refreshRuntimeCatalog, runtimeProfiles]);
  return {
    disabledReason: draftSelection
      ? disabledSelectionMessage(catalog, draftSelection)
      : disabledSelectionMessage(defaultCatalog, defaultSelection),
    runnerId,
    selection,
    catalog,
    runtimeKind,
    runtimeProfileId,
    /**
     * Why the host cannot use the runtime profile of the model, or of the Default Model before a
     * model is ready. `resources` has no entry for a disabled profile.
     */
    runtimeBlockedReason,
    /** The runtimes that a new session can use. Empty until the first report of the runner. */
    runtimeKinds,
    runtimesPending,
    /** The model catalog read of each runtime profile that a new session can use. */
    resources,
    runtimes,
    supportsProfiles:
      availableRuntimeDefinitions.find((entry) => entry.kind === runtimeKind)?.capabilities
        .optionalSurfaces.supportsProfiles ?? false,
    isLoading: isCatalogLoadingForCreate(resources, runtimeProfileId ?? defaultProfileId),
    ...options,
    ...actions,
    speed,
    speedBlockedReason,
    selectModel,
    onCatalogSelectorOpen,
    /** True after the user changed the model, its effort, its speed, or its agent. */
    changed: draftSelection !== null,
  };
}
