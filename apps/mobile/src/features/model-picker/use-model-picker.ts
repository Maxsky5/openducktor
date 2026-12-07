import {
  resolveRuntimeProfileId,
  type AgentModelFavorite,
  type RuntimeKind,
  type RuntimeProfileId,
} from "@openducktor/contracts";
import { type AgentModelSelection, resolveSavedModelAlias } from "@openducktor/core";

import {
  buildModelPickerItems,
  matchesRuntimeProfileLock,
  modelPickerRuntimeProfileId,
  type ModelPickerRuntime,
  type ModelPickerValue,
  type ModelPickerView,
  selectableModelPickerCatalog,
} from "@openducktor/frontend-core/sessions/model-selection/model-picker-model";
import { useCallback, useMemo, useState } from "react";
import {
  buildModelPickerRows,
  type ModelPickerListRow,
  type ModelPickerLock,
  type ModelPickerTab,
  modelPickerTabs,
  openingModelPickerView,
  shownModelPickerView,
} from "./model-picker-rows";

export type ModelPicker = {
  loading: boolean;
  query: string;
  setQuery: (query: string) => void;
  /** True while the list shows search results. */
  searching: boolean;
  view: ModelPickerView;
  setView: (view: ModelPickerView) => void;
  tabs: ModelPickerTab[];
  /** The runtimes that the list shows now, for their loading and failure notices. */
  shownRuntimes: ModelPickerRuntime[];
  rows: ModelPickerListRow[];
};

const filterShownPickerRuntimes = (
  runtimes: readonly ModelPickerRuntime[],
  lockedRuntimeKind: RuntimeKind | null,
  lockedRuntimeProfileId: RuntimeProfileId | null,
  searching: boolean,
  view: ModelPickerView,
): ModelPickerRuntime[] =>
  runtimes.filter(
    (runtime) =>
      matchesRuntimeProfileLock(runtime, lockedRuntimeKind, lockedRuntimeProfileId) &&
      (searching || view === "favorites" || modelPickerRuntimeProfileId(runtime) === view),
  );

const filterLockedPickerChoices = (
  runtimes: readonly ModelPickerRuntime[],
  lock: ModelPickerLock | null,
): readonly ModelPickerRuntime[] =>
  lock
    ? runtimes.filter((runtime) =>
        matchesRuntimeProfileLock(runtime, lock.runtimeKind, lock.runtimeProfileId),
      )
    : runtimes;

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
  lock,
}: {
  visible: boolean;
  runtimes: readonly ModelPickerRuntime[];
  selection: AgentModelSelection | null;
  favorites: readonly AgentModelFavorite[] | null;
  lock: ModelPickerLock | null;
}): ModelPicker {
  const lockedRuntimeKind = lock?.runtimeKind ?? null;
  const lockedRuntimeProfileId = lock?.runtimeProfileId ?? null;
  const selectionRuntimeKind = selection?.runtimeKind ?? null;
  const selectionProfileId = selectionRuntimeKind
    ? resolveRuntimeProfileId(selectionRuntimeKind, selection?.runtimeProfileId)
    : null;
  const [state, setState] = useState(() => ({
    visible,
    query: "",
    view: openingModelPickerView({
      runtimes,
      favorites,
      lock,
      selectionRuntimeKind,
      selectionProfileId,
    }),
    prepared: false,
  }));
  // Keep the closing list intact. Only a new opening resets its search and chosen tab.
  if (state.visible !== visible) {
    setState(
      visible
        ? {
            visible,
            query: "",
            prepared: false,
            view: openingModelPickerView({
              runtimes,
              favorites,
              lock,
              selectionRuntimeKind,
              selectionProfileId,
            }),
          }
        : { ...state, visible },
    );
  }
  const { query, view } = state;
  const setQuery = useCallback(
    (query: string) => setState((current) => ({ ...current, query })),
    [],
  );
  const setView = useCallback(
    (view: ModelPickerView) => setState((current) => ({ ...current, view })),
    [],
  );
  const searching = query.trim().length > 0;
  const tabs = useMemo(
    () => modelPickerTabs(runtimes, favorites, lock),
    [favorites, lock, runtimes],
  );
  // The Favorites tab hides with the last favorite, and the picker then shows a runtime. The state
  // keeps that runtime, so a new favorite does not switch the list back by itself.
  const shownView = shownModelPickerView({
    view,
    tabs,
    runtimes,
    favorites,
    lock,
    selectionRuntimeKind,
    selectionProfileId,
  });
  if (shownView !== view) setView(shownView);
  // Forms mount their picker while it is closed. Build its list only when first needed, then
  // keep it while an iOS sheet slides out.
  const needsRows = visible || state.prepared;
  const rows = useMemo(() => {
    if (!needsRows) return [];
    const items = buildModelPickerItems({
      runtimes,
      favorites,
      activeView: view,
      searchQuery: query,
      lockedRuntimeKind,
      lockedRuntimeProfileId,
    });
    const selectedValue = selectedPickerValue(
      runtimes,
      selection,
      lockedRuntimeKind,
      lockedRuntimeProfileId,
    );
    return buildModelPickerRows({ items, view, searching, selectedValue });
  }, [
    favorites,
    lockedRuntimeKind,
    lockedRuntimeProfileId,
    needsRows,
    query,
    runtimes,
    searching,
    selection,
    view,
  ]);
  const shownRuntimes = useMemo(
    () =>
      filterShownPickerRuntimes(
        runtimes,
        lockedRuntimeKind,
        lockedRuntimeProfileId,
        searching,
        view,
      ),
    [lockedRuntimeKind, lockedRuntimeProfileId, runtimes, searching, view],
  );
  const choices = filterLockedPickerChoices(runtimes, lock);
  const pending =
    choices.length > 0 && choices.every((runtime) => runtime.resource.status === "loading");
  // Once shown, tabs, search, and retries keep the same list frame visible.
  if (visible && !pending && !state.prepared) setState({ ...state, prepared: true });
  return {
    loading: visible && pending && !state.prepared,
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
  lockedRuntimeKind: RuntimeKind | null,
  lockedRuntimeProfileId: RuntimeProfileId | null,
): ModelPickerValue | null => {
  if (!selection) return null;
  // A session selection can omit its runtime. It then belongs to the one runtime of the picker.
  const runtimeKind =
    selection.runtimeKind ??
    lockedRuntimeKind ??
    (runtimes.length === 1 ? runtimes[0]?.descriptor.kind : null);
  if (!runtimeKind) return null;
  const targetProfileId = resolveRuntimeProfileId(
    runtimeKind,
    selection.runtimeProfileId ??
      lockedRuntimeProfileId ??
      (runtimes.length === 1 ? runtimes[0]?.runtimeProfileId : undefined),
  );
  const runtime =
    runtimes.find((entry) => modelPickerRuntimeProfileId(entry) === targetProfileId) ??
    runtimes.find((entry) => entry.descriptor.kind === runtimeKind);
  const catalog = selectableModelPickerCatalog(runtime?.resource);
  const resolved = catalog ? resolveSavedModelAlias(catalog, selection) : selection;
  const value: ModelPickerValue = {
    runtimeKind,
    providerId: resolved.providerId,
    modelId: resolved.modelId,
  };
  if (
    selection.runtimeProfileId ??
    (targetProfileId !== runtimeKind ? targetProfileId : undefined)
  ) {
    value.runtimeProfileId = targetProfileId;
  }
  return value;
};
