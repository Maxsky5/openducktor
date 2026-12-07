import { CLAUDE_RUNTIME_CAPABILITIES, CODEX_RUNTIME_DESCRIPTOR } from "@openducktor/contracts";
import { describe, expect, test } from "bun:test";

import type { AgentModelCatalog } from "../types/agent-orchestrator";
import { resolveLoadedSessionSelection, resolveSavedSessionModel } from "./saved-session-model";

const catalog: AgentModelCatalog = {
  runtime: {
    kind: "claude",
    label: "Claude",
    description: "Claude model catalog",
    readOnlyRoleBlockedTools: [],
    workflowToolAliasesByCanonical: {},
    capabilities: CLAUDE_RUNTIME_CAPABILITIES,
    capabilityLimits: [],
  },
  models: [
    {
      id: "claude-opus-5-5",
      providerId: "claude",
      providerName: "Claude",
      modelId: "claude-opus-5-5",
      modelName: "Opus 5.5",
      aliases: ["opus"],
      variants: ["low", "max"],
    },
  ],
  defaultModelsByProvider: { claude: "claude-opus-5-5" },
};

describe("resolveLoadedSessionSelection", () => {
  test("repairs a saved alias to the model ID that it points to and keeps its variant", () => {
    const converted = {
      runtimeKind: "claude" as const,
      providerId: "claude",
      modelId: "claude-opus-5-5",
      variant: "max",
    };

    expect(
      resolveLoadedSessionSelection({
        selectionCatalog: catalog,
        selectedSessionModel: { ...converted, modelId: "opus" },
        defaultSelection: null,
        sessionRuntimeKind: "claude",
      }),
    ).toEqual({
      selectedModelSelection: converted,
      repairSelection: converted,
      blockedReason: null,
    });
  });

  const codexCatalog: AgentModelCatalog = {
    runtime: CODEX_RUNTIME_DESCRIPTOR,
    models: [
      {
        id: "openai/gpt-5",
        providerId: "openai",
        providerName: "OpenAI",
        modelId: "gpt-5",
        modelName: "GPT-5",
        variants: ["low", "high"],
      },
      {
        id: "openai/gpt-5-mini",
        providerId: "openai",
        providerName: "OpenAI",
        modelId: "gpt-5-mini",
        modelName: "GPT-5 Mini",
        variants: ["low", "high"],
      },
    ],
    defaultModelsByProvider: { openai: "gpt-5" },
  };

  test("rejects a cross-profile workspace default and preserves runtimeProfileId on catalog fallback", () => {
    expect(
      resolveLoadedSessionSelection({
        selectionCatalog: codexCatalog,
        selectedSessionModel: {
          runtimeKind: "codex",
          runtimeProfileId: "codex-work",
          providerId: "openai",
          modelId: "retired-model",
          variant: "high",
        },
        defaultSelection: {
          runtimeKind: "codex",
          runtimeProfileId: "codex-personal",
          providerId: "openai",
          modelId: "gpt-5-mini",
          variant: "high",
        },
        sessionRuntimeKind: "codex",
      }),
    ).toEqual({
      selectedModelSelection: {
        runtimeKind: "codex",
        runtimeProfileId: "codex-work",
        providerId: "openai",
        modelId: "gpt-5",
        variant: "low",
      },
      repairSelection: {
        runtimeKind: "codex",
        runtimeProfileId: "codex-work",
        providerId: "openai",
        modelId: "gpt-5",
        variant: "low",
      },
      blockedReason: null,
    });
  });

  test("uses a same-profile workspace default during named-profile session repair", () => {
    expect(
      resolveSavedSessionModel({
        runtimeKind: "codex",
        runtimeProfileId: "codex-work",
        savedSelection: {
          runtimeKind: "codex",
          runtimeProfileId: "codex-work",
          providerId: "openai",
          modelId: "retired-model",
        },
        defaultSelection: {
          runtimeKind: "codex",
          runtimeProfileId: "codex-work",
          providerId: "openai",
          modelId: "gpt-5-mini",
          variant: "high",
        },
        catalog: codexCatalog,
      }),
    ).toEqual({
      kind: "repair",
      selection: {
        runtimeKind: "codex",
        runtimeProfileId: "codex-work",
        providerId: "openai",
        modelId: "gpt-5-mini",
        variant: "high",
      },
    });
  });

  test("does not overwrite a default-profile session with a named-profile default", () => {
    expect(
      resolveSavedSessionModel({
        runtimeKind: "codex",
        savedSelection: {
          runtimeKind: "codex",
          providerId: "openai",
          modelId: "retired-model",
        },
        defaultSelection: {
          runtimeKind: "codex",
          runtimeProfileId: "codex-work",
          providerId: "openai",
          modelId: "gpt-5-mini",
          variant: "high",
        },
        catalog: codexCatalog,
      }),
    ).toEqual({
      kind: "repair",
      selection: {
        runtimeKind: "codex",
        providerId: "openai",
        modelId: "gpt-5",
        variant: "low",
      },
    });
  });

  test("attaches an explicit sessionRuntimeProfileId when repairing a saved model that omitted it", () => {
    expect(
      resolveLoadedSessionSelection({
        selectionCatalog: codexCatalog,
        selectedSessionModel: {
          runtimeKind: "codex",
          providerId: "openai",
          modelId: "gpt-5-mini",
          variant: "high",
        },
        defaultSelection: null,
        sessionRuntimeKind: "codex",
        sessionRuntimeProfileId: "codex-work",
      }),
    ).toEqual({
      selectedModelSelection: {
        runtimeKind: "codex",
        runtimeProfileId: "codex-work",
        providerId: "openai",
        modelId: "gpt-5-mini",
        variant: "high",
      },
      repairSelection: {
        runtimeKind: "codex",
        runtimeProfileId: "codex-work",
        providerId: "openai",
        modelId: "gpt-5-mini",
        variant: "high",
      },
      blockedReason: null,
    });
  });
});
