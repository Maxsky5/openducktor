import "@openducktor/frontend-core/test-support/dom-environment";
import { catalogModel } from "@openducktor/frontend-core/test-support/shared-test-fixtures";
import { describe, expect, test } from "bun:test";
import { CODEX_RUNTIME_DESCRIPTOR, OPENCODE_RUNTIME_DESCRIPTOR } from "@openducktor/contracts";
import type { ModelPickerRuntime } from "@openducktor/frontend-core/sessions/model-selection/model-picker-model";
import { createHookHarness } from "@openducktor/frontend-core/test-support/react-hook-harness";
import { useModelPicker } from "./use-model-picker";

type Input = Parameters<typeof useModelPicker>[0];

const inputs = (): Input => ({
  visible: true,
  selection: { runtimeKind: "opencode", providerId: "openai", modelId: "model" },
  favorites: [],
  runtimes: [
    {
      descriptor: OPENCODE_RUNTIME_DESCRIPTOR,
      isEnabledForFavorites: true,
      resource: {
        status: "ready",
        catalog: {
          models: [catalogModel("openai", "OpenAI", "model", "Ready model")],
          defaultModelsByProvider: {},
        },
      },
    },
    {
      descriptor: CODEX_RUNTIME_DESCRIPTOR,
      isEnabledForFavorites: true,
      resource: { status: "loading", catalog: null, retry: async () => {} },
    },
  ],
});

const pending = (runtime: ModelPickerRuntime): ModelPickerRuntime => ({
  ...runtime,
  resource: { status: "loading", catalog: null, retry: async () => {} },
});

describe("useModelPicker", () => {
  test("does not read model entries before opening and keeps the list through close", async () => {
    const input = inputs();
    input.visible = false;
    const resource = input.runtimes[0]?.resource;
    if (resource?.status !== "ready") throw new Error("The fixture needs a ready catalog.");
    const models = resource.catalog.models;
    let reads = 0;
    Object.defineProperty(resource.catalog, "models", {
      get: () => {
        reads++;
        return models;
      },
    });
    const harness = createHookHarness(useModelPicker, input);
    try {
      await harness.mount();
      expect(reads).toBe(0);
      await harness.update({ ...input, visible: true });
      const rows = harness.getLatest().rows;
      expect(rows.some((row) => row.type === "model")).toBe(true);
      expect(reads).toBeGreaterThan(0);
      await harness.update(input);
      expect(harness.getLatest().rows).toEqual(rows);
    } finally {
      await harness.unmount();
    }
  });

  test("shows a ready model without waiting for another runtime", async () => {
    const harness = createHookHarness(useModelPicker, inputs());
    try {
      await harness.mount();
      expect(
        harness
          .getLatest()
          .rows.some((row) => row.type === "model" && row.item.model.modelName === "Ready model"),
      ).toBe(true);
      expect(
        harness.getLatest().shownRuntimes.some((runtime) => runtime.resource.status === "loading"),
      ).toBe(false);
    } finally {
      await harness.unmount();
    }
  });

  test("keeps search and tab choices when catalogs change, then resets them on reopening", async () => {
    const ready = inputs();
    const cold: Input = { ...ready, runtimes: ready.runtimes.map(pending) };
    const harness = createHookHarness(useModelPicker, cold);
    try {
      await harness.mount();
      await harness.update(ready);
      await harness.run((picker) => {
        picker.setQuery("model");
        picker.setView("codex");
      });
      await harness.update(cold);
      expect(harness.getLatest().query).toBe("model");
      expect(harness.getLatest().view).toBe("codex");
      await harness.update({ ...cold, visible: false });
      expect(harness.getLatest().query).toBe("model");
      await harness.update(ready);
      expect(harness.getLatest().query).toBe("");
      expect(harness.getLatest().view).toBe("opencode");
    } finally {
      await harness.unmount();
    }
  });
});
