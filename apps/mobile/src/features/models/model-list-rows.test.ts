import { describe, expect, test } from "bun:test";
import type { ModelListGroup } from "@openducktor/frontend-core/models/model-list";
import { modelsListItems } from "./model-list-rows";

const claude = (modelId: string, enabled = true) => ({
  key: `claude:${modelId}`,
  model: { runtimeKind: "claude", providerId: "claude", modelId } as const,
  name: modelId,
  aliases: [],
  enabled,
  favorite: false,
  isException: false,
  exceptions: [],
  onlyOn: null,
  isUnlisted: false,
});

const group: ModelListGroup = {
  key: "claude",
  runtimeKind: "claude",
  runtimeLabel: "Claude",
  providerId: "claude",
  providerName: "Claude",
  isLoading: false,
  onlyOn: null,
  rows: [claude("opus"), { ...claude("sonnet", false), name: "haiku" }, claude("haiku")],
};

const runnerName = (runnerId: string) => runnerId;

const options = { groups: [group], openGroups: new Set(["claude"]), uses: [], runnerName };

describe("models list", () => {
  test("puts the models of an open provider under its row, with the defaults that use them", () => {
    const [header, ...models] = modelsListItems([group], {
      ...options,
      uses: [
        { label: "Default model", model: claude("opus").model },
        { label: "Builder", model: claude("opus").model },
      ],
    });

    expect(header).toMatchObject({
      type: "group",
      label: "Claude",
      count: "2 of 3 on",
      enabled: "mixed",
      first: true,
    });
    expect(
      models.map((item) => item.type === "model" && [item.last, item.showId, item.uses]),
    ).toEqual([
      [false, false, "Default model · Builder"],
      [false, true, ""],
      [true, true, ""],
    ]);
  });

  test("a closed provider and a runtime that loads take one row each of the card", () => {
    const loading = { ...group, key: "codex", rows: [], isLoading: true };
    expect(modelsListItems([group, loading], { ...options, openGroups: new Set() })).toMatchObject([
      { type: "group", isOpen: false, first: true, last: false },
      { type: "loading", label: "Claude", first: false, last: true },
    ]);
  });
});
