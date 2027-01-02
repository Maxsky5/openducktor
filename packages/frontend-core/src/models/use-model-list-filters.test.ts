import "../test-support/dom-environment";
import { expect, test } from "bun:test";
import { createHookHarness } from "../test-support/react-hook-harness";
import type { ModelListGroup, ModelListRow } from "./model-list";
import { useModelListFilters } from "./use-model-list-filters";

const row = (modelId: string): ModelListRow => ({
  key: modelId,
  model: { runtimeKind: "opencode", providerId: "go", modelId },
  name: modelId,
  aliases: [],
  enabled: true,
  favorite: false,
  isException: false,
  exceptions: [],
  onlyOn: null,
  isUnlisted: false,
});
const group = (key: string, ...models: string[]): ModelListGroup => ({
  key,
  runtimeKind: "opencode",
  runtimeLabel: "OpenCode",
  providerId: key,
  providerName: key,
  rows: models.map(row),
  onlyOn: null,
  isLoading: false,
});

const open = async (groups: ModelListGroup[]) => {
  const harness = createHookHarness(useModelListFilters, groups);
  await harness.mount();
  return { harness, keys: () => [...harness.getLatest().openGroups] };
};

test("providers start closed, a search opens its results, and a clear brings back the overview", async () => {
  const { harness, keys } = await open([group("api", "opus", "luna"), group("go", "luna")]);
  expect(keys()).toEqual([]);
  await harness.run((list) => list.toggleGroup("api"));
  expect(keys()).toEqual(["api"]);

  await harness.run((list) => list.setFilters({ search: "luna" }));
  expect(keys()).toEqual(["api", "go"]);
  await harness.run((list) => list.toggleGroup("api"));
  expect(keys()).toEqual(["go"]);
  await harness.run((list) => list.setFilters({ search: "lun" }));
  expect(keys()).toEqual(["api", "go"]);

  await harness.run((list) => list.setFilters({ search: "" }));
  expect(keys()).toEqual(["api"]);
  await harness.unmount();
});

test("expands and collapses every provider, and an only provider starts open", async () => {
  const several = await open([group("api", "opus"), group("go", "luna")]);
  await several.harness.run((list) => list.setAllOpen(true));
  expect(several.keys()).toEqual(["api", "go"]);
  await several.harness.run((list) => list.setAllOpen(false));
  expect(several.keys()).toEqual([]);
  await several.harness.unmount();

  const only = await open([group("go", "luna")]);
  expect(only.keys()).toEqual(["go"]);
  await only.harness.unmount();
});
