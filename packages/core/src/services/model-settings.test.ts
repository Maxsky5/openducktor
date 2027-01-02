import { describe, expect, test } from "bun:test";
import type {
  AgentModelDefault,
  ModelRef,
  ModelSettings,
  ModelSettingsEdit,
} from "@openducktor/contracts";
import {
  applyModelSettingsEdit,
  disabledModelsFor,
  EMPTY_MODEL_SETTINGS,
  favoriteEditFor,
  favoriteModelsFor,
  mergeModelDefaults,
  modelChoiceReader,
  modelSettingsLevel,
  modelSettingsLevels,
  resolveModelDefault,
  resolveNamingModel,
} from "./model-settings";

const LAPTOP = "00000000-0000-4000-8000-000000000001";
const SERVER = "00000000-0000-4000-8000-000000000002";
const ref = (modelId: string): ModelRef => ({
  runtimeKind: "claude",
  providerId: "claude",
  modelId,
});
const model = (modelId: string, runtimeProfileId?: string): AgentModelDefault => ({
  ...ref(modelId),
  ...(runtimeProfileId && { runtimeProfileId }),
});
const apply = (...edits: ModelSettingsEdit[]): ModelSettings =>
  edits.reduce(applyModelSettingsEdit, EMPTY_MODEL_SETTINGS);
const choose = (
  runnerId: string | null,
  modelIds: string[],
  values: { enabled?: boolean; favorite?: boolean },
): ModelSettingsEdit => ({ type: "choices", runnerId, models: modelIds.map(ref), ...values });
const setDefault = (
  runnerId: string | null,
  value: AgentModelDefault | null,
  roleId?: string,
): ModelSettingsEdit => ({
  type: "default",
  runnerId,
  slot: roleId ? { kind: "role", roleId } : { kind: "default" },
  model: value,
});

describe("model choices", () => {
  test("a new model is on everywhere and is no favorite", () => {
    expect(modelChoiceReader(EMPTY_MODEL_SETTINGS, LAPTOP)(ref("opus"))).toEqual({
      enabled: true,
      favorite: false,
    });
  });

  test("a runner follows the shared list except for its exceptions", () => {
    const settings = apply(
      choose(null, ["opus", "haiku"], { enabled: false }),
      choose(null, ["opus"], { favorite: true }),
      choose(LAPTOP, ["opus"], { enabled: true }),
    );
    expect(disabledModelsFor(settings, LAPTOP, "claude")).toEqual([
      { providerId: "claude", modelIds: ["haiku"] },
    ]);
    expect(disabledModelsFor(settings, SERVER, "claude")).toEqual([
      { providerId: "claude", modelIds: ["opus", "haiku"] },
    ]);
    expect(disabledModelsFor(settings, SERVER, "codex")).toEqual([]);
    // The exception covers only on/off, so the favorite still follows the shared list.
    expect(favoriteModelsFor(settings, LAPTOP)).toEqual([ref("opus")]);
  });

  test("the exception goes away when the runner gets the shared value back", () => {
    const settings = apply(
      choose(LAPTOP, ["opus"], { enabled: false }),
      choose(LAPTOP, ["opus"], { enabled: true }),
    );
    expect(settings.levels).toEqual([]);
  });

  test("a shared change keeps each exception, also one that now has the same value", () => {
    const settings = apply(
      choose(LAPTOP, ["opus"], { enabled: false }),
      choose(null, ["opus"], { enabled: false }),
      choose(null, ["opus"], { enabled: true }),
    );
    expect(modelChoiceReader(settings, LAPTOP)(ref("opus")).enabled).toBe(false);
    expect(modelChoiceReader(settings, SERVER)(ref("opus")).enabled).toBe(true);
  });

  test("a favorite from a model picker changes the shared list or the exception of its runner", () => {
    const shared = apply(favoriteEditFor(EMPTY_MODEL_SETTINGS, LAPTOP, ref("opus"), true));
    expect(favoriteModelsFor(shared, SERVER)).toEqual([ref("opus")]);
    const exception = applyModelSettingsEdit(shared, choose(LAPTOP, ["opus"], { favorite: false }));
    const edited = applyModelSettingsEdit(
      exception,
      favoriteEditFor(exception, LAPTOP, ref("opus"), true),
    );
    expect(edited).toEqual(shared);
  });
});

describe("model defaults", () => {
  test("the first level with a value wins, and the role wins inside a level", () => {
    const settings = apply(
      setDefault(null, model("shared")),
      setDefault(null, model("shared-build"), "build"),
      setDefault(LAPTOP, model("laptop")),
    );
    const repository = { defaultModel: model("repo"), agentDefaults: { qa: model("repo-qa") } };
    const pick = (runnerId: string, role: string | null, withRepository = false) =>
      resolveModelDefault(
        [...(withRepository ? [repository] : []), ...modelSettingsLevels(settings, runnerId)],
        role,
      )?.model.modelId;
    expect(pick(LAPTOP, "qa", true)).toBe("repo-qa");
    expect(pick(LAPTOP, "build", true)).toBe("repo");
    expect(pick(LAPTOP, "build")).toBe("laptop");
    expect(pick(SERVER, "build")).toBe("shared-build");
    expect(pick(SERVER, null)).toBe("shared");
    expect(resolveModelDefault(modelSettingsLevels(EMPTY_MODEL_SETTINGS, LAPTOP), null)).toBeNull();
  });

  test("merged defaults resolve as their levels do", () => {
    const levels = modelSettingsLevels(
      apply(
        setDefault(null, model("shared")),
        setDefault(null, model("shared-build"), "build"),
        setDefault(LAPTOP, model("laptop")),
      ),
      LAPTOP,
    );
    const merged = mergeModelDefaults(levels);
    for (const role of ["build", "qa", null])
      expect(resolveModelDefault([merged], role)?.model).toEqual(
        resolveModelDefault(levels, role)!.model,
      );
  });

  test("naming stays off until a level sets it", () => {
    const naming = { type: "default", slot: { kind: "naming" }, model: model("haiku") } as const;
    const settings = apply({ ...naming, runnerId: null });
    expect(resolveNamingModel(modelSettingsLevels(EMPTY_MODEL_SETTINGS, LAPTOP))).toBeNull();
    expect(resolveNamingModel(modelSettingsLevels(settings, LAPTOP))?.model.modelId).toBe("haiku");
  });

  test("a runner default is an exception only while it changes the model of the runner", () => {
    const shared = apply(setDefault(null, model("shared")));
    const same = applyModelSettingsEdit(shared, setDefault(LAPTOP, model("shared", "claude")));
    expect(same).toEqual(shared);
    const profile = applyModelSettingsEdit(shared, setDefault(LAPTOP, model("shared", "team")));
    expect(modelSettingsLevel(profile, LAPTOP).defaultModel?.runtimeProfileId).toBe("team");

    // The laptop default hides the shared role model, so the same role model needs an exception.
    const hidden = apply(
      setDefault(null, model("build"), "build"),
      setDefault(LAPTOP, model("laptop")),
      setDefault(LAPTOP, model("build"), "build"),
    );
    expect(modelSettingsLevel(hidden, LAPTOP).agentDefaults.build?.modelId).toBe("build");
  });

  test("a reset removes every exception of one runner", () => {
    const shared = apply(
      setDefault(null, model("shared")),
      choose(SERVER, ["opus"], { enabled: false }),
    );
    const settings = [
      setDefault(LAPTOP, model("laptop")),
      choose(LAPTOP, ["opus"], { favorite: true }),
      { type: "reset", runnerId: LAPTOP } as const,
    ].reduce(applyModelSettingsEdit, shared);
    expect(settings).toEqual(shared);
  });
});
