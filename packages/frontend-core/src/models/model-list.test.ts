import { describe, expect, test } from "bun:test";
import type {
  AgentModelCatalog,
  AgentModelDefault,
  ModelSettings,
  ModelSettingsEdit,
} from "@openducktor/contracts";
import { applyModelSettingsEdit, EMPTY_MODEL_SETTINGS } from "@openducktor/core";
import { buildModelDefaultRows, modelUsesOfRow, type ProfileModelCatalog } from "./model-defaults";
import {
  buildModelList,
  DEFAULT_MODEL_LIST_FILTERS,
  filterModelList,
  modelGroupState,
  type RunnerRuntimes,
} from "./model-list";

const LAPTOP = "00000000-0000-4000-8000-000000000001";
const SERVER = "00000000-0000-4000-8000-000000000002";
const roles = [{ role: "build", label: "Builder" }];

const claude = (modelId: string) =>
  ({ runtimeKind: "claude", providerId: "claude", modelId }) as const;
const entry = (modelId: string, aliases: string[] = []) => ({
  id: modelId,
  modelId,
  modelName: modelId.toUpperCase(),
  providerId: "claude",
  providerName: "Claude",
  variants: [],
  aliases,
});
const catalog = (...models: ReturnType<typeof entry>[]): AgentModelCatalog => ({
  models,
  defaultModelsByProvider: {},
});
const loading = (catalog: ProfileModelCatalog): ProfileModelCatalog => ({
  ...catalog,
  isLoading: true,
});
const on = (runnerId: string, models: AgentModelCatalog | null): ProfileModelCatalog => ({
  runnerId,
  runtimeKind: "claude",
  runtimeProfileId: "claude",
  catalog: models,
});
const apply = (...edits: ModelSettingsEdit[]): ModelSettings =>
  edits.reduce(applyModelSettingsEdit, EMPTY_MODEL_SETTINGS);
const turn = (runnerId: string | null, modelId: string, enabled: boolean): ModelSettingsEdit => ({
  type: "choices",
  runnerId,
  models: [claude(modelId)],
  enabled,
});
const setDefault = (runnerId: string | null, model: AgentModelDefault): ModelSettingsEdit => ({
  type: "default",
  runnerId,
  slot: { kind: "default" },
  model,
});
/** The online runners of `catalogs`, which use only the runtimes that `catalogs` has. */
const runtimesOf = (catalogs: readonly ProfileModelCatalog[]): RunnerRuntimes[] =>
  [...new Set(catalogs.map(({ runnerId }) => runnerId))].map((runnerId) => ({
    runnerId,
    runtimeKinds: catalogs
      .filter((row) => row.runnerId === runnerId)
      .map(({ runtimeKind }) => runtimeKind),
  }));
const groupsOf = (
  settings: ModelSettings,
  catalogs: readonly ProfileModelCatalog[],
  runnerId: string | null,
) => buildModelList(settings, catalogs, runtimesOf(catalogs), runnerId);
const rowsOf = (...args: Parameters<typeof groupsOf>) =>
  groupsOf(...args).flatMap((group) => group.rows);

describe("model list", () => {
  const catalogs = [
    on(LAPTOP, catalog(entry("opus"), entry("haiku"))),
    on(SERVER, catalog(entry("opus"))),
  ];

  test("combines the runners and names them only for a model that some do not have", () => {
    const rows = rowsOf(EMPTY_MODEL_SETTINGS, catalogs, null);
    expect(rows.map(({ name, onlyOn }) => [name, onlyOn])).toEqual([
      ["OPUS", null],
      ["HAIKU", [LAPTOP]],
    ]);
  });

  test("keeps the order of the runtime, also for a model that only a later runner has", () => {
    const names = (...own: string[][]) =>
      rowsOf(
        EMPTY_MODEL_SETTINGS,
        own.map((ids, index) =>
          on([LAPTOP, SERVER][index]!, catalog(...ids.map((modelId) => entry(modelId)))),
        ),
        null,
      ).map((row) => row.name);
    expect(names(["opus-5", "opus-4", "haiku-5"])).toEqual(["OPUS-5", "OPUS-4", "HAIKU-5"]);
    expect(names(["opus-5", "haiku-5"], ["opus-6", "opus-5", "opus-4", "haiku-5"])).toEqual([
      "OPUS-6",
      "OPUS-5",
      "OPUS-4",
      "HAIKU-5",
    ]);
  });

  test("a runner view lists its own models, and every model while the runner is not loaded", () => {
    expect(rowsOf(EMPTY_MODEL_SETTINGS, catalogs, SERVER).map((row) => row.name)).toEqual(["OPUS"]);
    const offline = rowsOf(EMPTY_MODEL_SETTINGS, [catalogs[0]!, on(SERVER, null)], SERVER);
    expect(offline.map((row) => row.name)).toEqual(["OPUS", "HAIKU"]);
  });

  test("a catalog that did not load tells nothing about its models", () => {
    const unread = { ...on(SERVER, null), runtimeKind: "codex" } as const;
    const both = [on(LAPTOP, catalog(entry("opus"))), on(SERVER, null), unread];
    expect(groupsOf(EMPTY_MODEL_SETTINGS, both, null)).toMatchObject([
      { onlyOn: null, rows: [{ name: "OPUS", onlyOn: null }] },
    ]);
  });

  test("an offline runner shows the shared choices that no online runner lists", () => {
    const settings = apply(turn(null, "opus", false));
    expect(rowsOf(settings, [], SERVER)).toMatchObject([
      { name: "opus", enabled: false, isException: false, isUnlisted: true },
    ]);
    // A loaded runner shows only the models that it has or that it has an exception for.
    expect(rowsOf(settings, [on(SERVER, catalog(entry("haiku")))], SERVER)).toMatchObject([
      { name: "HAIKU" },
    ]);
  });

  test("a model that turns off keeps its place", () => {
    const off: AgentModelCatalog = {
      ...catalog(entry("opus-10"), entry("opus-4")),
      disabledEntries: [{ ...entry("opus-9"), position: 1 }],
    };
    expect(rowsOf(EMPTY_MODEL_SETTINGS, [on(LAPTOP, off)], null).map((row) => row.name)).toEqual([
      "OPUS-10",
      "OPUS-9",
      "OPUS-4",
    ]);
  });

  test("shows each exception on the row of all runners and keeps the shared value", () => {
    const settings = apply(turn(SERVER, "opus", false));
    const shared = rowsOf(settings, catalogs, null).find((row) => row.name === "OPUS");
    expect(shared).toMatchObject({ enabled: true, isException: false });
    expect(shared?.exceptions).toMatchObject([{ runnerId: SERVER, enabled: false }]);
    expect(rowsOf(settings, catalogs, SERVER)[0]).toMatchObject({
      enabled: false,
      isException: true,
      exceptions: [],
    });
  });

  test("keeps the row of a saved choice that no runner lists", () => {
    const [, , retired] = rowsOf(apply(turn(null, "retired", false)), catalogs, null);
    expect(retired).toMatchObject({ name: "retired", enabled: false, isUnlisted: true });
  });

  test("a provider that only some runners have names them once", () => {
    const codex = {
      ...on(SERVER, catalog(entry("gpt"), entry("o3"))),
      runtimeKind: "codex",
    } as const;
    const groups = groupsOf(
      EMPTY_MODEL_SETTINGS,
      [on(LAPTOP, catalog(entry("opus"))), codex],
      null,
    );
    expect(groups.map((group) => group.onlyOn)).toEqual([[SERVER], [LAPTOP]]);
    expect(groups.flatMap((group) => group.rows).every((row) => row.onlyOn === null)).toBe(true);
  });

  test("a runtime that loads has a place in the list, and no saved choice shows its ID", () => {
    const settings = apply(turn(null, "opus", false));
    const groups = groupsOf(settings, [loading(on(SERVER, null))], null);
    expect(groups).toMatchObject([{ runtimeLabel: "Claude", rows: [], isLoading: true }]);
    const shown = (filters: Partial<typeof DEFAULT_MODEL_LIST_FILTERS>) =>
      filterModelList(groups, { ...DEFAULT_MODEL_LIST_FILTERS, ...filters }).length;
    expect(shown({ status: "disabled" })).toBe(1);
    // One loaded runner names the models of all runners.
    expect(groupsOf(settings, [catalogs[0]!, loading(on(SERVER, null))], null)).toMatchObject([
      { isLoading: false },
    ]);
  });

  test("a runner that did not report its runtimes does not show the models of the others", () => {
    expect(
      buildModelList(EMPTY_MODEL_SETTINGS, catalogs, runtimesOf(catalogs), SERVER, true),
    ).toEqual([]);
  });

  test("filters by every search word, also of the provider, and by status", () => {
    const groups = groupsOf(apply(turn(null, "haiku", false)), catalogs, null);
    const names = (filters: Partial<typeof DEFAULT_MODEL_LIST_FILTERS>) =>
      filterModelList(groups, { ...DEFAULT_MODEL_LIST_FILTERS, ...filters }).flatMap((group) =>
        group.rows.map((row) => row.name),
      );
    expect(names({ search: "claude op" })).toEqual(["OPUS"]);
    expect(names({ status: "disabled" })).toEqual(["HAIKU"]);
    expect(names({ status: "exceptions" })).toEqual([]);
  });
});

test("the switch of a provider is mixed while only some of its models are on", () => {
  const catalogs = [on(LAPTOP, catalog(entry("opus"), entry("haiku")))];
  const state = (...edits: ModelSettingsEdit[]) =>
    modelGroupState(rowsOf(apply(...edits), catalogs, null));
  expect(state()).toBe(true);
  expect(state(turn(null, "opus", false))).toBe("mixed");
  expect(state(turn(null, "opus", false), turn(null, "haiku", false))).toBe(false);
});

describe("model defaults of a level", () => {
  test("a shared model has a problem only when no runner that follows it can use it", () => {
    const off = on(LAPTOP, { ...catalog(), disabledEntries: [entry("opus")] });
    const shared = apply(setDefault(null, claude("opus")));
    const problem = (settings: ModelSettings, catalogs: ProfileModelCatalog[]) =>
      buildModelDefaultRows({
        settings,
        runnerId: null,
        roles,
        catalogs,
        runtimes: runtimesOf(catalogs),
      })[0]?.problem;
    expect(problem(shared, [off, on(SERVER, catalog(entry("opus")))])).toBeNull();
    expect(problem(shared, [off, on(SERVER, catalog(entry("haiku")))])).toBe("off");
    expect(problem(shared, [on(SERVER, catalog(entry("haiku")))])).toBe("missing");
    // The server has its own model, so the shared one works on no runner.
    const own = applyModelSettingsEdit(shared, setDefault(SERVER, claude("haiku")));
    expect(problem(own, [off, on(SERVER, catalog(entry("opus")))])).toBe("off");
    // The level turned its own default off, so an exception of the server does not help.
    const turnedOff = applyModelSettingsEdit(shared, turn(null, "opus", false));
    expect(problem(turnedOff, [off, on(SERVER, catalog(entry("opus")))])).toBe("off");
  });

  test("a runner that reported no enabled profile has no model, and one that reported nothing is unknown", () => {
    const settings = apply(setDefault(null, claude("opus")));
    const problem = (runtimes: RunnerRuntimes[], runnerId: string | null) =>
      buildModelDefaultRows({ settings, runnerId, roles, catalogs: [], runtimes })[0]?.problem;
    const empty = [{ runnerId: SERVER, runtimeKinds: [] }];
    expect(problem(empty, null)).toBe("missing");
    expect(problem(empty, SERVER)).toBe("missing");
    expect(problem([], null)).toBeNull();
  });

  test("names the model that the level can turn on, also for a default with another ID", () => {
    const off = { ...catalog(), disabledEntries: [entry("opus", ["opus-latest"])] };
    const row = (settings: ModelSettings) =>
      buildModelDefaultRows({
        settings,
        runnerId: LAPTOP,
        roles,
        catalogs: [on(LAPTOP, off)],
        runtimes: runtimesOf([on(LAPTOP, off)]),
      })[0];
    const alias = setDefault(null, claude("opus-latest"));
    expect(row(apply(alias, turn(null, "opus", false)))).toMatchObject({
      problem: "off",
      offModel: claude("opus"),
    });
    // An older runner can turn a model off itself.
    expect(row(apply(alias))).toMatchObject({ problem: "off", offModel: null });
  });

  test("a default waits for the catalog that names its model", () => {
    const isLoading = (catalogs: ProfileModelCatalog[], isPending = false) =>
      buildModelDefaultRows({
        settings: apply(setDefault(null, claude("opus"))),
        runnerId: null,
        roles,
        catalogs,
        runtimes: [],
        isPending,
      }).map((row) => row.isLoading);
    expect(isLoading([loading(on(LAPTOP, null))])).toEqual([true, false, true]);
    expect(isLoading([on(LAPTOP, null)])).toEqual([false, false, false]);
    expect(isLoading([], true)).toEqual([true, false, true]);
    expect(isLoading([on(LAPTOP, catalog(entry("opus")))], true)).toEqual([false, false, false]);
  });

  test("a role row shows the level that gives its model", () => {
    const settings = apply(
      setDefault(null, claude("opus")),
      {
        type: "default",
        runnerId: null,
        slot: { kind: "role", roleId: "build" },
        model: claude("x"),
      },
      setDefault(SERVER, claude("haiku")),
    );
    const row = buildModelDefaultRows({
      settings,
      runnerId: SERVER,
      roles,
      catalogs: [],
      runtimes: [],
    })[2];
    expect(row).toMatchObject({
      label: "Builder",
      own: null,
      effective: { model: claude("haiku"), runnerId: SERVER },
    });
  });

  test("a row finds the defaults that use its model, also by an alias", () => {
    const rows = rowsOf(
      EMPTY_MODEL_SETTINGS,
      [on(LAPTOP, catalog(entry("opus", ["opus-latest"])))],
      null,
    );
    const uses = [
      { label: "Default model", model: claude("opus") },
      { label: "Default model on Server", model: claude("opus-latest") },
      { label: "Naming model", model: claude("haiku") },
    ];
    expect(modelUsesOfRow(rows[0]!, uses).map((use) => use.label)).toEqual([
      "Default model",
      "Default model on Server",
    ]);
  });
});
