import "../../test-support/dom-environment";
import { describe, expect, test } from "bun:test";
import { CODEX_RUNTIME_DESCRIPTOR } from "@openducktor/contracts";
import {
  createRuntimeDefinitionsContextValue,
  createRuntimeHookHarness,
} from "../../test-support/runtime-hook-harness";
import {
  createHostRuntimeStatusContextValue,
  createHostRuntimeStatusFixture,
} from "../../test-support/shared-test-fixtures";
import { useRuntimeGoalAvailability } from "./use-runtime-goal-availability";

describe("useRuntimeGoalAvailability", () => {
  // The host reads the version when the runtime is ready, so a starting runtime has none yet.
  test.each([
    ["starting", null, { available: false, versionPending: true }],
    ["ready", null, { available: false, versionPending: false }],
    ["ready", "codex-cli 0.100.0", { available: false, versionPending: false }],
    ["ready", "codex-cli 0.179.0", { available: true, versionPending: false }],
  ] as const)("a %s runtime with version %p", async (state, version, expected) => {
    const harness = createRuntimeHookHarness(() => useRuntimeGoalAvailability("codex"), undefined, {
      runtimeDefinitionsContext: createRuntimeDefinitionsContextValue({
        runtimeDefinitions: [CODEX_RUNTIME_DESCRIPTOR],
      }),
      hostRuntimeStatusContext: createHostRuntimeStatusContextValue({
        statusByKind: { codex: createHostRuntimeStatusFixture({ kind: "codex", state, version }) },
      }),
    });
    await harness.mount();
    expect(harness.getLatest()).toMatchObject(expected);
    await harness.unmount();
  });
});
