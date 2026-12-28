import { renderWithWorkflow as render } from "@/test-utils/render-with-workflow";
import { QueryProvider } from "@/test-utils/query-provider";
import { createTestClientConnection } from "@openducktor/frontend-core/test-support/test-client-connection";
import { expect, spyOn, test } from "bun:test";
import { once } from "node:events";
import {
  CODEX_RUNTIME_DESCRIPTOR,
  OPENCODE_RUNTIME_DESCRIPTOR,
  type RuntimeDescriptor,
} from "@openducktor/contracts";
import type { AgentModelCatalog } from "@openducktor/core";
import { fireEvent, screen, within } from "@testing-library/react";
import { act, useReducer } from "react";
import { toast } from "sonner";
import type { WorkspaceModelDefaultsDraft } from "@/types/state-slices";
import {
  REPOSITORY_SPEED_RESET_DESCRIPTION,
  REPOSITORY_SPEED_RESET_NOTICE,
} from "./repository-agent-selection";
import { RepositoryModelDefaultsFields } from "./repository-model-defaults-fields";

const codexCatalog: AgentModelCatalog = {
  runtime: CODEX_RUNTIME_DESCRIPTOR,
  models: [
    {
      id: "codex-model",
      providerId: "openai",
      providerName: "OpenAI",
      modelId: "codex-model",
      modelName: "Codex model",
      variants: ["low", "high"],
    },
  ],
  defaultModelsByProvider: {},
};

const fieldsElement = ({
  presentation,
  selectedRepoConfig = { agentDefaults: {} },
  onUpdateSelectedRepoConfig = () => {},
  onClearSelectedRepoAgentDefault = () => {},
  modelWarnings = [],
  showNamingModel = presentation === "settings",
  runtimeDefinitions = [CODEX_RUNTIME_DESCRIPTOR],
  catalogs = [codexCatalog],
}: {
  presentation: "settings" | "creation";
  selectedRepoConfig?: WorkspaceModelDefaultsDraft;
  onUpdateSelectedRepoConfig?: (
    updater: (current: WorkspaceModelDefaultsDraft) => WorkspaceModelDefaultsDraft,
  ) => void;
  onClearSelectedRepoAgentDefault?: (role: string) => void;
  modelWarnings?: string[];
  showNamingModel?: boolean;
  runtimeDefinitions?: RuntimeDescriptor[];
  catalogs?: AgentModelCatalog[];
}) => (
  <RepositoryModelDefaultsFields
    runnerId={null}
    presentation={presentation}
    selectedRepoConfig={selectedRepoConfig}
    availableRuntimeDefinitions={runtimeDefinitions}
    catalogResources={catalogs.map((catalog) => ({
      runtimeKind: catalog.runtime!.kind,
      runtimeProfileId: catalog.runtime!.kind,
      catalog,
      isLoading: false,
      unavailableReason: null,
      isEnabled: true,
      error: null,
      retry: async () => {},
    }))}
    favoriteState={{
      favorites: [],
      isLoading: false,
      readError: null,
      isMutationPending: false,
      mutationError: null,
      canMutate: true,
      toggleFavorite: () => {},
      retryRead: () => {},
      retryMutation: () => {},
    }}
    loadingState={{
      isLoadingSettings: false,
      isSaving: false,
    }}
    runtimeDefinitionsError={null}
    modelWarnings={modelWarnings}
    getCatalogForRuntime={(kind) =>
      catalogs.find((catalog) => catalog.runtime?.kind === kind) ?? null
    }
    isCatalogLoadingForRuntime={() => false}
    onUpdateSelectedRepoConfig={onUpdateSelectedRepoConfig}
    onUpdateSelectedRepoAgentDefault={() => {}}
    onClearSelectedRepoAgentDefault={onClearSelectedRepoAgentDefault}
    onUpdateSelectedRepoDefaultModel={() => {}}
    onClearSelectedRepoDefaultModel={() => {}}
    showNamingModel={showNamingModel}
  />
);

const renderNamingFields = (options: Parameters<typeof fieldsElement>[0]) =>
  render(fieldsElement(options));

const namingCard = (): HTMLElement => screen.getByRole("region", { name: "Naming model" });

test("the naming model shows only on request, with no agent profile or speed", async () => {
  const creation = renderNamingFields({ presentation: "creation" });
  expect(screen.queryByRole("heading", { name: "Naming model" })).toBeNull();
  creation.unmount();

  renderNamingFields({
    presentation: "settings",
    selectedRepoConfig: {
      agentDefaults: {},
      namingModel: {
        runtimeKind: "codex",
        providerId: "openai",
        modelId: "codex-model",
        variant: "low",
      },
    },
  });
  const card = namingCard();
  expect(within(card).getByRole("button", { name: "Clear" }).hasAttribute("disabled")).toBe(false);
  await act(async () => {
    fireEvent.click(within(card).getByRole("button", { name: /Select model, Codex, Codex model/ }));
  });
  expect(screen.getByRole("slider", { name: "Effort" })).toBeTruthy();
  expect(screen.queryByRole("region", { name: "Agent" })).toBeNull();
  expect(screen.queryByRole("region", { name: "Speed" })).toBeNull();
});

test("the naming model picker saves a runtime and model without a profile", async () => {
  let draft: WorkspaceModelDefaultsDraft = { agentDefaults: {} };
  renderNamingFields({
    presentation: "settings",
    onUpdateSelectedRepoConfig: (updater) => {
      draft = updater(draft);
    },
  });
  const trigger = within(namingCard()).getByRole("button", {
    name: "Select model, Select a model",
  });
  await act(async () => fireEvent.click(trigger));
  const focusReturned = once(trigger, "focus", { signal: AbortSignal.timeout(800) });
  await act(async () => {
    fireEvent.doubleClick(screen.getByRole("button", { name: "Select Codex model model" }));
  });
  await act(async () => {
    await focusReturned;
  });

  expect(document.activeElement).toBe(trigger);
  expect(draft.namingModel).toEqual({
    runtimeKind: "codex",
    providerId: "openai",
    modelId: "codex-model",
    variant: "low",
  });
  expect(draft.namingModel).not.toHaveProperty("profileId");
});

test("clearing the naming model removes it from the draft", async () => {
  let draft: WorkspaceModelDefaultsDraft = {
    agentDefaults: {},
    namingModel: { runtimeKind: "codex", providerId: "openai", modelId: "codex-model" },
  };
  renderNamingFields({
    presentation: "settings",
    selectedRepoConfig: draft,
    onUpdateSelectedRepoConfig: (updater) => {
      draft = updater(draft);
    },
  });
  await act(async () => {
    fireEvent.click(within(namingCard()).getByRole("button", { name: "Clear" }));
  });

  expect(draft.namingModel).toBeUndefined();
});

test("role model pickers show only runtimes that support that role", async () => {
  const workspaceOnlyOpenCode: RuntimeDescriptor = {
    ...OPENCODE_RUNTIME_DESCRIPTOR,
    capabilities: {
      ...OPENCODE_RUNTIME_DESCRIPTOR.capabilities,
      workflow: {
        ...OPENCODE_RUNTIME_DESCRIPTOR.capabilities.workflow,
        supportedScopes: ["workspace"],
      },
    },
  };
  const openCodeCatalog: AgentModelCatalog = {
    runtime: workspaceOnlyOpenCode,
    models: [
      {
        id: "openai/gpt-5",
        providerId: "openai",
        providerName: "OpenAI",
        modelId: "gpt-5",
        modelName: "OpenCode model",
        variants: [],
      },
    ],
    defaultModelsByProvider: {},
  };
  render(
    fieldsElement({
      presentation: "settings",
      runtimeDefinitions: [workspaceOnlyOpenCode, CODEX_RUNTIME_DESCRIPTOR],
      catalogs: [openCodeCatalog, codexCatalog],
    }),
  );

  const qaCard = screen.getByLabelText("QA");
  await act(async () => {
    fireEvent.click(within(qaCard).getByRole("button", { name: "Select model, Select a model" }));
  });

  expect(screen.getByRole("button", { name: "Select Codex model model" })).toBeTruthy();
  expect(screen.queryByRole("button", { name: "Select OpenCode model model" })).toBeNull();
});

test("emits the speed reset notice when switching a role default through a reducer-backed updater", async () => {
  const infoSpy = spyOn(toast, "info").mockImplementation(() => "");
  const speedCodexCatalog: AgentModelCatalog = {
    runtime: CODEX_RUNTIME_DESCRIPTOR,
    models: [
      {
        id: "openai/gpt-5-fast",
        providerId: "openai",
        providerName: "OpenAI",
        modelId: "gpt-5-fast",
        modelName: "GPT-5 Fast",
        variants: ["high"],
        speedLevels: [{ id: "priority", label: "Fast" }],
      },
      {
        id: "openai/gpt-5-plain",
        providerId: "openai",
        providerName: "OpenAI",
        modelId: "gpt-5-plain",
        modelName: "GPT-5 Plain",
        variants: ["high"],
        speedLevels: [],
      },
    ],
    defaultModelsByProvider: {},
  };

  function ReducerBackedRoleDefaults() {
    const [draft, dispatch] = useReducer(
      (
        state: WorkspaceModelDefaultsDraft,
        updater: (current: WorkspaceModelDefaultsDraft) => WorkspaceModelDefaultsDraft,
      ) => updater(state),
      {
        agentDefaults: {
          spec: {
            runtimeKind: "codex",
            providerId: "openai",
            modelId: "gpt-5-fast",
            variant: "high",
            profileId: "",
            speed: "priority",
          },
        },
      },
    );
    return fieldsElement({
      presentation: "settings",
      selectedRepoConfig: draft,
      catalogs: [speedCodexCatalog],
      onUpdateSelectedRepoConfig: dispatch,
    });
  }

  try {
    render(<ReducerBackedRoleDefaults />);
    await act(async () => {
      fireEvent.click(screen.getByRole("button", { name: /Select model, Codex, GPT-5 Fast/ }));
    });
    await act(async () => {
      fireEvent.click(screen.getByRole("button", { name: "Select GPT-5 Plain model" }));
    });

    expect(infoSpy).toHaveBeenCalledWith(REPOSITORY_SPEED_RESET_NOTICE, {
      description: REPOSITORY_SPEED_RESET_DESCRIPTION,
    });
  } finally {
    infoSpy.mockRestore();
  }
});

const codexModel = {
  runtimeKind: "codex" as const,
  providerId: "openai",
  modelId: "codex-model",
  variant: "high",
  profileId: "",
};

test("settings show each role, with a disabled Clear on a role that has no model", () => {
  renderNamingFields({
    presentation: "settings",
    selectedRepoConfig: { defaultModel: codexModel, agentDefaults: {} },
  });

  const qaRow = screen.getByLabelText("QA");
  expect(
    within(qaRow).getByRole("button", { name: "Select model, Use workspace default" }),
  ).toBeTruthy();
  expect(within(qaRow).getByRole<HTMLButtonElement>("button", { name: "Clear" }).disabled).toBe(
    true,
  );
});

test("creation starts with the default and naming models, and opens the roles on request", () => {
  renderNamingFields({
    presentation: "creation",
    showNamingModel: true,
    modelWarnings: ["Default model is unavailable."],
  });

  expect(screen.getAllByRole("region").map((region) => region.textContent)).toEqual([
    expect.stringContaining("Default model"),
    expect.stringContaining("Naming model"),
  ]);
  expect(screen.queryByRole("button", { name: "Clear" })).toBeNull();
  expect(screen.queryByLabelText("QA")).toBeNull();
  screen.getByText("Default model is unavailable.");

  const trigger = screen.getByRole("button", { name: "Role defaults" });
  expect(trigger.getAttribute("aria-expanded")).toBe("false");
  fireEvent.click(trigger);
  for (const role of ["Spec", "Planner", "Builder", "QA"])
    expect(
      within(screen.getByLabelText(role)).getByRole("button", {
        name: "Select model, Select a model",
      }),
    ).toBeTruthy();
});

test("creation shows a customized role at once and keeps the roles open after a clear", () => {
  function Creation() {
    const [draft, update] = useReducer(
      (
        state: WorkspaceModelDefaultsDraft,
        updater: (current: WorkspaceModelDefaultsDraft) => WorkspaceModelDefaultsDraft,
      ) => updater(state),
      { agentDefaults: { qa: codexModel } },
    );
    return fieldsElement({
      presentation: "creation",
      selectedRepoConfig: draft,
      onClearSelectedRepoAgentDefault: (role) =>
        update((current) => ({
          ...current,
          agentDefaults: { ...current.agentDefaults, [role]: undefined },
        })),
    });
  }
  render(<Creation />);

  expect(screen.getByText("1 role has its own model.")).toBeTruthy();
  expect(within(screen.getByLabelText("Spec")).queryByRole("button", { name: "Clear" })).toBeNull();
  fireEvent.click(within(screen.getByLabelText("QA")).getByRole("button", { name: "Clear" }));

  expect(
    within(screen.getByLabelText("QA")).getByRole("button", {
      name: "Select model, Select a model",
    }),
  ).toBeTruthy();
  expect(screen.queryByRole("button", { name: "Clear" })).toBeNull();
});

test("creation shows read-only model fields and no loader while the workflow roles load", () => {
  const connection = createTestClientConnection({
    client: { workflowCatalogGet: () => new Promise(() => {}) },
  });
  render(
    <QueryProvider connection={connection}>
      {fieldsElement({ presentation: "creation", showNamingModel: true })}
    </QueryProvider>,
  );

  expect(screen.queryByText("Loading workflow roles...")).toBeNull();
  const defaultModel = within(screen.getByRole("region", { name: "Default model" }));
  expect(
    defaultModel
      .getByRole("button", { name: /Settings are being saved or loaded/ })
      .getAttribute("aria-disabled"),
  ).toBe("true");
  expect(namingCard()).toBeTruthy();
  expect(screen.getByRole<HTMLButtonElement>("button", { name: "Role defaults" }).disabled).toBe(
    true,
  );
});
