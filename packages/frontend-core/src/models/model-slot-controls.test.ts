import { catalogModel } from "../test-support/shared-test-fixtures";
import { describe, expect, test } from "bun:test";
import {
  CLAUDE_RUNTIME_DESCRIPTOR,
  CODEX_RUNTIME_DESCRIPTOR,
  OPENCODE_RUNTIME_DESCRIPTOR,
  type RuntimeDescriptor,
} from "@openducktor/contracts";
import type { AgentModelCatalog } from "@openducktor/core";
import { buildModelSlotControls } from "./model-slot-controls";
import {
  applyRepoAgentDefaultField,
  didResetDefaultSpeed,
  selectPickedModel,
} from "./model-default-draft";

const savedDefault = {
  runtimeKind: "opencode",
  providerId: "anthropic",
  modelId: "claude-sonnet",
  variant: "high",
  profileId: "build",
} as const;

const opencodeCatalog: AgentModelCatalog = {
  runtime: OPENCODE_RUNTIME_DESCRIPTOR,
  models: [
    catalogModel("anthropic", "Anthropic", "claude-sonnet", "Claude Sonnet", {
      variants: ["low", "high"],
    }),
    catalogModel("anthropic", "Anthropic", "claude-haiku", "Claude Haiku"),
  ],
  defaultModelsByProvider: { anthropic: "claude-sonnet" },
  profiles: [{ id: "build", label: "build", mode: "primary" }],
};

const descriptorWithoutVariants: RuntimeDescriptor = {
  ...OPENCODE_RUNTIME_DESCRIPTOR,
  capabilities: {
    ...OPENCODE_RUNTIME_DESCRIPTOR.capabilities,
    optionalSurfaces: {
      ...OPENCODE_RUNTIME_DESCRIPTOR.capabilities.optionalSurfaces,
      supportsVariants: false,
    },
  },
};

describe("buildModelSlotControls", () => {
  test("shows the model and effort options that a saved alias points to", () => {
    const controls = buildModelSlotControls({
      onSelectSpeed: () => {},
      value: { ...savedDefault, modelId: "sonnet" },
      runtimeKind: "opencode",
      runtimeDescriptor: OPENCODE_RUNTIME_DESCRIPTOR,
      catalog: {
        ...opencodeCatalog,
        models: opencodeCatalog.models.map((model) =>
          model.modelId === "claude-sonnet" ? { ...model, aliases: ["sonnet"] } : model,
        ),
      },
      isCatalogLoading: false,
      isSaving: false,
    });

    expect(controls.selectedPickerValue?.modelId).toBe("claude-sonnet");
    expect(controls.variantOptions.map((option) => option.value)).toEqual(["low", "high"]);
  });

  test("offers the primary agents of the catalog as profiles", () => {
    const controls = buildModelSlotControls({
      onSelectSpeed: () => {},
      value: savedDefault,
      runtimeKind: "opencode",
      runtimeDescriptor: OPENCODE_RUNTIME_DESCRIPTOR,
      catalog: opencodeCatalog,
      isCatalogLoading: false,
      isSaving: false,
    });

    expect(controls.selectedPickerValue).toEqual({
      runtimeKind: "opencode",
      providerId: "anthropic",
      modelId: "claude-sonnet",
    });
    expect(controls.profileOptions.map((option) => option.value)).toEqual(["build"]);
  });

  test("offers no effort when the model has no variants", () => {
    const controls = buildModelSlotControls({
      onSelectSpeed: () => {},
      value: { ...savedDefault, modelId: "claude-haiku" },
      runtimeKind: "opencode",
      runtimeDescriptor: OPENCODE_RUNTIME_DESCRIPTOR,
      catalog: opencodeCatalog,
      isCatalogLoading: false,
      isSaving: false,
    });

    expect(controls.variantOptions).toEqual([]);
  });

  test("offers no effort when the runtime handles it", () => {
    const controls = buildModelSlotControls({
      onSelectSpeed: () => {},
      value: savedDefault,
      runtimeKind: "opencode",
      runtimeDescriptor: descriptorWithoutVariants,
      catalog: opencodeCatalog,
      isCatalogLoading: false,
      isSaving: false,
    });

    expect(controls.variantOptions).toEqual([]);
  });

  test("selects no model until the saved default has one and still offers the profiles", () => {
    const controls = buildModelSlotControls({
      onSelectSpeed: () => {},
      value: { ...savedDefault, providerId: "", modelId: "" },
      runtimeKind: "opencode",
      runtimeDescriptor: OPENCODE_RUNTIME_DESCRIPTOR,
      catalog: opencodeCatalog,
      isCatalogLoading: false,
      isSaving: false,
    });

    expect(controls.selectedPickerValue).toBeNull();
    expect(controls.profileOptions.map((option) => option.value)).toEqual(["build"]);
  });

  test("builds speed controls only for speed-capable runtimes", () => {
    const codexCatalog: AgentModelCatalog = {
      runtime: CODEX_RUNTIME_DESCRIPTOR,
      models: [
        catalogModel("openai", "OpenAI", "gpt-5", "GPT-5", {
          variants: ["high"],
          speedLevels: [{ id: "priority", label: "Fast" }],
        }),
      ],
      defaultModelsByProvider: { openai: "gpt-5" },
      speedAvailability: {
        status: "blocked",
        reason: { code: "plan_required", message: "Fast mode requires an active plan." },
      },
    };

    const controls = buildModelSlotControls({
      onSelectSpeed: () => {},
      value: {
        runtimeKind: "codex",
        providerId: "openai",
        modelId: "gpt-5",
        variant: "high",
        profileId: "",
        speed: "priority",
      },
      runtimeKind: "codex",
      runtimeDescriptor: CODEX_RUNTIME_DESCRIPTOR,
      catalog: codexCatalog,
      isCatalogLoading: false,
      isSaving: false,
    });
    expect(controls.speed?.choice).toBe("priority");
    expect(controls.speed?.levels).toEqual([{ id: "priority", label: "Fast" }]);
    expect(controls.speed?.blockedReason).toBe("Fast mode requires an active plan.");
  });

  test("maps speed across runtimes, clears unsupported speed, and omits standard", () => {
    const claudeCatalog: AgentModelCatalog = {
      runtime: CLAUDE_RUNTIME_DESCRIPTOR,
      models: [
        catalogModel("claude", "Claude", "claude-opus-4-6", "Claude Opus 4.6", {
          variants: ["high"],
          speedLevels: [{ id: "fast", label: "Fast" }],
        }),
      ],
      defaultModelsByProvider: {},
    };
    const codexCatalog: AgentModelCatalog = {
      runtime: CODEX_RUNTIME_DESCRIPTOR,
      models: [
        catalogModel("openai", "OpenAI", "gpt-5", "GPT-5", {
          variants: ["high"],
          speedLevels: [{ id: "priority", label: "Fast" }],
        }),
      ],
      defaultModelsByProvider: {},
    };

    const current = {
      runtimeKind: "claude" as const,
      providerId: "claude",
      modelId: "claude-opus-4-6",
      variant: "high",
      profileId: "",
      speed: "fast",
    };

    const mapped = selectPickedModel(
      current,
      { runtimeKind: "codex", providerId: "openai", modelId: "gpt-5" },
      codexCatalog,
      { currentCatalog: claudeCatalog, includeSpeed: true },
    );
    expect(mapped?.speed).toBe("priority");
    expect(didResetDefaultSpeed(current, mapped)).toBe(false);

    const dropped = selectPickedModel(
      current,
      { runtimeKind: "opencode", providerId: "anthropic", modelId: "claude-sonnet" },
      opencodeCatalog,
      { currentCatalog: claudeCatalog, includeSpeed: true },
    );
    expect(dropped?.speed).toBeUndefined();
    expect(didResetDefaultSpeed(current, dropped)).toBe(true);

    const resetToStandard = applyRepoAgentDefaultField(current, "speed", "standard");
    expect(resetToStandard.speed).toBeUndefined();
    expect("speed" in resetToStandard).toBe(false);
  });
});
