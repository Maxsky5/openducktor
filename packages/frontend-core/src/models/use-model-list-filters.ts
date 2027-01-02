import { useCallback, useDeferredValue, useMemo, useState } from "react";
import { useSharedValue } from "../lib/use-shared-value";
import {
  DEFAULT_MODEL_LIST_FILTERS,
  filterModelList,
  isModelListFiltered,
  type ModelListFilters,
  type ModelListGroup,
} from "./model-list";

const NO_KEYS: ReadonlySet<string> = new Set();

/**
 * The filters of the model list, the providers that they show, and which ones are open. Only the
 * list renders for a filter. A long list follows the typing in the background, so the search field
 * never waits for it.
 *
 * Every provider starts closed, so the list is an overview. A filter opens the providers of its
 * results, and a clear brings back the providers that were open before it.
 */
export function useModelListFilters(groups: readonly ModelListGroup[]) {
  const [filters, setAll] = useState<ModelListFilters>(DEFAULT_MODEL_LIST_FILTERS);
  const shownFilters = useDeferredValue(filters);
  const isFiltered = isModelListFiltered(shownFilters);
  const visibleGroups = useSharedValue(
    useMemo(() => filterModelList(groups, shownFilters), [groups, shownFilters]),
  );
  // The providers that the user opened or closed against the start of the overview or the results.
  const [overview, setOverview] = useState(NO_KEYS);
  const [results, setResults] = useState(NO_KEYS);
  const startsOpen = isFiltered || groups.length === 1;
  const toggled = isFiltered ? results : overview;
  const setToggled = isFiltered ? setResults : setOverview;
  const openGroups = useMemo(
    () =>
      new Set(visibleGroups.flatMap(({ key }) => (toggled.has(key) === startsOpen ? [] : [key]))),
    [startsOpen, toggled, visibleGroups],
  );
  const setFilters = useCallback((next: Partial<ModelListFilters>) => {
    setAll((current) => ({ ...current, ...next }));
    setResults(NO_KEYS);
  }, []);
  const toggleGroup = useCallback(
    (key: string) =>
      setToggled((current) => {
        const next = new Set(current);
        if (!next.delete(key)) next.add(key);
        return next;
      }),
    [setToggled],
  );
  return {
    filters,
    /** The filters of `visibleGroups`. */
    shownFilters,
    isFiltered,
    setFilters,
    visibleGroups,
    /** The keys of the providers whose models show. */
    openGroups,
    toggleGroup,
    setAllOpen: (isOpen: boolean) =>
      setToggled(
        isOpen === startsOpen ? NO_KEYS : new Set(visibleGroups.map((group) => group.key)),
      ),
  };
}
