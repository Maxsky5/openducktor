import { describe, expect, test } from "bun:test";
import { OPENCODE_RUNTIME_DESCRIPTOR } from "@openducktor/contracts";
import { type AgentModelCatalog, coerceVisibleSelectionToCatalog } from "@openducktor/core";
import {
  resolveChatComposerModelSelections,
  resolveChatComposerSelectedRuntimeKind,
} from "./model-selection-preferences";

const CATALOG: AgentModelCatalog = {
  runtime: OPENCODE_RUNTIME_DESCRIPTOR,
  models: [
    {
      id: "openai/gpt-5",
      providerId: "openai",
      providerName: "OpenAI",
      modelId: "gpt-5",
      modelName: "GPT-5",
      variants: ["default", "high"],
      contextWindow: 200_000,
      outputLimit: 8_192,
    },
    {
      id: "anthropic/claude-sonnet",
      providerId: "anthropic",
      providerName: "Anthropic",
      modelId: "claude-sonnet",
      modelName: "Claude Sonnet",
      variants: [],
      contextWindow: 100_000,
    },
  ],
  defaultModelsByProvider: {
    openai: "gpt-5",
  },
  profiles: [
    {
      name: "spec-agent",
      mode: "primary",
      hidden: false,
      color: "#f59e0b",
    },
    {
      name: "hidden-subagent",
      mode: "subagent",
      hidden: true,
    },
  ],
};

describe("model-selection-preferences", () => {
  test("resolves chat composer runtime kind from selected session, draft, caller default, then runtime default", () => {
    const defaultSelection = {
      runtimeKind: "opencode" as const,
      providerId: "anthropic",
      modelId: "claude-sonnet",
    };

    expect(
      resolveChatComposerSelectedRuntimeKind({
        selectedSessionModel: {
          runtimeKind: "codex",
          providerId: "openai",
          modelId: "gpt-5",
        },
        draftSelection: {
          runtimeKind: "opencode",
          providerId: "openai",
          modelId: "gpt-5",
        },
        defaultSelection,
        runtimeDefinitions: [OPENCODE_RUNTIME_DESCRIPTOR],
      }),
    ).toBe("codex");

    expect(
      resolveChatComposerSelectedRuntimeKind({
        selectedSessionModel: null,
        draftSelection: null,
        defaultSelection,
        runtimeDefinitions: [OPENCODE_RUNTIME_DESCRIPTOR],
      }),
    ).toBe("opencode");

    expect(
      resolveChatComposerSelectedRuntimeKind({
        selectedSessionModel: null,
        draftSelection: null,
        defaultSelection: null,
        runtimeDefinitions: [OPENCODE_RUNTIME_DESCRIPTOR],
      }),
    ).toBeNull();
  });

  test("ignores unavailable new-session runtimes", () => {
    expect(
      resolveChatComposerSelectedRuntimeKind({
        selectedSessionModel: null,
        draftSelection: {
          runtimeKind: "codex",
          providerId: "openai",
          modelId: "gpt-5",
        },
        defaultSelection: {
          runtimeKind: "opencode",
          providerId: "openai",
          modelId: "gpt-5",
        },
        runtimeDefinitions: [OPENCODE_RUNTIME_DESCRIPTOR],
      }),
    ).toBe("opencode");

    expect(
      resolveChatComposerSelectedRuntimeKind({
        selectedSessionModel: null,
        draftSelection: null,
        defaultSelection: {
          runtimeKind: "codex",
          providerId: "openai",
          modelId: "gpt-5",
        },
        runtimeDefinitions: [OPENCODE_RUNTIME_DESCRIPTOR],
      }),
    ).toBeNull();

    expect(
      resolveChatComposerSelectedRuntimeKind({
        selectedSessionModel: null,
        draftSelection: {
          runtimeKind: "codex",
          providerId: "openai",
          modelId: "gpt-5",
        },
        defaultSelection: null,
        runtimeDefinitions: [OPENCODE_RUNTIME_DESCRIPTOR],
      }),
    ).toBeNull();
  });

  test("removes a missing variant and a hidden profile from a selection", () => {
    expect(
      coerceVisibleSelectionToCatalog(CATALOG, {
        runtimeKind: "opencode",
        providerId: "openai",
        modelId: "gpt-5",
        variant: "missing-variant",
        profileId: "hidden-subagent",
      }),
    ).toEqual({
      runtimeKind: "opencode",
      providerId: "openai",
      modelId: "gpt-5",
      variant: "default",
    });
  });

  test("uses the catalog default for a new session without a draft or a default", () => {
    expect(
      resolveChatComposerModelSelections({
        source: { kind: "new_session", composerCatalog: CATALOG, draftSelection: null },
        defaultSelection: null,
      }).selectionForNewSession,
    ).toEqual({
      runtimeKind: "opencode",
      providerId: "openai",
      modelId: "gpt-5",
      variant: "default",
      profileId: "spec-agent",
    });
  });

  test("keeps accepted session settings when the current catalog no longer lists them", () => {
    const defaultSelection = {
      runtimeKind: "opencode" as const,
      providerId: "anthropic",
      modelId: "claude-sonnet",
    };
    const unknownSessionModel = {
      runtimeKind: "opencode" as const,
      providerId: "missing",
      modelId: "missing-model",
    };

    expect(
      resolveChatComposerModelSelections({
        source: {
          kind: "session",
          modelCatalog: CATALOG,
          selectedSessionModel: unknownSessionModel,
        },
        defaultSelection,
      }),
    ).toMatchObject({
      selectionCatalog: CATALOG,
      selectedModelSelection: unknownSessionModel,
      selectionForNewSession: unknownSessionModel,
    });
  });

  test("does not invent a loaded-session model when the persisted session has none", () => {
    const defaultSelection = {
      runtimeKind: "opencode" as const,
      providerId: "anthropic",
      modelId: "claude-sonnet",
    };

    expect(
      resolveChatComposerModelSelections({
        source: {
          kind: "session",
          modelCatalog: CATALOG,
          selectedSessionModel: null,
        },
        defaultSelection,
      }),
    ).toEqual({
      selectionCatalog: CATALOG,
      selectedModelSelection: null,
      selectionForNewSession: {
        runtimeKind: "opencode",
        providerId: "openai",
        modelId: "gpt-5",
        variant: "default",
        profileId: "spec-agent",
      },
    });
  });

  test("uses the loaded-session model as the next new-session seed", () => {
    const selectedSessionModel = {
      runtimeKind: "opencode" as const,
      providerId: "anthropic",
      modelId: "claude-sonnet",
    };
    const defaultSelection = {
      runtimeKind: "opencode" as const,
      providerId: "openai",
      modelId: "gpt-5",
      variant: "high",
    };

    expect(
      resolveChatComposerModelSelections({
        source: {
          kind: "session",
          modelCatalog: CATALOG,
          selectedSessionModel,
        },
        defaultSelection,
      }).selectionForNewSession,
    ).toEqual(selectedSessionModel);
  });

  test("resolves chat composer selections for a new session from draft, defaults, then catalog", () => {
    const defaultSelection = {
      runtimeKind: "opencode" as const,
      providerId: "anthropic",
      modelId: "claude-sonnet",
    };

    expect(
      resolveChatComposerModelSelections({
        source: {
          kind: "new_session",
          composerCatalog: CATALOG,
          draftSelection: null,
        },
        defaultSelection,
      }),
    ).toEqual({
      selectionCatalog: CATALOG,
      selectedModelSelection: defaultSelection,
      selectionForNewSession: defaultSelection,
    });

    expect(
      resolveChatComposerModelSelections({
        source: {
          kind: "new_session",
          composerCatalog: null,
          draftSelection: null,
        },
        defaultSelection,
      }),
    ).toEqual({
      selectionCatalog: null,
      selectedModelSelection: defaultSelection,
      selectionForNewSession: defaultSelection,
    });
  });

  test("keeps no selection when the initial default is unavailable", () => {
    expect(
      resolveChatComposerModelSelections({
        source: { kind: "new_session", composerCatalog: CATALOG, draftSelection: null },
        defaultSelection: { runtimeKind: "codex", providerId: "missing", modelId: "missing" },
      }).selectionForNewSession,
    ).toBeNull();
  });

  test("keeps explicit unavailable choices for direct-start validation", () => {
    const selection = {
      runtimeKind: "opencode" as const,
      providerId: "openai",
      modelId: "deleted",
      variant: "deleted",
      profileId: "deleted",
    };
    expect(
      resolveChatComposerModelSelections({
        source: { kind: "new_session", composerCatalog: CATALOG, draftSelection: selection },
        defaultSelection: null,
      }).selectionForNewSession,
    ).toEqual(selection);
  });

  test("preserves an unvalidated new-session draft until its catalog loads", () => {
    const draftSelection = {
      runtimeKind: "opencode" as const,
      providerId: "missing",
      modelId: "missing",
      variant: "stale",
      profileId: "stale-profile",
    };

    expect(
      resolveChatComposerModelSelections({
        source: {
          kind: "new_session",
          composerCatalog: null,
          draftSelection,
        },
        defaultSelection: null,
      }).selectionForNewSession,
    ).toEqual(draftSelection);
  });
});
