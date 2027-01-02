import type { RuntimeKind, RuntimeProfileEntry, RuntimeProfileId } from "@openducktor/contracts";
import {
  type AgentModelCatalog,
  type AgentModelSelection,
  coerceVisibleSelectionToCatalog,
  isCatalogModelDisabled,
  resolveInitialModelSelection,
  resolveModelSelectionForPair,
  resolveModelSelectionForProfileChange,
  resolveModelSelectionForVariantChange,
} from "@openducktor/core";
import { useCallback, useMemo } from "react";
import {
  modelUnavailableReason,
  runtimeProfileUnavailableReason,
} from "../../lib/session-start-errors";
import type { ModelPickerValue } from "../model-selection/model-picker-model";

type UseSessionStartModalSelectionStateArgs = {
  catalog: AgentModelCatalog | null;
  defaultSelection: AgentModelSelection | null;
  intentSelectedModel: AgentModelSelection | null;
  isSelectionActive: boolean;
  /** The runtime profiles of the runner, and whether the runner still reports them. */
  profiles: readonly RuntimeProfileEntry[];
  areRuntimesPending: boolean;
  selection: AgentModelSelection | null;
  selectedRuntimeKind: RuntimeKind | null;
  selectedRuntimeProfileId?: RuntimeProfileId | null | undefined;
  selectedStartMode: "fresh" | "reuse" | "fork";
  setSelection: (selection: AgentModelSelection | null) => void;
};

type UseSessionStartModalSelectionStateResult = {
  resolvedSelection: AgentModelSelection | null;
  modelUnavailableReason: string | null;
  handleSelectRuntimeProfile: (profileId: string) => void;
  handleSelectPair: (value: ModelPickerValue, targetCatalog: AgentModelCatalog) => void;
  handleSelectVariant: (variant: string) => void;
};

const resolveVisibleSelection = ({
  catalog,
  defaultSelection,
  intentSelectedModel,
  isSelectionActive,
  selection,
  selectedRuntimeKind,
  selectedRuntimeProfileId,
  selectedStartMode,
}: Omit<
  UseSessionStartModalSelectionStateArgs,
  "setSelection" | "profiles" | "areRuntimesPending"
>): AgentModelSelection | null => {
  if (!isSelectionActive || selectedStartMode === "reuse" || !selectedRuntimeKind) {
    return null;
  }

  if (selectedStartMode === "fork" && selection) {
    return coerceVisibleSelectionToCatalog(catalog, selection);
  }

  if (catalog && selection && isCatalogModelDisabled(catalog, selection)) return null;
  const normalizedCurrent = coerceVisibleSelectionToCatalog(catalog, selection);
  const nonDefaultProfileId =
    selectedRuntimeProfileId && selectedRuntimeProfileId !== selectedRuntimeKind
      ? selectedRuntimeProfileId
      : null;
  const fallback = resolveInitialModelSelection({
    catalog,
    defaultSelection,
    runtimeKind: selectedRuntimeKind,
    runtimeProfileId: nonDefaultProfileId,
    selectedModel: intentSelectedModel,
  });
  return normalizedCurrent ?? fallback;
};

/** Why the form has no model although one is saved or requested, or null. */
const resolveUnavailableReason = (
  requested: AgentModelSelection | null,
  {
    catalog,
    isSelectionActive,
    profiles,
    areRuntimesPending,
    selectedRuntimeKind,
    selectedStartMode,
  }: Omit<UseSessionStartModalSelectionStateArgs, "setSelection">,
): string | null => {
  if (!isSelectionActive || selectedStartMode === "reuse") return null;
  if (selectedRuntimeKind) return modelUnavailableReason(catalog, requested, profiles);
  return selectedStartMode === "fresh" && requested?.runtimeKind && !areRuntimesPending
    ? runtimeProfileUnavailableReason({
        runtimeKind: requested.runtimeKind,
        runtimeProfileId: requested.runtimeProfileId,
        profiles,
      })
    : null;
};

export function useSessionStartModalSelectionState(
  args: UseSessionStartModalSelectionStateArgs,
): UseSessionStartModalSelectionStateResult {
  const {
    catalog,
    defaultSelection,
    intentSelectedModel,
    isSelectionActive,
    selection,
    selectedRuntimeKind,
    selectedRuntimeProfileId,
    selectedStartMode,
    setSelection,
  } = args;
  const resolvedSelection = useMemo(
    () =>
      resolveVisibleSelection({
        catalog,
        defaultSelection,
        intentSelectedModel,
        isSelectionActive,
        selection,
        selectedRuntimeKind,
        selectedRuntimeProfileId,
        selectedStartMode,
      }),
    [
      catalog,
      defaultSelection,
      intentSelectedModel,
      isSelectionActive,
      selection,
      selectedRuntimeKind,
      selectedRuntimeProfileId,
      selectedStartMode,
    ],
  );

  const handleSelectRuntimeProfile = useCallback(
    (profileId: string): void => {
      if (!selectedRuntimeKind) {
        return;
      }
      setSelection(
        resolveModelSelectionForProfileChange({
          catalog,
          currentSelection: resolvedSelection,
          profileId,
          runtimeKind: selectedRuntimeKind,
        }),
      );
    },
    [catalog, resolvedSelection, selectedRuntimeKind, setSelection],
  );

  const handleSelectPair = useCallback(
    (value: ModelPickerValue, targetCatalog: AgentModelCatalog): void => {
      const resolvedPair = resolveModelSelectionForPair({
        catalog: targetCatalog,
        currentCatalog: catalog,
        currentSelection: resolvedSelection,
        defaultSelection,
        selectedModel: intentSelectedModel,
        value,
      });
      setSelection(resolvedPair?.selection ?? null);
    },
    [catalog, defaultSelection, intentSelectedModel, resolvedSelection, setSelection],
  );

  const handleSelectVariant = useCallback(
    (variant: string): void => {
      if (!selectedRuntimeKind) {
        return;
      }
      setSelection(
        resolveModelSelectionForVariantChange({
          catalog,
          currentSelection: resolvedSelection,
          variant,
        }),
      );
    },
    [catalog, resolvedSelection, selectedRuntimeKind, setSelection],
  );

  return {
    resolvedSelection,
    modelUnavailableReason: resolvedSelection
      ? null
      : resolveUnavailableReason(selection ?? intentSelectedModel ?? defaultSelection, args),
    handleSelectRuntimeProfile,
    handleSelectPair,
    handleSelectVariant,
  };
}
