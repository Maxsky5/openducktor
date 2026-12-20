import { describe, expect, test } from "bun:test";
import { OPENCODE_RUNTIME_DESCRIPTOR } from "@openducktor/contracts";
import type { AgentModelCatalog, AgentModelSelection } from "@openducktor/core";
import type { AgentChatMessage } from "../../types/agent-orchestrator";
import {
  findRunningTurnMessage,
  findRunningTurnModelEntry,
  resolveModelSelectionOptions,
} from "./model-selection-options";

const makeSelectedSessionModel = (): AgentModelSelection => ({
  runtimeKind: "opencode",
  providerId: "anthropic",
  modelId: "claude-sonnet",
  variant: "high",
  profileId: "build-agent",
});

const makeCatalogWithProfile = (): AgentModelCatalog => ({
  runtime: OPENCODE_RUNTIME_DESCRIPTOR,
  models: [
    {
      id: "anthropic/claude-sonnet",
      providerId: "anthropic",
      providerName: "Anthropic",
      modelId: "claude-sonnet",
      modelName: "Claude Sonnet",
      variants: ["default", "high"],
    },
  ],
  defaultModelsByProvider: {},
  profiles: [{ name: "build-agent", mode: "primary", hidden: false, color: "#f59e0b" }],
});

describe("model-selection-options", () => {
  test("keeps a disabled model as session information without offering it to new sessions", () => {
    const catalog = makeCatalogWithProfile();
    const selectionCatalog = {
      ...catalog,
      models: [],
      disabledEntries: catalog.models,
      disabledProfileName: "Team",
    };
    const input = { selectionCatalog, selectedModelSelection: makeSelectedSessionModel() };
    const live = resolveModelSelectionOptions({ ...input, liveSession: true });
    expect(live.selectedModelEntry?.modelName).toBe("Claude Sonnet");
    expect(live.agentProfileOptions[0]).toMatchObject({
      disabled: true,
      description: expect.stringContaining("Team"),
    });
    expect(live.variantOptions).toEqual([]);
    expect(resolveModelSelectionOptions(input).selectedModelEntry).toBeNull();
    expect(findRunningTurnModelEntry(selectionCatalog, [], input.selectedModelSelection)).toBe(
      catalog.models[0]!,
    );
  });
  test("keeps the native effort value and description in the shared picker", () => {
    const catalog = makeCatalogWithProfile();
    const options = resolveModelSelectionOptions({
      selectionCatalog: {
        ...catalog,
        models: catalog.models.map((model) => ({
          ...model,
          variants: ["persistent"],
          variantDescriptions: { persistent: "Work on long tasks." },
        })),
      },
      selectedModelSelection: makeSelectedSessionModel(),
    });
    expect(options.variantOptions).toEqual([
      { value: "persistent", label: "∞ Persistent", description: "Work on long tasks." },
    ]);
  });
  test("keeps current-session options when catalog metadata is unavailable", () => {
    const options = resolveModelSelectionOptions({
      selectionCatalog: {
        ...makeCatalogWithProfile(),
        models: [],
        profiles: [],
      },
      selectedModelSelection: makeSelectedSessionModel(),
    });

    expect(options.agentProfileOptions).toEqual([
      expect.objectContaining({
        value: "build-agent",
        label: "build-agent",
        description: "Current session profile",
      }),
    ]);
    expect(options.variantOptions).toEqual([{ value: "high", label: "high" }]);
  });

  test("does not use native profile colors in picker options", () => {
    const options = resolveModelSelectionOptions({
      selectionCatalog: makeCatalogWithProfile(),
      selectedModelSelection: makeSelectedSessionModel(),
    });
    expect(options.agentProfileOptions).toEqual([{ value: "build-agent", label: "build-agent" }]);
  });

  test.each([["low", "medium", "high", "xhigh"], []].map((variants) => ({ variants })))(
    "keeps accepted effort visible when the catalog omits it: $variants",
    ({ variants }) => {
      const options = resolveModelSelectionOptions({
        liveSession: true,
        selectionCatalog: {
          ...makeCatalogWithProfile(),
          models: [
            {
              id: "anthropic/claude-sonnet",
              providerId: "anthropic",
              providerName: "Anthropic",
              modelId: "claude-sonnet",
              modelName: "Claude Sonnet",
              variants,
              liveSessionUpdates: { profile: false },
            },
          ],
        },
        selectedModelSelection: {
          runtimeKind: "claude",
          providerId: "anthropic",
          modelId: "claude-sonnet",
          variant: "max",
        },
      });

      expect(options.variantOptions[0]).toMatchObject({
        value: "max",
        label: "max",
        disabled: true,
      });
    },
  );

  test("keeps an accepted profile visible when a later catalog lists other profiles", () => {
    const options = resolveModelSelectionOptions({
      liveSession: true,
      selectionCatalog: {
        ...makeCatalogWithProfile(),
        profiles: [{ name: "other", mode: "primary" }],
      },
      selectedModelSelection: makeSelectedSessionModel(),
    });
    expect(options.agentProfileOptions).toContainEqual(
      expect.objectContaining({
        value: "build-agent",
        label: "build-agent",
        disabled: true,
      }),
    );
  });
});

describe("findRunningTurnModelEntry", () => {
  const catalog = makeCatalogWithProfile();
  const userMessage = (id: string, modelId?: string): AgentChatMessage => {
    const meta: Extract<NonNullable<AgentChatMessage["meta"]>, { kind: "user" }> = {
      kind: "user",
      state: "read",
    };
    if (modelId) {
      meta.providerId = "anthropic";
      meta.modelId = modelId;
    }
    return { id, role: "user", content: id, timestamp: "2026-10-09T10:00:00.000Z", meta };
  };

  test("uses the latest user message that reports a model", () => {
    const answer: AgentChatMessage = {
      id: "answer",
      role: "assistant",
      content: "answer",
      timestamp: "2026-10-09T10:00:01.000Z",
    };
    const messages = [
      userMessage("started", "claude-sonnet"),
      answer,
      userMessage("steered without a model"),
    ];

    expect(findRunningTurnMessage(messages)?.id).toBe("started");
    expect(findRunningTurnModelEntry(catalog, messages)?.id).toBe("anthropic/claude-sonnet");
  });

  test("validates steers against the live model after a switch in either direction", () => {
    const audio = {
      ...catalog.models[0]!,
      id: "anthropic/audio",
      modelId: "audio",
      attachmentSupport: { audio: true, image: false, video: false, pdf: false },
    };
    const models = { ...catalog, models: [...catalog.models, audio] };
    const selected = makeSelectedSessionModel();
    const original = [userMessage("started", "claude-sonnet")];
    expect(findRunningTurnModelEntry(models, original, { ...selected, modelId: "audio" })).toBe(
      audio,
    );
    expect(
      findRunningTurnModelEntry(models, [userMessage("started", "audio")], selected)?.modelId,
    ).toBe("claude-sonnet");
    expect(
      findRunningTurnModelEntry(models, original, { ...selected, modelId: "unlisted" }),
    ).toBeNull();
  });

  test("returns null when the model of the running turn is unknown", () => {
    expect(
      findRunningTurnModelEntry(catalog, [userMessage("previous", "claude-sonnet")], null),
    ).toBeNull();
    expect(findRunningTurnMessage([userMessage("no model")])).toBeNull();
    expect(findRunningTurnModelEntry(catalog, [userMessage("no model")])).toBeNull();
    expect(findRunningTurnModelEntry(catalog, [userMessage("other", "claude-opus")])).toBeNull();
    expect(findRunningTurnModelEntry(null, [userMessage("started", "claude-sonnet")])).toBeNull();
  });
});
