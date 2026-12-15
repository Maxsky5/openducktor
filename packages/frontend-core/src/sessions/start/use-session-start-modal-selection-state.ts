import type { RuntimeKind, RuntimeProfileId } from "@openducktor/contracts";
import {
  type AgentModelCatalog,
  type AgentModelSelection,
  coerceVisibleSelectionToCatalog,
  disabledSelectionMessage,
  isCatalogModelDisabled,
  resolveInitialModelSelection,
  resolveModelSelectionForPair,
  resolveModelSelectionForProfileChange,
  resolveModelSelectionForVariantChange,
} from "@openducktor/core";
import { type Dispatch, type SetStateAction, useCallback, useMemo } from "react";
import type { ModelPickerValue } from "../model-selection/model-picker-model";

type UseSessionStartModalSelectionStateArgs = {
  catalog: AgentModelCatalog | null;
  defaultSelection: AgentModelSelection | null;
  intentSelectedModel: AgentModelSelection | null;
  isSelectionActive: boolean;
  selection: AgentModelSelection | null;
  selectedRuntimeKind: RuntimeKind | null;
  selectedRuntimeProfileId?: RuntimeProfileId | null | undefined;
  selectedStartMode: "fresh" | "reuse" | "fork";
  setSelection: Dispatch<SetStateAction<AgentModelSelection | null>>;
};

type UseSessionStartModalSelectionStateResult = {
  resolvedSelection: AgentModelSelection | null;
  disabledModelReason: string | null;
  resetSelection: () => void;
  initializeSelection: (
    defaultSelection: AgentModelSelection | null,
    runtimeKind: RuntimeKind | null,
    selectedModel: AgentModelSelection | null,
    runtimeProfileId?: RuntimeProfileId | null,
  ) => void;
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
}: Omit<UseSessionStartModalSelectionStateArgs, "setSelection">): AgentModelSelection | null => {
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

export function useSessionStartModalSelectionState({
  catalog,
  defaultSelection,
  intentSelectedModel,
  isSelectionActive,
  selection,
  selectedRuntimeKind,
  selectedRuntimeProfileId,
  selectedStartMode,
  setSelection,
}: UseSessionStartModalSelectionStateArgs): UseSessionStartModalSelectionStateResult {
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

  const resetSelection = useCallback((): void => {
    setSelection(null);
  }, [setSelection]);

  const initializeSelection = useCallback(
    (
      nextDefaultSelection: AgentModelSelection | null,
      runtimeKind: RuntimeKind | null,
      selectedModel: AgentModelSelection | null,
      runtimeProfileId?: RuntimeProfileId | null,
    ): void => {
      const nonDefaultProfileId =
        runtimeProfileId && runtimeProfileId !== runtimeKind ? runtimeProfileId : null;
      setSelection(
        resolveInitialModelSelection({
          catalog,
          defaultSelection: nextDefaultSelection,
          runtimeKind,
          runtimeProfileId: nonDefaultProfileId,
          selectedModel,
        }),
      );
    },
    [catalog, setSelection],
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
    disabledModelReason:
      !resolvedSelection && selectedStartMode !== "reuse"
        ? disabledSelectionMessage(catalog, selection ?? intentSelectedModel ?? defaultSelection)
        : null,
    resetSelection,
    initializeSelection,
    handleSelectRuntimeProfile,
    handleSelectPair,
    handleSelectVariant,
  };
}
