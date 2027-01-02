import { resolveInitialModelSelection } from "./model-selection-state";
import { pickCatalogDefaultModel, sessionModelDescriptor } from "./model-catalog-selection";
import { OPENCODE_RUNTIME_DESCRIPTOR } from "@openducktor/contracts";
import { expect, test } from "bun:test";
import {
  type AgentModelCatalog,
  type AgentModelDescriptor,
  disabledModelsSchema,
} from "@openducktor/contracts";
import {
  catalogDisabledModels,
  catalogWithAvailability,
  disabledSelectionMessage,
  exactModelProblem,
  missingEffortProblem,
  subagentModelSelection,
  withModelAvailability,
} from "./model-availability";

const model = (providerId: string, modelId: string): AgentModelDescriptor => ({
  providerId,
  modelId,
  id: modelId,
  modelName: modelId,
  providerName: providerId,
  variants: [],
});
test("partitions native models by exact pair", () => {
  const models = [model("a", "x"), model("b", "x"), model("a", "X")];
  const native = {
    models: {
      status: "available" as const,
      catalog: { models, defaultModelsByProvider: { a: "x", b: "x" } },
    },
  };
  const result = withModelAvailability(native, [
    { providerId: "a", modelIds: ["x", "old"] },
  ]).models;
  if (result?.status !== "available") throw new Error("Missing catalog");
  expect(result.catalog.models).toEqual(models.slice(1));
  expect(result.catalog.disabledEntries).toEqual([{ ...models[0]!, position: 0 }]);
  expect(result.catalog.unlistedDisabledModels).toEqual([{ providerId: "a", modelIds: ["old"] }]);
  expect(native.models.catalog.models).toHaveLength(3);
  expect(
    exactModelProblem({ name: "Team" }, result.catalog, { providerId: "a", modelId: "x" }),
  ).toContain("“x” from “a” is off. Turn it on in Settings > Models");
  expect(
    exactModelProblem({ name: "Team" }, result.catalog, {
      providerId: "b",
      modelId: "x",
      variant: "unsupported",
    }),
  ).toContain("Set model.effort to null");
});
test("a new split of a catalog replaces the earlier one", () => {
  const catalog = {
    models: [model("a", "x"), model("a", "y")],
    defaultModelsByProvider: {},
  };
  const off = (...modelIds: string[]) => [{ providerId: "a", modelIds }];
  const first = catalogWithAvailability(catalog, off("x", "old"));
  expect(catalogDisabledModels(first)).toEqual(off("x", "old"));
  const second = catalogWithAvailability(first, off("y"));
  expect(second.models.map((entry) => entry.modelId)).toEqual(["x"]);
  expect(catalogDisabledModels(second)).toEqual(off("y"));
  expect(catalogDisabledModels(catalogWithAvailability(second, []))).toEqual([]);
});
test("a model that is on again goes back to its place in the list of the runtime", () => {
  const ids = (catalog: AgentModelCatalog) => catalog.models.map((entry) => entry.modelId);
  const models = ["v", "w", "x", "y", "z"].map((id) => model("a", id));
  const off = (...modelIds: string[]) => [{ providerId: "a", modelIds }];
  const split = catalogWithAvailability(
    { models, defaultModelsByProvider: {} },
    off("w", "y", "z"),
  );
  expect(ids(split)).toEqual(["v", "x"]);
  const second = catalogWithAvailability(split, off("v", "z"));
  expect(ids(second)).toEqual(["w", "x", "y"]);
  expect(catalogWithAvailability(second, []).models).toEqual(models);

  const older = { models: [model("a", "x")], disabledEntries: [model("a", "v")] };
  expect(ids(catalogWithAvailability({ ...older, defaultModelsByProvider: {} }, []))).toEqual([
    "x",
    "v",
  ]);
});
test("a catalog with no enabled models directs the user to settings even for an old ID", () => {
  const catalog = { models: [], disabledEntries: [model("a", "x")], defaultModelsByProvider: {} };
  for (const modelId of ["x", "old"]) {
    const problem = exactModelProblem({ name: "Team" }, catalog, { providerId: "a", modelId });
    expect(problem).toContain("No models are on");
    expect(problem).toContain("Settings > Models");
    expect(problem).not.toContain("choose a different model");
  }
});
test("the default model of a runtime is the default again after it turns off and on", () => {
  const catalog = {
    models: [model("a", "x"), model("a", "y")],
    defaultModelsByProvider: { a: "y" },
  };
  const off = catalogWithAvailability(catalog, [{ providerId: "a", modelIds: ["y"] }]);
  expect(pickCatalogDefaultModel(off)?.modelId).toBe("x");
  expect(pickCatalogDefaultModel(catalogWithAvailability(off, []))?.modelId).toBe("y");
});
test("the message of a model that is off names it as the pickers do, also for an alias", () => {
  const opus = { ...model("claude", "claude-opus-5-6"), aliases: ["opus"] };
  const catalog = {
    defaultModelsByProvider: {},
    models: [model("claude", "haiku")],
    disabledEntries: [{ ...opus, modelName: "Opus 5.6", providerName: "Claude" }],
  };
  for (const modelId of ["claude-opus-5-6", "opus"])
    expect(disabledSelectionMessage(catalog, { providerId: "claude", modelId })).toStartWith(
      "“Opus 5.6” from “Claude” is off.",
    );
});
test.each(["present", "missing", "alias"])(
  "a disabled saved ID cannot resolve to a different target when %s",
  (status) => {
    const selectedModel = { runtimeKind: "opencode" as const, providerId: "team", modelId: "old" };
    const native = {
      runtime: OPENCODE_RUNTIME_DESCRIPTOR,
      defaultModelsByProvider: { team: "new" },
      models: [{ ...model("team", "new"), aliases: status === "missing" ? [] : ["old"] }],
    };
    if (status === "present") native.models.push({ ...model("team", "old"), aliases: [] });
    const result = withModelAvailability({ models: { status: "available", catalog: native } }, [
      { providerId: "team", modelIds: ["old"] },
    ]).models;
    if (result?.status !== "available") throw new Error("Missing catalog");
    const { catalog } = result;
    expect(disabledSelectionMessage(catalog, selectedModel)).toContain("“old” from “team” is off.");
    expect(
      resolveInitialModelSelection({
        runtimeKind: "opencode",
        catalog,
        selectedModel: null,
        defaultSelection: selectedModel,
      }),
    ).toBeNull();
    expect(
      resolveInitialModelSelection({
        runtimeKind: "opencode",
        catalog,
        selectedModel,
        defaultSelection: { ...selectedModel, modelId: "new" },
      }),
    ).toBeNull();
  },
);
test("a missing disabled model does not borrow another disabled model's details", () => {
  const catalog = {
    models: [model("team", "enabled")],
    defaultModelsByProvider: {},
    disabledEntries: [{ ...model("team", "other"), aliases: ["old"] }],
    unlistedDisabledModels: [{ providerId: "team", modelIds: ["old"] }],
  };
  expect(sessionModelDescriptor(catalog, { providerId: "team", modelId: "old" })).toBeNull();
});

test("rejects duplicate or blank exclusions", () => {
  const row = { providerId: "a", modelIds: ["x"] };
  for (const disabled of [
    [row, row],
    [{ ...row, modelIds: ["x", "x"] }],
    [{ ...row, modelIds: [" "] }],
  ])
    expect(disabledModelsSchema.safeParse(disabled).success).toBe(false);
});
test("inherits the active profile only for the same harness", () => {
  const parent = { runtimeKind: "codex", runtimeProfileId: "team" } as const;
  const target = { providerId: "p", modelId: "x" };
  expect(subagentModelSelection(parent, target)).toEqual({ ...target, ...parent });
  expect(subagentModelSelection(parent, { ...target, runtimeKind: "codex" })).toEqual({
    ...target,
    ...parent,
  });
  expect(
    subagentModelSelection(parent, { ...target, runtimeKind: "claude" }).runtimeProfileId,
  ).toBe("claude");
  expect(
    subagentModelSelection(parent, { ...target, runtimeKind: "claude", runtimeProfileId: "other" })
      .runtimeProfileId,
  ).toBe("other");
});

test("a subagent launch names an effort when its model has efforts", () => {
  const catalog = {
    models: [{ ...model("a", "x"), variants: ["low", "high"] }, model("a", "plain")],
    defaultModelsByProvider: {},
  };
  const target = { providerId: "a", modelId: "x" };
  expect(missingEffortProblem(catalog, target)).toContain("Set model.effort to one of: low, high.");
  expect(missingEffortProblem(catalog, { ...target, variant: "low" })).toBeNull();
  expect(missingEffortProblem(catalog, { ...target, modelId: "plain" })).toBeNull();
  expect(exactModelProblem({ name: "Team" }, catalog, { ...target, variant: "extreme" })).toContain(
    "Set model.effort to one of: low, high.",
  );
});
