import {
  type AgentModelDescriptor,
  knownRuntimeKindValues,
  type ModelChoice,
  type ModelRef,
  modelRefKey,
  type ModelSettings,
  RUNTIME_DESCRIPTORS_BY_KIND,
  type RunnerId,
  type RuntimeKind,
} from "@openducktor/contracts";
import {
  type AgentModelCatalog,
  catalogEntries,
  modelChoiceReader,
  modelSettingsLevel,
  modelSettingsLevels,
  savedModelSlots,
} from "@openducktor/core";

/** The models of one runtime profile on one runner. */
export type RunnerModelCatalog = {
  runnerId: RunnerId;
  runtimeKind: RuntimeKind;
  catalog: AgentModelCatalog | null;
  /** The first read of the catalog still runs. */
  isLoading?: boolean | undefined;
};

/** The runtimes that an online runner can use, when it reported them. */
export type RunnerRuntimes = { runnerId: RunnerId; runtimeKinds: readonly RuntimeKind[] };

export type ModelException = Pick<ModelChoice, "enabled" | "favorite"> & { runnerId: RunnerId };

export type ModelListRow = {
  key: string;
  model: ModelRef;
  name: string;
  aliases: readonly string[];
  enabled: boolean;
  favorite: boolean;
  /** The runner of the view has its own value. Always false for all runners. */
  isException: boolean;
  /** The runners with their own value, for the view of all runners. */
  exceptions: readonly ModelException[];
  /** The runners that have the model, only when another online runner does not. */
  onlyOn: readonly RunnerId[] | null;
  /** No loaded runner lists the model. A saved choice keeps its row. */
  isUnlisted: boolean;
};

export type ModelListGroup = {
  key: string;
  runtimeKind: RuntimeKind;
  runtimeLabel: string;
  providerId: string;
  providerName: string;
  rows: ModelListRow[];
  /** The runners that have the models, when each row names the same ones. The rows then name none. */
  onlyOn: readonly RunnerId[] | null;
  /** No catalog of the runtime loaded yet, so the group has no rows. */
  isLoading: boolean;
};

type ListedModel = {
  model: ModelRef;
  entry: AgentModelDescriptor | null;
  runnerIds: Set<RunnerId>;
};

const refOf = (
  runtimeKind: RuntimeKind,
  { providerId, modelId }: Pick<ModelRef, "providerId" | "modelId">,
): ModelRef => ({ runtimeKind, providerId, modelId });

/** The catalogs of the view: of its runner when that runner has some, else of every runner. */
const catalogsOfView = <Catalog extends RunnerModelCatalog>(
  catalogs: readonly Catalog[],
  runnerId: RunnerId | null,
): readonly Catalog[] => {
  const own = catalogs.filter((catalog) => catalog.runnerId === runnerId);
  return own.length ? own : catalogs;
};

/** True while no catalog of the view names the models of a runtime, and one can still load. */
export const isRuntimeLoading = (
  catalogs: readonly RunnerModelCatalog[],
  runnerId: RunnerId | null,
  runtimeKind: RuntimeKind,
  /** An online runner of the view did not report its runtimes yet. */
  isPending: boolean,
): boolean => {
  if (isPending && runnerId !== null) return true;
  const own = catalogsOfView(catalogs, runnerId).filter(
    (entry) => entry.runtimeKind === runtimeKind,
  );
  return (
    (isPending || own.some((entry) => entry.isLoading)) &&
    own.every((entry) => entry.catalog === null)
  );
};

/**
 * The listed models of the view, in the order of the runtime, as the model picker shows them. A model
 * that only a later runner has comes after the model before it in the catalog of that runner. A runner
 * whose catalogs failed shows the models of the others.
 */
const listedModels = (catalogs: readonly RunnerModelCatalog[], runnerId: RunnerId | null) => {
  const loaded = catalogs.filter(({ catalog }) => catalog !== null);
  const own = catalogsOfView(catalogs, runnerId);
  const showsOwn = own.some((entry) => entry.catalog !== null || entry.isLoading);
  const models = new Map<string, ListedModel>();
  const order: ListedModel[] = [];
  for (const { catalog, runtimeKind, runnerId: owner } of showsOwn ? own : loaded) {
    let place = 0;
    for (const entry of catalog ? catalogEntries(catalog) : []) {
      const model = refOf(runtimeKind, entry);
      const key = modelRefKey(model);
      const known = models.get(key);
      const listed = known ?? { model, entry, runnerIds: new Set() };
      listed.runnerIds.add(owner);
      if (known) place = order.indexOf(known);
      else {
        models.set(key, listed);
        order.splice(place, 0, listed);
      }
      place += 1;
    }
  }
  return new Map(order.map((listed) => [modelRefKey(listed.model), listed]));
};

/**
 * True when an online runner does not have a model: it does not use the runtime, or its loaded
 * catalogs do not list the model. A catalog that did not load gives no answer.
 */
const isMissingSomewhere = (
  runtimes: readonly RunnerRuntimes[],
  catalogs: readonly RunnerModelCatalog[],
  runtimeKind: RuntimeKind,
  runnerIds: ReadonlySet<RunnerId>,
): boolean =>
  runtimes.some(({ runnerId, runtimeKinds }) => {
    if (runnerIds.has(runnerId)) return false;
    if (!runtimeKinds.includes(runtimeKind)) return true;
    const own = catalogs.filter(
      (entry) => entry.runnerId === runnerId && entry.runtimeKind === runtimeKind,
    );
    return own.length > 0 && own.every((entry) => entry.catalog !== null);
  });

/**
 * The models of a level, by runtime and provider. The view of all runners combines the catalogs of
 * every runner. A model with a saved choice stays in the list while no loaded runner has it.
 */
export const buildModelList = (
  settings: ModelSettings,
  catalogs: readonly RunnerModelCatalog[],
  runtimes: readonly RunnerRuntimes[],
  runnerId: RunnerId | null,
  isPending = false,
): ModelListGroup[] => {
  // The models of the other runners say nothing about a runner that did not report yet.
  if (isPending && runnerId !== null) return [];
  const isLoading = (runtimeKind: RuntimeKind) =>
    isRuntimeLoading(catalogs, runnerId, runtimeKind, isPending);
  const models = listedModels(catalogs, runnerId);
  const isLoaded = catalogs.some((entry) => entry.runnerId === runnerId && entry.catalog !== null);
  // A runner that is not loaded, such as an offline runner, also shows the choices that it follows.
  const savedLevels =
    runnerId === null
      ? settings.levels
      : isLoaded
        ? [modelSettingsLevel(settings, runnerId)]
        : modelSettingsLevels(settings, runnerId);
  for (const choice of savedLevels.flatMap((level) => level.choices)) {
    const model = refOf(choice.runtimeKind, choice);
    const key = modelRefKey(model);
    // A catalog that loads can still name the model.
    if (!models.has(key) && !isLoading(model.runtimeKind))
      models.set(key, { model, entry: null, runnerIds: new Set() });
  }

  const exceptions = new Map<string, ModelException[]>();
  for (const level of settings.levels) {
    if (level.runnerId === null) continue;
    for (const { enabled, favorite, ...choice } of level.choices) {
      const key = modelRefKey(choice);
      const exception = { runnerId: level.runnerId, enabled, favorite };
      exceptions.set(key, [...(exceptions.get(key) ?? []), exception]);
    }
  }

  const readChoice = modelChoiceReader(settings, runnerId);
  const groups = new Map<string, ModelListGroup>();
  for (const [key, { model, entry, runnerIds }] of models) {
    const { runtimeKind, providerId, modelId } = model;
    const groupKey = JSON.stringify([runtimeKind, providerId]);
    const group = groups.get(groupKey) ?? {
      key: groupKey,
      runtimeKind,
      runtimeLabel: RUNTIME_DESCRIPTORS_BY_KIND[runtimeKind].label,
      providerId,
      providerName: providerId,
      rows: [],
      onlyOn: null,
      isLoading: false,
    };
    if (entry) group.providerName = entry.providerName;
    const own = exceptions.get(key) ?? [];
    group.rows.push({
      key,
      model,
      name: entry?.modelName ?? modelId,
      aliases: entry?.aliases ?? [],
      ...readChoice(model),
      isException: own.some((exception) => exception.runnerId === runnerId),
      exceptions: runnerId === null ? own : [],
      onlyOn:
        runnerId === null &&
        runnerIds.size > 0 &&
        isMissingSomewhere(runtimes, catalogs, runtimeKind, runnerIds)
          ? [...runnerIds]
          : null,
      isUnlisted: entry === null,
    });
    groups.set(groupKey, group);
  }
  for (const { runtimeKind } of catalogs) {
    if (!isLoading(runtimeKind)) continue;
    const runtimeLabel = RUNTIME_DESCRIPTORS_BY_KIND[runtimeKind].label;
    groups.set(runtimeKind, {
      key: runtimeKind,
      runtimeKind,
      runtimeLabel,
      providerId: "",
      providerName: runtimeLabel,
      rows: [],
      onlyOn: null,
      isLoading: true,
    });
  }
  for (const group of groups.values()) {
    const [first] = group.rows;
    const shared = first?.onlyOn?.join();
    if (!first || !shared || group.rows.some((row) => row.onlyOn?.join() !== shared)) continue;
    group.onlyOn = first.onlyOn;
    group.rows = group.rows.map((row) => ({ ...row, onlyOn: null }));
  }
  const order = (kind: RuntimeKind) => knownRuntimeKindValues.indexOf(kind);
  return [...groups.values()].sort(
    (a, b) =>
      order(a.runtimeKind) - order(b.runtimeKind) || a.providerName.localeCompare(b.providerName),
  );
};

export type ModelListFilters = {
  search: string;
  status: "all" | "enabled" | "disabled" | "favorites" | "exceptions";
};

export const DEFAULT_MODEL_LIST_FILTERS: ModelListFilters = {
  search: "",
  status: "all",
};

const matchesStatus = (row: ModelListRow, status: ModelListFilters["status"]): boolean => {
  switch (status) {
    case "all":
      return true;
    case "enabled":
      return row.enabled;
    case "disabled":
      return !row.enabled;
    case "favorites":
      return row.favorite;
    case "exceptions":
      return row.isException || row.exceptions.length > 0;
  }
};

/** The rows that the view shows. Bulk actions change only these rows. */
export const filterModelList = (
  groups: readonly ModelListGroup[],
  { search, status }: ModelListFilters,
): ModelListGroup[] => {
  const terms = search.trim().toLowerCase().split(/\s+/);
  return groups.flatMap((group) => {
    if (group.isLoading) return [group];
    const scope = `${group.runtimeLabel} ${group.providerName} ${group.providerId}`.toLowerCase();
    const rows = group.rows.filter((row) => {
      const text = `${scope} ${row.name} ${row.model.modelId}`.toLowerCase();
      return matchesStatus(row, status) && terms.every((term) => text.includes(term));
    });
    return rows.length ? [{ ...group, rows }] : [];
  });
};

/** True when the filters leave models out, so the list shows results and not every provider. */
export const isModelListFiltered = ({ search, status }: ModelListFilters): boolean =>
  search.trim() !== "" || status !== "all";

/** Whether the models of a provider are on, as its switch shows it. */
export const modelGroupState = (rows: readonly ModelListRow[]): boolean | "mixed" => {
  const on = rows.filter((row) => row.enabled).length;
  return on > 0 && on < rows.length ? "mixed" : on > 0;
};

/** The names that several rows have. These rows show their model ID, to tell them apart. */
export const repeatedModelNames = (rows: readonly ModelListRow[]): ReadonlySet<string> => {
  const seen = new Set<string>();
  const repeated = new Set<string>();
  for (const { name } of rows) (seen.has(name) ? repeated : seen).add(name);
  return repeated;
};

/** How many values a runner sets itself. */
export const exceptionCount = (settings: ModelSettings, runnerId: RunnerId): number => {
  const level = modelSettingsLevel(settings, runnerId);
  return level.choices.length + savedModelSlots(level).length;
};
