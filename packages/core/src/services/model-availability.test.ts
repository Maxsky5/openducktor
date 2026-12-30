import { resolveInitialModelSelection } from "./model-selection-state";
import { sessionModelDescriptor } from "./model-catalog-selection";
import { OPENCODE_RUNTIME_DESCRIPTOR } from "@openducktor/contracts";
import { expect, test } from "bun:test";
import { disabledModelsSchema, type AgentModelDescriptor } from "@openducktor/contracts";
import {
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
test("partitions native models by exact pair and removes excluded defaults", () => {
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
  expect(result.catalog.disabledEntries).toEqual([models[0]]);
  expect(result.catalog.unlistedDisabledModels).toEqual([{ providerId: "a", modelIds: ["old"] }]);
  expect(result.catalog.defaultModelsByProvider).toEqual({ b: "x" });
  expect(native.models.catalog.models).toHaveLength(3);
  expect(
    exactModelProblem({ name: "Team" }, result.catalog, { providerId: "a", modelId: "x" }),
  ).toContain("“x” from “a” is disabled in profile “Team”");
  expect(
    exactModelProblem({ name: "Team" }, result.catalog, {
      providerId: "b",
      modelId: "x",
      variant: "unsupported",
    }),
  ).toContain("Set model.effort to null");
});
test("a profile with no enabled models directs the user to settings even for an old ID", () => {
  const catalog = { models: [], disabledEntries: [model("a", "x")], defaultModelsByProvider: {} };
  for (const modelId of ["x", "old"]) {
    const problem = exactModelProblem({ name: "Team" }, catalog, { providerId: "a", modelId });
    expect(problem).toContain("No models are enabled in profile “Team”");
    expect(problem).toContain("Settings > Agent runtimes");
    expect(problem).not.toContain("choose a different model");
  }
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
    const result = withModelAvailability(
      { models: { status: "available", catalog: native } },
      [{ providerId: "team", modelIds: ["old"] }],
      "Review",
    ).models;
    if (result?.status !== "available") throw new Error("Missing catalog");
    const { catalog } = result;
    expect(disabledSelectionMessage(catalog, selectedModel)).toContain(
      "“old” from “team” is disabled in profile “Review”",
    );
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
