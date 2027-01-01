import { describe, expect, test } from "bun:test";
import type { UsageSource } from "@openducktor/contracts";
import { testRunnersList } from "@openducktor/frontend-core/test-support/runner-fixture";
import { resolveUsageSelection, type UsageChoice, usageReadInputOf } from "./use-usage-selection";

const [runner] = testRunnersList().runners;
const registered = ["a", "b"].map((runnerId) => ({ ...runner!, runnerId }));
const source = (id: string, runtimeKind: UsageSource["runtimeKind"]): UsageSource => ({
  id,
  runtimeKind,
  runtimeProfileNames: [id],
});
const offer = {
  registered,
  runtimes: ["claude", "codex"] as const,
  sources: [source("a:claude", "claude"), source("a:work", "claude"), source("b:codex", "codex")],
};
const choice = (change: Partial<UsageChoice>): UsageChoice => ({
  range: { kind: "last_7_days" },
  runtime: null,
  sourceId: null,
  runnerId: null,
  ...change,
});
const inputOf = (change: Partial<UsageChoice>, current = offer) => {
  const { range: _range, ...input } = usageReadInputOf(
    resolveUsageSelection(choice(change), current),
  );
  return input;
};

describe("resolveUsageSelection", () => {
  test("limits the menus to the selected runner", () => {
    const selection = resolveUsageSelection(choice({ runnerId: "b" }), offer);
    expect(selection.offeredRuntimes).toEqual(["codex"]);
    expect(selection.offeredSources?.map((row) => row.id)).toEqual(["b:codex"]);
  });

  test("keeps the runner and drops a runtime or a source that it does not have", () => {
    expect(inputOf({ runnerId: "a", runtime: "claude", sourceId: "a:work" })).toEqual({
      runtime: "claude",
      usageSourceId: "a:work",
      targetRunnerId: "a",
    });
    expect(inputOf({ runnerId: "b", runtime: "claude" })).toEqual({
      runtime: null,
      targetRunnerId: "b",
    });
    expect(inputOf({ runnerId: "b", runtime: "claude", sourceId: "a:work" })).toEqual({
      runtime: null,
      targetRunnerId: "b",
    });
  });

  test("keeps the runtime and drops its source when the menus stop listing sources", () => {
    const login = { runtime: "claude", sourceId: "a:work" } as const;
    expect(inputOf({ ...login, runnerId: "a" }).usageSourceId).toBe("a:work");
    // The page would show the usage of one login as the total of all runners.
    expect(inputOf({ ...login, runnerId: null })).toEqual({ runtime: "claude" });
  });

  test("drops a source that left the inventory, and a runner that is no longer registered", () => {
    const fewer = { ...offer, sources: [offer.sources[0]!] };
    expect(inputOf({ runtime: "claude", sourceId: "a:work" }, fewer)).toEqual({ runtime: null });
    expect(inputOf({ runnerId: "gone", runtime: "codex" })).toEqual({ runtime: "codex" });
  });
});
