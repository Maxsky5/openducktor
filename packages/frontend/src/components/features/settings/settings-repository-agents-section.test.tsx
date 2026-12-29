import { WorkflowTestProvider } from "@/test-utils/workflow-provider";
import { describe, expect, test } from "bun:test";
import { CODEX_RUNTIME_DESCRIPTOR, type SettingsRepoConfig } from "@openducktor/contracts";
import type { AgentModelCatalog } from "@openducktor/core";
import { createElement } from "react";
import { renderToStaticMarkup as renderMarkup } from "react-dom/server";
import { resolveRepoAgentDefaultModelPickerSelection } from "@/components/features/repository/model-defaults/repository-agent-selection";
import { RepositoryAgentsSection } from "./settings-repository-agents-section";
import { createFavoriteStateFixture } from "@openducktor/frontend-core/test-support/favorite-state-fixture";
import { createRepoSettingsConfigFixture } from "@/test-utils/shared-test-fixtures";

const codexCatalog: AgentModelCatalog = {
  runtime: CODEX_RUNTIME_DESCRIPTOR,
  models: [
    {
      id: "codex-model-o3",
      providerId: "openai",
      providerName: "OpenAI",
      modelId: "o3",
      modelName: "o3",
      variants: ["low", "high"],
    },
  ],
  defaultModelsByProvider: { openai: "o3" },
  profiles: [],
};

const repoConfig: SettingsRepoConfig = {
  ...createRepoSettingsConfigFixture("repo", "/repo"),
  agentDefaults: {
    spec: {
      runtimeKind: "codex",
      providerId: "openai",
      modelId: "o3",
      variant: "low",
      profileId: "",
    },
  },
};

const renderSection = (
  selectedRepoConfig: SettingsRepoConfig,
  modelWarnings: string[] = [],
): string =>
  renderToStaticMarkup(
    createElement(RepositoryAgentsSection, {
      runnerId: null,
      selectedRepoConfig,
      availableRuntimeDefinitions: [CODEX_RUNTIME_DESCRIPTOR],
      catalogResources: [
        {
          runtimeKind: "codex",
          runtimeProfileId: "codex",
          catalog: codexCatalog,
          isLoading: false,
          unavailableReason: null,
          isEnabled: true,
          error: null,
          retry: async () => {},
        },
      ],
      favoriteState: createFavoriteStateFixture(),
      loadingState: {
        isLoadingSettings: false,
        isSaving: false,
      },
      runtimeDefinitionsError: null,
      modelWarnings,
      getCatalogForRuntime: () => codexCatalog,
      isCatalogLoadingForRuntime: () => false,
      onUpdateSelectedRepoConfig: () => {},
      onUpdateSelectedRepoAgentDefault: () => {},
      onClearSelectedRepoAgentDefault: () => {},
      onUpdateSelectedRepoDefaultModel: () => {},
      onClearSelectedRepoDefaultModel: () => {},
    }),
  );

describe("RepositoryAgentsSection", () => {
  test("renders the repository Default Model with the saved selection", () => {
    const html = renderSection({
      ...repoConfig,
      defaultModel: {
        runtimeKind: "codex",
        providerId: "openai",
        modelId: "o3",
        variant: "low",
        profileId: "",
      },
    });

    expect(html).toContain("Default model");
    expect(html).toContain("o3");
  });

  test("resolves an exact cross-runtime model pair with compatible defaults", () => {
    expect(
      resolveRepoAgentDefaultModelPickerSelection({
        currentValue: {
          runtimeKind: "opencode",
          providerId: "anthropic",
          modelId: "claude-sonnet",
          variant: "high",
          profileId: "builder",
        },
        currentRuntimeKind: "opencode",
        targetCatalog: codexCatalog,
        value: {
          runtimeKind: "codex",
          providerId: "openai",
          modelId: "o3",
        },
      }),
    ).toEqual({
      runtimeKind: "codex",
      providerId: "openai",
      modelId: "o3",
      variant: "high",
      profileId: "",
    });
  });

  test("renders one unified model picker per card with warnings when runtime profiles are unsupported", () => {
    const html = renderSection(repoConfig, ['Default Model runtime "Codex" is disabled.']);

    expect(html).not.toContain("Not supported by runtime");
    expect(html).toContain("o3");
    expect(html).toContain("low");
    expect(html).toContain("Default Model runtime &quot;Codex&quot; is disabled.");
  });
});

const renderToStaticMarkup = (element: Parameters<typeof renderMarkup>[0]) =>
  renderMarkup(<WorkflowTestProvider>{element}</WorkflowTestProvider>);
