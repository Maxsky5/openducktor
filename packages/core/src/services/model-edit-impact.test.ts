import { describe, expect, test } from "bun:test";
import type { ModelSettingsEdit, ModelSettingsUpdateInput } from "@openducktor/contracts";
import { modelEditImpact, type RepositoryModels } from "./model-edit-impact";
import { applyModelSettingsEdit, EMPTY_MODEL_SETTINGS } from "./model-settings";

const SERVER = "20000000-0000-4000-8000-000000000001";
const LAPTOP = "20000000-0000-4000-8000-000000000002";
const claude = (modelId: string) =>
  ({ runtimeKind: "claude", providerId: "claude", modelId }) as const;
const turn = (runnerId: string | null, modelId: string, enabled: boolean): ModelSettingsEdit => ({
  type: "choices",
  runnerId,
  models: [claude(modelId)],
  enabled,
});
const setDefault = (runnerId: string | null, modelId: string): ModelSettingsEdit => ({
  type: "default",
  runnerId,
  slot: { kind: "default" },
  model: claude(modelId),
});
const website = (runnerId: string): RepositoryModels => ({
  workspaceId: "website",
  workspaceName: "Website",
  runnerIds: [runnerId],
  defaultModel: claude("opus"),
  agentDefaults: {},
});

/** The owners of the defaults that the last edit breaks, or null when it turns no model off. */
const broken = (
  before: readonly ModelSettingsEdit[],
  edit: ModelSettingsEdit,
  repositories: readonly RepositoryModels[] = [],
  aliases?: ModelSettingsUpdateInput["aliases"],
) => {
  const settings = before.reduce(applyModelSettingsEdit, EMPTY_MODEL_SETTINGS);
  const impact = modelEditImpact(settings, { edit, aliases }, repositories, []);
  return (
    impact &&
    impact.uses.map(({ owner }) => (owner.type === "level" ? owner.runnerId : owner.workspaceId))
  );
};

describe("modelEditImpact", () => {
  test("a shared edit keeps the default of a runner that has the model on with an exception", () => {
    const before = [
      setDefault(null, "opus"),
      setDefault(SERVER, "opus"),
      turn(null, "opus", false),
      turn(SERVER, "opus", true),
      // The exception stays after the shared value returns to on.
      turn(null, "opus", true),
    ];
    expect(broken(before, turn(null, "opus", false), [website(LAPTOP)])).toEqual([null, "website"]);
    expect(broken(before, turn(null, "opus", false), [website(SERVER)])).toEqual([null]);
  });

  test("a default can name its model with an alias", () => {
    const aliases = [{ model: claude("opus"), modelIds: ["opus-latest"] }];
    const before = [setDefault(null, "opus-latest")];
    expect(broken(before, turn(null, "opus", false), [], aliases)).toEqual([null]);
    expect(broken(before, turn(null, "opus", false))).toEqual([]);
  });

  test("a reset names the defaults that stay, not the ones that it removes", () => {
    const before = [
      turn(null, "opus", false),
      turn(SERVER, "opus", true),
      setDefault(SERVER, "opus"),
    ];
    const reset = { type: "reset", runnerId: SERVER } as const;
    expect(broken(before, reset, [website(SERVER)])).toEqual(["website"]);
    expect(broken(before, turn(SERVER, "opus", false), [website(SERVER)])).toEqual([
      SERVER,
      "website",
    ]);
    // The shared default applies again on the runner, where its model turns off.
    expect(broken([...before, setDefault(null, "opus")], reset)).toEqual([null]);
  });

  test("an edit that turns no model off breaks nothing", () => {
    expect(broken([setDefault(null, "opus")], turn(null, "opus", true))).toBeNull();
    expect(
      broken([turn(null, "opus", false), setDefault(null, "opus")], turn(null, "opus", false)),
    ).toBeNull();
    expect(
      broken([setDefault(SERVER, "opus")], { type: "reset", runnerId: SERVER }, [website(SERVER)]),
    ).toBeNull();
  });
});
