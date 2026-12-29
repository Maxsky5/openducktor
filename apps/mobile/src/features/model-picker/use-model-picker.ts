import { resolveRuntimeProfileId, type AgentModelFavorite } from "@openducktor/contracts";
import { type AgentModelSelection, resolveSavedModelAlias } from "@openducktor/core";

import {
  buildModelPickerItems,
  findSelectableCatalogForPickerValue,
  modelPickerRuntimeProfileId,
  type ModelPickerRuntime,
  type ModelPickerValue,
  type ModelPickerView,
} from "@openducktor/frontend-core/sessions/model-selection/model-picker-model";
import { useCallback, useMemo, useState } from "react";
import {
  buildModelPickerRows,
  type ModelPickerListRow,
  type ModelPickerTab,
  modelPickerTabs,
  openingModelPickerView,
  shownModelPickerView,
} from "./model-picker-rows";

export type ModelPicker = {
  query: string;
  setQuery: (query: string) => void;
  /** True while the list shows search results. */
  searching: boolean;
  view: ModelPickerView;
  setView: (view: ModelPickerView) => void;
  tabs: ModelPickerTab[];
  /** The runtimes that the list shows now, for their failure notices. */
  shownRuntimes: ModelPickerRuntime[];
  rows: ModelPickerListRow[];
};

/**
 * The state of a model picker, with the desktop rules: it opens on Favorites when a runtime has a
 * favorite model, else on the runtime profile of the selection. A search covers every runtime that the
 * picker can choose from.
 */
export function useModelPicker({
  visible,
  runtimes,
  selection,
  favorites,
}: {
  visible: boolean;
  runtimes: readonly ModelPickerRuntime[];
  selection: AgentModelSelection | null;
  favorites: readonly AgentModelFavorite[] | null;
}): ModelPicker {
  const selectionRuntimeKind = selection?.runtimeKind ?? null;
  const selectionProfileId = selectionRuntimeKind
    ? resolveRuntimeProfileId(selectionRuntimeKind, selection?.runtimeProfileId)
    : null;
  const viewInput = { runtimes, favorites, selectionRuntimeKind, selectionProfileId };
  const opened = () => ({
    visible,
    query: "",
    view: openingModelPickerView(viewInput),
    // Forms mount their picker while it is closed. Its first opening builds the list, which then
    // stays while an iOS sheet slides out.
    prepared: visible,
  });
  const [state, setState] = useState(opened);
  // Keep the closing list intact. Only a new opening resets its search and chosen tab.
  if (state.visible !== visible) {
    setState(visible ? opened() : { ...state, visible });
  }
  const { query, view, prepared } = state;
  const setQuery = useCallback(
    (query: string) => setState((current) => ({ ...current, query })),
    [],
  );
  const setView = useCallback(
    (view: ModelPickerView) => setState((current) => ({ ...current, view })),
    [],
  );
  const searching = query.trim().length > 0;
  const tabs = useMemo(() => modelPickerTabs(runtimes, favorites), [favorites, runtimes]);
  // The Favorites tab hides with the last favorite, and the picker then shows a runtime. The state
  // keeps that runtime, so a new favorite does not switch the list back by itself.
  const shownView = shownModelPickerView({ view, tabs, ...viewInput });
  if (shownView !== view) setView(shownView);
  const rows = useMemo(() => {
    if (!prepared) return [];
    const items = buildModelPickerItems({
      runtimes,
      favorites,
      activeView: view,
      searchQuery: query,
      lockedRuntimeKind: null,
    });
    const selectedValue = selectedPickerValue(runtimes, selection);
    return buildModelPickerRows({ items, view, searching, selectedValue });
  }, [favorites, prepared, query, runtimes, searching, selection, view]);
  const shownRuntimes = useMemo(
    () =>
      runtimes.filter(
        (runtime) =>
          searching || view === "favorites" || modelPickerRuntimeProfileId(runtime) === view,
      ),
    [runtimes, searching, view],
  );
  return {
    query,
    setQuery,
    searching,
    view,
    setView,
    tabs,
    shownRuntimes,
    rows,
  };
}

/** The selection as a picker value, with a saved alias resolved to its catalog model. */
const selectedPickerValue = (
  runtimes: readonly ModelPickerRuntime[],
  selection: AgentModelSelection | null,
): ModelPickerValue | null => {
  if (!selection) return null;
  // A session selection can omit its runtime. It then belongs to the one runtime of the picker.
  const onlyRuntime = runtimes.length === 1 ? runtimes[0] : undefined;
  const runtimeKind = selection.runtimeKind ?? onlyRuntime?.descriptor.kind;
  if (!runtimeKind) return null;
  const runtimeProfileId = resolveRuntimeProfileId(
    runtimeKind,
    selection.runtimeProfileId ?? onlyRuntime?.runtimeProfileId,
  );
  const catalog = findSelectableCatalogForPickerValue(runtimes, { runtimeKind, runtimeProfileId });
  const resolved = catalog ? resolveSavedModelAlias(catalog, selection) : selection;
  return {
    runtimeKind,
    runtimeProfileId,
    providerId: resolved.providerId,
    modelId: resolved.modelId,
  };
};
