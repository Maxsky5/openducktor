import { QueryProvider } from "@/test-utils/query-provider";
import { createTestClientConnection } from "@openducktor/frontend-core/test-support/test-client-connection";
import { catalogModel } from "@openducktor/frontend-core/test-support/shared-test-fixtures";
import { renderWithWorkflow as render } from "@/test-utils/render-with-workflow";
import { expect, test } from "bun:test";
import { once } from "node:events";
import {
  CODEX_RUNTIME_DESCRIPTOR,
  OPENCODE_RUNTIME_DESCRIPTOR,
  type RuntimeDescriptor,
} from "@openducktor/contracts";
import type { AgentModelCatalog } from "@openducktor/core";
import { fireEvent, screen, within } from "@testing-library/react";
import { act, useReducer } from "react";
import type { WorkspaceModelDefaultsDraft } from "@/types/state-slices";
import {
  RepositoryModelDefaultsFields,
  type RepositoryModelDefaultsFieldsProps,
} from "./repository-model-defaults-fields";
import {
  expectSpeedResetNotice,
  fastModelDefault,
  loadedCatalogResource,
  speedCodexCatalog,
} from "./repository-model-defaults.test-support";
import { createFavoriteStateFixture } from "@openducktor/frontend-core/test-support/favorite-state-fixture";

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
      // The naming card must hide a speed that the model has.
      speedLevels: [{ id: "priority", label: "Fast" }],
    },
  ],
  defaultModelsByProvider: {},
};

/** The props of loaded fields without a default. The updaters change nothing. */
const fieldProps = (catalogs: AgentModelCatalog[]): RepositoryModelDefaultsFieldsProps => ({
  runnerId: null,
  selectedRepoConfig: { agentDefaults: {} },
  availableRuntimeDefinitions: catalogs.map((catalog) => catalog.runtime!),
  catalogResources: catalogs.map(loadedCatalogResource),
  favoriteState: createFavoriteStateFixture(),
  loadingState: {
    isLoadingSettings: false,
    isSaving: false,
  },
  runtimeDefinitionsError: null,
  modelWarnings: [],
  getCatalogForRuntime: (kind) =>
    catalogs.find((catalog) => catalog.runtime?.kind === kind) ?? null,
  isCatalogLoadingForRuntime: () => false,
  onUpdateSelectedRepoConfig: () => {},
  onUpdateSelectedRepoAgentDefault: () => {},
  onClearSelectedRepoAgentDefault: () => {},
  onUpdateSelectedRepoDefaultModel: () => {},
  onClearSelectedRepoDefaultModel: () => {},
});

const fieldsElement = (overrides: Partial<RepositoryModelDefaultsFieldsProps> = {}) => (
  <RepositoryModelDefaultsFields {...fieldProps([codexCatalog])} {...overrides} />
);
const renderNamingFields = (options: Partial<RepositoryModelDefaultsFieldsProps>) =>
  render(fieldsElement(options));

const namingCard = (): HTMLElement => screen.getByRole("region", { name: "Naming model" });

test("the naming model has no agent profile or speed", async () => {
  renderNamingFields({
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
  const catalogs: AgentModelCatalog[] = [
    {
      runtime: workspaceOnlyOpenCode,
      models: [catalogModel("openai", "OpenAI", "gpt-5", "OpenCode model")],
      defaultModelsByProvider: {},
    },
    {
      runtime: CODEX_RUNTIME_DESCRIPTOR,
      models: [
        {
          id: "codex-model",
          providerId: "openai",
          providerName: "OpenAI",
          modelId: "codex-model",
          modelName: "Codex model",
          variants: [],
        },
      ],
      defaultModelsByProvider: {},
    },
  ];
  render(<RepositoryModelDefaultsFields {...fieldProps(catalogs)} />);

  const qaCard = screen.getByLabelText("QA");
  await act(async () => {
    fireEvent.click(within(qaCard).getByRole("button", { name: "Select model, Select a model" }));
  });

  expect(screen.getByRole("button", { name: "Select Codex model model" })).toBeTruthy();
  expect(screen.queryByRole("button", { name: "Select OpenCode model model" })).toBeNull();
});

test("emits the speed reset notice when switching a role default through a reducer-backed updater", async () => {
  function ReducerBackedRoleDefaults() {
    const [draft, dispatch] = useReducer(
      (
        state: WorkspaceModelDefaultsDraft,
        updater: (current: WorkspaceModelDefaultsDraft) => WorkspaceModelDefaultsDraft,
      ) => updater(state),
      { agentDefaults: { spec: fastModelDefault } },
    );
    return (
      <RepositoryModelDefaultsFields
        {...fieldProps([speedCodexCatalog])}
        selectedRepoConfig={draft}
        onUpdateSelectedRepoConfig={(updater) => dispatch(updater)}
      />
    );
  }

  await expectSpeedResetNotice(<ReducerBackedRoleDefaults />);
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
      {fieldsElement({ presentation: "creation" })}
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
