import { resolveRuntimeProfileId } from "@openducktor/contracts";
import {
  type AgentModelSelection,
  coerceVisibleSelectionToCatalog,
  isCatalogModelDisabled,
} from "@openducktor/core";
import { useCallback, useEffect, useState } from "react";
import type { RuntimeAvailabilityContextValue } from "../../app-state/app-state-contexts";
import {
  findRuntimeCatalogResource,
  type RuntimeCatalogProfileTarget,
  type RuntimeModelCatalogQueryResource,
} from "../../queries/use-runtime-model-catalogs";

type RuntimeAvailability = Pick<
  RuntimeAvailabilityContextValue,
  | "hasRuntimeSettingsSnapshot"
  | "isLoadingRuntimeDefinitions"
  | "isLoadingRuntimeSettings"
  | "runtimeDefinitionsError"
  | "runtimeSettingsError"
>;

type AvailabilityResult =
  | { status: "pending"; blockedByError: boolean }
  | { status: "available"; selection: AgentModelSelection }
  | { status: "unavailable" };

const UNAVAILABLE: AvailabilityResult = { status: "unavailable" };
const PENDING: AvailabilityResult = { status: "pending", blockedByError: false };
const PENDING_ERROR: AvailabilityResult = { status: "pending", blockedByError: true };

export function isSameModelIdentity(
  left: AgentModelSelection | null | undefined,
  right: AgentModelSelection | null | undefined,
): boolean {
  if (!left || !right) return false;
  if (left.runtimeKind !== right.runtimeKind) return false;
  const leftProfile = left.runtimeKind
    ? resolveRuntimeProfileId(left.runtimeKind, left.runtimeProfileId)
    : (left.runtimeProfileId ?? null);
  const rightProfile = right.runtimeKind
    ? resolveRuntimeProfileId(right.runtimeKind, right.runtimeProfileId)
    : (right.runtimeProfileId ?? null);
  return (
    leftProfile === rightProfile &&
    left.providerId === right.providerId &&
    left.modelId === right.modelId
  );
}

function evaluateSelectionOnRunner(
  selection: AgentModelSelection,
  isOnline: boolean,
  runtime: RuntimeAvailability,
  runtimeProfiles: readonly RuntimeCatalogProfileTarget[],
  catalogResources: readonly RuntimeModelCatalogQueryResource[],
): AvailabilityResult {
  if (!selection.runtimeKind) return UNAVAILABLE;
  if (!isOnline) return PENDING;
  if (runtime.runtimeDefinitionsError !== null || runtime.runtimeSettingsError !== null) {
    return PENDING_ERROR;
  }
  if (
    !runtime.hasRuntimeSettingsSnapshot ||
    runtime.isLoadingRuntimeDefinitions ||
    runtime.isLoadingRuntimeSettings
  ) {
    return PENDING;
  }
  const targetProfileId = resolveRuntimeProfileId(
    selection.runtimeKind,
    selection.runtimeProfileId,
  );
  const hasProfile = runtimeProfiles.some(
    (profile) =>
      profile.runtimeKind === selection.runtimeKind && profile.runtimeProfileId === targetProfileId,
  );
  if (!hasProfile) return UNAVAILABLE;

  const resource = findRuntimeCatalogResource(
    catalogResources,
    selection.runtimeKind,
    targetProfileId,
  );
  if (!resource) return PENDING;
  // An enabled profile with `unavailableReason` failed to start; keep the model so the error shows.
  if (resource.unavailableReason) return PENDING_ERROR;
  if (resource.catalog) {
    const coerced = isCatalogModelDisabled(resource.catalog, selection)
      ? null
      : coerceVisibleSelectionToCatalog(resource.catalog, selection);
    if (coerced) return { status: "available", selection: coerced };
    if (resource.isRefreshing) return PENDING;
    if (resource.error) return PENDING_ERROR;
    return UNAVAILABLE;
  }
  return resource.error ? PENDING_ERROR : PENDING;
}

/** Validates a preserved model against a new runner once its runtimes and catalog settle. */
export function useRunnerModelValidation({
  active,
  selection,
  isOnline,
  runtime,
  runtimeProfiles,
  catalogResources,
  onAvailable,
  onUnavailable,
}: {
  active: boolean;
  selection: AgentModelSelection | null;
  isOnline: boolean;
  runtime: RuntimeAvailability;
  runtimeProfiles: readonly RuntimeCatalogProfileTarget[];
  catalogResources: readonly RuntimeModelCatalogQueryResource[];
  onAvailable: (selection: AgentModelSelection) => void;
  onUnavailable: () => void;
}) {
  const result =
    active && selection
      ? evaluateSelectionOnRunner(selection, isOnline, runtime, runtimeProfiles, catalogResources)
      : null;
  const status = result?.status ?? null;
  const availableSelection = result?.status === "available" ? result.selection : null;

  useEffect(() => {
    if (status === "unavailable") onUnavailable();
    else if (status === "available" && availableSelection) {
      // Async runner catalog validation settles in this effect and notifies the owning draft/modal state.
      // react-doctor-disable-next-line react-doctor/no-pass-data-to-parent
      onAvailable(availableSelection);
    }
  }, [status, availableSelection, onAvailable, onUnavailable]);

  const isValidating =
    (result?.status === "pending" && isOnline && !result.blockedByError) ||
    status === "unavailable";
  const isPending = status === "pending" || status === "unavailable";
  const effectiveSelection = status === "unavailable" ? null : (availableSelection ?? selection);

  return { effectiveSelection, isValidating, isPending };
}

type SwitchValidationState = {
  scopeKey: string | null;
  runnerId: string | null;
  pendingSelection: AgentModelSelection | null;
};

function nextSwitchValidationState(
  state: SwitchValidationState,
  scopeKey: string | null,
  runnerId: string | null,
  enabled: boolean,
  selection: AgentModelSelection | null,
) {
  if (scopeKey === null) {
    const isEmpty =
      state.scopeKey === null && state.runnerId === null && state.pendingSelection === null;
    return {
      next: isEmpty ? null : { scopeKey: null, runnerId: null, pendingSelection: null },
      switched: false,
    };
  }
  if (state.scopeKey !== scopeKey) {
    return { next: { scopeKey, runnerId, pendingSelection: null }, switched: false };
  }
  if (runnerId !== null && state.runnerId !== runnerId) {
    const switched = state.runnerId !== null;
    return {
      next: { scopeKey, runnerId, pendingSelection: switched && enabled ? selection : null },
      switched,
    };
  }
  if (
    state.pendingSelection !== null &&
    (!enabled || !isSameModelIdentity(state.pendingSelection, selection))
  ) {
    return { next: { ...state, pendingSelection: null }, switched: false };
  }
  return { next: null, switched: false };
}

/**
 * Tracks runner switches within one `scopeKey` and validates the preserved selection until the
 * new runner settles, `enabled` turns false, or the selection changes.
 */
export function useRunnerSwitchModelValidation({
  scopeKey,
  runnerId,
  enabled,
  externalPending = false,
  selection,
  isOnline,
  runtime,
  runtimeProfiles,
  catalogResources,
  onAvailable,
  onUnavailable,
}: {
  scopeKey: string | null;
  runnerId: string | null;
  enabled: boolean;
  externalPending?: boolean;
  selection: AgentModelSelection | null;
  isOnline: boolean;
  runtime: RuntimeAvailability;
  runtimeProfiles: readonly RuntimeCatalogProfileTarget[];
  catalogResources: readonly RuntimeModelCatalogQueryResource[];
  onAvailable: (selection: AgentModelSelection) => void;
  onUnavailable: () => void;
}) {
  const [state, setState] = useState<SwitchValidationState>({
    scopeKey,
    runnerId: scopeKey === null ? null : runnerId,
    pendingSelection: null,
  });

  const { next, switched } = nextSwitchValidationState(
    state,
    scopeKey,
    runnerId,
    enabled,
    selection,
  );
  if (next) setState(next);
  const current = next ?? state;

  const clearPending = useCallback(() => {
    setState((prev) =>
      prev.pendingSelection !== null ? { ...prev, pendingSelection: null } : prev,
    );
  }, []);

  const handleAvailable = useCallback(
    (next: AgentModelSelection) => {
      clearPending();
      onAvailable(next);
    },
    [clearPending, onAvailable],
  );
  const handleUnavailable = useCallback(() => {
    clearPending();
    onUnavailable();
  }, [clearPending, onUnavailable]);

  const isSwitchPending =
    scopeKey !== null && current.runnerId === runnerId && current.pendingSelection !== null;
  const validation = useRunnerModelValidation({
    active: enabled && selection !== null && (isSwitchPending || externalPending),
    selection,
    isOnline,
    runtime,
    runtimeProfiles,
    catalogResources,
    onAvailable: handleAvailable,
    onUnavailable: handleUnavailable,
  });

  return { switched, ...validation };
}
