import { describe, expect, mock, test } from "bun:test";
import {
  CODEX_RUNTIME_DESCRIPTOR,
  type ModelSettings,
  NO_PROJECT_WORKSPACE_ID,
  type SettingsRepoConfig,
} from "@openducktor/contracts";
import { HostRuntimeStatusContext } from "@openducktor/frontend-core/sessions/session-contexts";
import {
  catalogModel,
  createHostRuntimeStatusContextValue,
  createHostRuntimeStatusFixture,
} from "@openducktor/frontend-core/test-support/shared-test-fixtures";
import { modelSettingsQueryOptions } from "@openducktor/frontend-core/queries/model-settings";
import { runnersListQueryOptions } from "@openducktor/frontend-core/queries/runners";
import { workflowQueryKeys } from "@openducktor/frontend-core/queries/workflows";
import { createFavoriteStateFixture } from "@openducktor/frontend-core/test-support/favorite-state-fixture";
import {
  TEST_RUNNER_ID,
  testRunnersList,
} from "@openducktor/frontend-core/test-support/runner-fixture";
import { createTestClientConnection } from "@openducktor/frontend-core/test-support/test-client-connection";
import { builtinCompiledCatalogFixture } from "@openducktor/frontend-core/test-support/workflow-fixtures";
import { fireEvent, render, screen, within } from "@testing-library/react";
import { act } from "react";
import { loadedCatalogResource } from "@/components/features/repository/model-defaults/repository-model-defaults.test-support";
import { selectPickedModel } from "@openducktor/frontend-core/models/model-default-draft";
import { QueryProvider } from "@/test-utils/query-provider";
import { createRepoSettingsConfigFixture } from "@/test-utils/shared-test-fixtures";
import { RepositoryAgentsSection } from "./settings-repository-agents-section";

const codexCatalog = {
  runtime: CODEX_RUNTIME_DESCRIPTOR,
  models: [
    catalogModel("openai", "OpenAI", "o3", "o3", { variants: ["low", "high"] }),
    catalogModel("openai", "OpenAI", "o4", "o4", { variants: ["low", "high"] }),
  ],
  defaultModelsByProvider: { openai: "o3" },
};
const codex = (modelId: string) =>
  ({ runtimeKind: "codex", providerId: "openai", modelId }) as const;

const renderSection = (
  repository: Partial<SettingsRepoConfig>,
  settings: ModelSettings | Error,
  { enabledProfiles = true } = {},
) => {
  const connection = createTestClientConnection({
    client: {
      modelSettingsRead: async () => {
        if (settings instanceof Error) throw settings;
        return settings;
      },
    },
  });
  connection.queryClient.setQueryData(workflowQueryKeys.catalog, builtinCompiledCatalogFixture);
  if (!(settings instanceof Error))
    connection.queryClient.setQueryData(modelSettingsQueryOptions().queryKey, settings);
  connection.queryClient.setQueryData(runnersListQueryOptions().queryKey, testRunnersList());
  const onUpdateModel = mock(() => {});
  render(
    <QueryProvider connection={connection}>
      <HostRuntimeStatusContext
        value={createHostRuntimeStatusContextValue({
          statusByKind: { codex: createHostRuntimeStatusFixture({ kind: "codex" }) },
        })}
      >
        <RepositoryAgentsSection
          sources={{
            runnerId: TEST_RUNNER_ID,
            catalogResources: enabledProfiles ? [loadedCatalogResource(codexCatalog)] : [],
            favoriteState: createFavoriteStateFixture(),
          }}
          repository={{ ...createRepoSettingsConfigFixture("repo", "/repo"), ...repository }}
          runtimeDefinitions={[CODEX_RUNTIME_DESCRIPTOR]}
          disabled={false}
          runtimeDefinitionsError={null}
          onUpdateModel={onUpdateModel}
        />
      </HostRuntimeStatusContext>
    </QueryProvider>,
  );
  const row = (name: string) => within(screen.getByRole("listitem", { name }));
  const showRoles = () =>
    fireEvent.click(screen.getByRole("button", { name: /^(Roles|Other roles) Same as/ }));
  return { onUpdateModel, row, showRoles };
};

describe("RepositoryAgentsSection", () => {
  test("each row shows the model in use and the level that gives it", () => {
    const { row, showRoles } = renderSection(
      { agentDefaults: { build: { ...codex("o3"), variant: "low" } } },
      {
        levels: [
          { runnerId: null, choices: [], namingModel: codex("o3"), agentDefaults: {} },
          { runnerId: TEST_RUNNER_ID, choices: [], defaultModel: codex("o4"), agentDefaults: {} },
        ],
      },
    );
    expect(row("Builder").getByText("Repository")).toBeTruthy();
    expect(row("Builder").getByRole("button", { name: /Codex, o3, Effort low/ })).toBeTruthy();
    expect(row("Default model").getByText("This computer")).toBeTruthy();
    expect(
      row("Default model").getByRole("button", { name: "Select model, Codex, o4" }),
    ).toBeTruthy();
    expect(screen.queryByRole("listitem", { name: "QA" })).toBeNull();
    showRoles();
    expect(row("QA").getByText("Default model")).toBeTruthy();
    expect(row("Naming model").getByText("All runners")).toBeTruthy();
  });

  test("a role without its own model follows the repository default, and Clear shows only on an own value", () => {
    const { row, onUpdateModel, showRoles } = renderSection(
      { defaultModel: codex("o3") },
      { levels: [{ runnerId: null, choices: [], defaultModel: codex("o4"), agentDefaults: {} }] },
    );
    showRoles();
    expect(row("QA").getByText("Default model")).toBeTruthy();
    expect(row("QA").getByRole("button", { name: "Select model, Codex, o3" })).toBeTruthy();
    expect(row("QA").queryByRole("button", { name: /Clear/ })).toBeNull();
    expect(row("Naming model").getAllByText("Off")).toBeTruthy();
    fireEvent.click(row("Default model").getByRole("button", { name: "Clear: Default model" }));
    expect(onUpdateModel).toHaveBeenCalledWith({ kind: "default" }, null);
  });

  test("No project has a default and a naming model that it inherits, and no task roles", () => {
    const { row } = renderSection(
      { workspaceId: NO_PROJECT_WORKSPACE_ID, checkouts: [], namingModel: codex("o3") },
      { levels: [{ runnerId: null, choices: [], defaultModel: codex("o4"), agentDefaults: {} }] },
    );
    expect(row("Default model").getByText("All runners")).toBeTruthy();
    expect(row("Naming model").getByText("Workspace")).toBeTruthy();
    expect(row("Naming model").getByText("Names sessions.")).toBeTruthy();
    expect(screen.queryByRole("button", { name: /Roles/ })).toBeNull();
  });

  test("a failed read of the inherited models shows, and no row tells that nothing is set", async () => {
    const { row } = renderSection(
      { agentDefaults: { build: codex("o3") } },
      new Error("The database is busy."),
    );
    await screen.findByText(/Could not read the models that this repository inherits/);
    expect(screen.getByRole("button", { name: "Retry" })).toBeTruthy();
    expect(row("Builder").getByText("Repository")).toBeTruthy();
    expect(row("Default model").getByText("Unknown")).toBeTruthy();
    expect(row("Naming model").getByText("Unknown")).toBeTruthy();
  });

  test("a row names a model that the runner does not have", () => {
    const { row } = renderSection(
      {},
      { levels: [{ runnerId: null, choices: [], defaultModel: codex("o9"), agentDefaults: {} }] },
    );
    expect(row("Default model").getByRole("status").textContent).toContain(
      "This model is not available.",
    );
    expect(row("Naming model").queryByRole("status")).toBeNull();
  });

  test("a row names the model when the runner has no enabled runtime profile", () => {
    const { row } = renderSection(
      {},
      { levels: [{ runnerId: null, choices: [], defaultModel: codex("o3"), agentDefaults: {} }] },
      { enabledProfiles: false },
    );
    expect(row("Default model").getByRole("status").textContent).toContain(
      "This model is not available.",
    );
  });

  test("a new effort on an inherited model saves a repository model", async () => {
    const inherited = { ...codex("o3"), variant: "low" };
    const { row, onUpdateModel } = renderSection(
      {},
      { levels: [{ runnerId: null, choices: [], defaultModel: inherited, agentDefaults: {} }] },
    );
    fireEvent.click(
      row("Default model").getByRole("button", { name: "Select model, Codex, o3, Effort low" }),
    );
    const effort = await screen.findByRole("slider", { name: "Effort" });
    // The slider settles its own choice after the key event.
    await act(async () => fireEvent.keyDown(effort, { key: "Home" }));
    expect(onUpdateModel).not.toHaveBeenCalled();
    await act(async () => fireEvent.keyDown(effort, { key: "ArrowRight" }));
    expect(onUpdateModel).toHaveBeenCalledTimes(1);
    expect(onUpdateModel).toHaveBeenCalledWith(
      { kind: "default" },
      { ...inherited, variant: "high" },
    );
  });

  test("resolves an exact cross-runtime model pair with compatible defaults", () => {
    expect(
      selectPickedModel(
        {
          runtimeKind: "opencode",
          providerId: "anthropic",
          modelId: "claude-sonnet",
          variant: "high",
          profileId: "builder",
        },
        codex("o3"),
        codexCatalog,
        { currentCatalog: null, includeSpeed: true },
      ),
    ).toEqual({ ...codex("o3"), variant: "high", profileId: "" });
  });
});
