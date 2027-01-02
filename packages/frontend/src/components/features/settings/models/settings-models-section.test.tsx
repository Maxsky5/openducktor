import { afterEach, describe, expect, mock, onTestFinished, test } from "bun:test";
import {
  type AgentRuntimeCatalog,
  type AgentRuntimePreviewModelsInput,
  CLAUDE_RUNTIME_DESCRIPTOR,
  type ModelSettings,
  type ModelSettingsUpdateInput,
  type ModelSettingsUpdateResult,
  RUNNER_MODEL_CHOICES_CAPABILITY,
} from "@openducktor/contracts";
import {
  applyModelSettingsEdit,
  EMPTY_MODEL_SETTINGS,
  isImpactConfirmed,
  modelEditImpact,
} from "@openducktor/core";
import { RuntimeDefinitionsContext } from "@openducktor/frontend-core/app-state/app-state-contexts";
import { runnersListQueryOptions } from "@openducktor/frontend-core/queries/runners";
import { workflowQueryKeys } from "@openducktor/frontend-core/queries/workflows";
import { HostRuntimeStatusContext } from "@openducktor/frontend-core/sessions/session-contexts";
import { effectiveRepoConfigFixture } from "@openducktor/frontend-core/test-support/repo-config-fixture";
import {
  TEST_RUNNER_ID,
  testTwoRunnerWorkspace,
} from "@openducktor/frontend-core/test-support/runner-fixture";
import { createRuntimeDefinitionsContextValue } from "@openducktor/frontend-core/test-support/runtime-hook-harness";
import {
  catalogModel,
  createHostRuntimeStatusContextValue,
  createHostRuntimeStatusFixture,
  createRuntimeCatalogFixture,
  createWorkspaceRecordFixture,
} from "@openducktor/frontend-core/test-support/shared-test-fixtures";
import {
  createTestClientConnection,
  createTestHostConnection,
} from "@openducktor/frontend-core/test-support/test-client-connection";
import { builtinCompiledCatalogFixture } from "@openducktor/frontend-core/test-support/workflow-fixtures";
import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { QueryProvider } from "@/test-utils/query-provider";
import { SettingsModelsSection } from "./settings-models-section";

afterEach(cleanup);

const claude = (modelId: string) =>
  ({ runtimeKind: "claude", providerId: "claude", modelId }) as const;
const opus = catalogModel("claude", "Claude", "opus", "Opus", { variants: ["low", "high"] });
const haiku = catalogModel("claude", "Claude", "haiku", "Haiku");

/** The page with two online runners: this computer has Opus and Haiku, and Studio has only Opus. */
const renderPage = async (
  initial: ModelSettings = EMPTY_MODEL_SETTINGS,
  {
    studioOnline = true,
    supported = true,
    repositoryModel = false,
    studioLinked = true,
    /** The exceptions of Studio. */
    studioLevel,
    repositoryRead = async () => {},
    repositoryFailure,
    catalogRead,
  }: {
    studioOnline?: boolean;
    supported?: boolean;
    repositoryModel?: boolean;
    studioLinked?: boolean;
    studioLevel?: Omit<ModelSettings["levels"][number], "runnerId">;
    repositoryRead?: () => Promise<void>;
    /** The failure of the host to read the repository. An empty text is a success. */
    repositoryFailure?: () => string;
    /** Holds the read of every catalog. The page then shows no model. */
    catalogRead?: () => Promise<void>;
  } = {},
) => {
  const { list, remote, checkouts } = testTwoRunnerWorkspace();
  for (const runner of list.runners) runner.capabilities = [RUNNER_MODEL_CHOICES_CAPABILITY];
  if (!studioOnline)
    list.runners = list.runners.map((runner) =>
      runner.runnerId === remote.runnerId ? { ...runner, status: "offline" } : runner,
    );
  const workspace = createWorkspaceRecordFixture({
    workspaceId: "repo",
    workspaceName: "Website",
    checkouts: studioLinked
      ? checkouts
      : checkouts.filter(({ runnerId }) => runnerId !== remote.runnerId),
  });
  const catalogFor = (runnerId: string) =>
    createRuntimeCatalogFixture({
      models: {
        models: runnerId === TEST_RUNNER_ID ? [opus, haiku] : [opus],
        defaultModelsByProvider: {},
      },
    });
  const previewModels = mock(
    async ({ runnerId }: AgentRuntimePreviewModelsInput): Promise<AgentRuntimeCatalog> =>
      catalogFor(runnerId),
  );
  let settings = studioLevel
    ? { levels: [...initial.levels, { ...studioLevel, runnerId: remote.runnerId }] }
    : initial;
  const update = mock(
    async (input: ModelSettingsUpdateInput): Promise<ModelSettingsUpdateResult> => {
      const website = { workspaceId: "repo", workspaceName: "Website" };
      const runnerIds = workspace.checkouts.map(({ runnerId }) => runnerId);
      const defaultModel = repositoryModel ? claude("opus") : undefined;
      const reads = repositoryFailure
        ? {
            repositories: [],
            failures: [{ ...website, runnerId: null, message: repositoryFailure() }],
          }
        : {
            repositories: [{ ...website, runnerIds, defaultModel, agentDefaults: {} }],
            failures: [],
          };
      const failures = reads.failures.filter(({ message }) => message);
      const impact = modelEditImpact(settings, input, reads.repositories, failures);
      if (impact && !isImpactConfirmed(impact, input.confirmed))
        return { status: "unconfirmed", impact };
      settings = applyModelSettingsEdit(settings, input.edit);
      return { status: "saved", settings };
    },
  );
  /** The edits that the page sent to the host, also the ones that wait for the user. */
  const sent = () => update.mock.calls.map(([{ edit }]) => edit);
  const connection = createTestClientConnection({
    host: createTestHostConnection({
      hasCapability: () => supported,
      client: {
        modelSettingsRead: async () => settings,
        modelSettingsUpdate: update,
        agentRuntimePreviewModels: previewModels,
        workspaceGetRepoConfig: async (workspaceId) => {
          await repositoryRead();
          return effectiveRepoConfigFixture({
            workspaceId,
            workspaceName: "Website",
            defaultModel: repositoryModel ? claude("opus") : undefined,
          });
        },
      },
    }),
  });
  connection.queryClient.setQueryData(workflowQueryKeys.catalog, builtinCompiledCatalogFixture);
  connection.queryClient.setQueryData(runnersListQueryOptions().queryKey, list);
  onTestFinished(() => connection.dispose());
  render(
    <QueryProvider connection={connection}>
      <HostRuntimeStatusContext
        value={createHostRuntimeStatusContextValue({
          statusByKind: { claude: createHostRuntimeStatusFixture({ kind: "claude" }) },
        })}
      >
        <RuntimeDefinitionsContext
          value={createRuntimeDefinitionsContextValue({
            runtimeDefinitions: [CLAUDE_RUNTIME_DESCRIPTOR],
            loadRepoRuntimeCatalog: async ({ runnerId }) => {
              await catalogRead?.();
              return catalogFor(runnerId);
            },
          })}
        >
          <SettingsModelsSection workspaces={[workspace]} />
        </RuntimeDefinitionsContext>
      </HostRuntimeStatusContext>
    </QueryProvider>,
  );
  if (supported && !catalogRead) await screen.findByRole("switch", { name: "Haiku from Claude" });
  const { queryClient } = connection;
  return { update, sent, remote, previewModels, queryClient };
};

/** An open dialog hides the page from the accessibility tree. */
const modelSwitch = (name: string) =>
  screen.getByRole("switch", { name: `${name} from Claude`, hidden: true });
const isOn = (name: string) => modelSwitch(name).getAttribute("aria-checked") === "true";
const openRunner = async (name: string) => {
  fireEvent.click(screen.getByRole("button", { name: /^Runner,/ }));
  fireEvent.click(await screen.findByRole("option", { name: new RegExp(name) }));
};

describe("Settings > Models", () => {
  test("opens on all runners, combines their models, and saves a switch at once", async () => {
    const { sent } = await renderPage();
    expect(screen.getByText("Only on This computer")).toBeTruthy();
    expect(isOn("Opus")).toBe(true);
    fireEvent.click(modelSwitch("Haiku"));
    await waitFor(() => expect(isOn("Haiku")).toBe(false));
    expect(sent()).toEqual([
      {
        type: "choices",
        runnerId: null,
        models: [claude("haiku")],
        enabled: false,
      },
    ]);
  });

  test("a runner view makes an exception, all runners shows it, and the reset removes it", async () => {
    const { sent, remote } = await renderPage();
    await openRunner("Studio");
    await waitFor(() => expect(screen.queryByText("Haiku")).toBeNull());
    fireEvent.click(modelSwitch("Opus"));
    await screen.findByText("Exception");
    expect(sent()[0]).toMatchObject({ runnerId: remote.runnerId, enabled: false });

    await openRunner("All runners");
    await waitFor(() => expect(isOn("Opus")).toBe(true));
    fireEvent.click(screen.getByRole("button", { name: "1 exception for Opus" }));
    const exceptions = within(await screen.findByRole("dialog", { name: "Exceptions for Opus" }));
    fireEvent.click(exceptions.getByRole("button", { name: /Studio.*Off/ }));
    await waitFor(() => expect(isOn("Opus")).toBe(false));

    fireEvent.click(screen.getByRole("button", { name: "Reset 1 exception" }));
    await waitFor(() => expect(isOn("Opus")).toBe(true));
    expect(screen.queryByText("Exception")).toBeNull();
    expect(screen.queryByRole("button", { name: /^Reset/ })).toBeNull();
  });

  test("bulk actions change only the rows that the search shows", async () => {
    const { sent } = await renderPage();
    fireEvent.change(screen.getByRole("textbox", { name: "Search models" }), {
      target: { value: "hai" },
    });
    await waitFor(() => expect(screen.queryByText("Opus")).toBeNull());
    fireEvent.pointerDown(screen.getByRole("button", { name: "Actions" }), { button: 0 });
    fireEvent.click(await screen.findByRole("menuitem", { name: "Turn off 1 model" }));
    await waitFor(() => expect(sent()).toHaveLength(1));
    expect(sent()[0]).toMatchObject({ models: [claude("haiku")], enabled: false });
  });

  test("the switch of a provider turns all of its models on or off", async () => {
    const { sent } = await renderPage();
    const all = () => screen.getByRole("checkbox", { name: "All models from Claude" });
    expect(all().getAttribute("aria-checked")).toBe("true");
    fireEvent.click(modelSwitch("Haiku"));
    await waitFor(() => expect(all().getAttribute("aria-checked")).toBe("mixed"));
    fireEvent.click(all());
    await waitFor(() => expect(isOn("Haiku")).toBe(true));
    fireEvent.click(all());
    await waitFor(() => expect(isOn("Opus")).toBe(false));
    expect(isOn("Haiku")).toBe(false);
    expect(sent().at(-1)).toMatchObject({
      models: [claude("opus"), claude("haiku")],
      enabled: false,
    });
  });

  test("names the defaults that break before it turns off their model", async () => {
    const { update } = await renderPage(
      {
        levels: [{ runnerId: null, choices: [], defaultModel: claude("opus"), agentDefaults: {} }],
      },
      { repositoryModel: true },
    );
    await screen.findByText("Default model · Website: Default model");
    modelSwitch("Opus").focus();
    fireEvent.click(modelSwitch("Opus"));
    const dialog = within(await screen.findByRole("dialog", { name: "Turn off Opus?" }));
    expect(dialog.getAllByRole("listitem").map((item) => item.textContent)).toEqual([
      "Default model",
      "Website: Default model",
    ]);
    fireEvent.click(dialog.getByRole("button", { name: "Cancel" }));
    await waitFor(() => expect(document.activeElement).toBe(modelSwitch("Opus")));
    expect(isOn("Opus")).toBe(true);
    expect(update).toHaveBeenCalledTimes(1);

    fireEvent.click(modelSwitch("Opus"));
    fireEvent.click(await screen.findByRole("button", { name: "Turn off" }));
    await waitFor(() => expect(isOn("Opus")).toBe(false));
    await waitFor(() => expect(update).toHaveBeenCalledTimes(3));
    expect(screen.queryByRole("dialog")).toBeNull();
  });

  test("a repository that the host cannot read shows, and the host can check again", async () => {
    let failure = "The database is busy.";
    await renderPage(EMPTY_MODEL_SETTINGS, { repositoryFailure: () => failure });
    fireEvent.click(modelSwitch("Opus"));
    const dialog = within(await screen.findByRole("dialog", { name: "Turn off Opus?" }));
    expect(dialog.getByText("Website: The database is busy.")).toBeTruthy();
    expect(isOn("Opus")).toBe(true);

    failure = "";
    fireEvent.click(dialog.getByRole("button", { name: "Check again" }));
    await waitFor(() => expect(isOn("Opus")).toBe(false));
    expect(screen.queryByRole("dialog")).toBeNull();
  });

  test("a reset names the defaults that stay and lose their model", async () => {
    const off = { ...claude("opus"), enabled: false };
    const { sent, remote } = await renderPage(
      { levels: [{ runnerId: null, choices: [off], agentDefaults: {} }] },
      {
        repositoryModel: true,
        studioLevel: {
          choices: [{ ...off, enabled: true }],
          // The reset removes this default, so it cannot break.
          defaultModel: claude("opus"),
          agentDefaults: {},
        },
      },
    );
    await openRunner("Studio");
    fireEvent.click(await screen.findByRole("button", { name: "Reset 2 exceptions" }));
    const name = "Reset all exceptions of Studio?";
    const dialog = within(await screen.findByRole("dialog", { name }));
    expect(dialog.getByRole("listitem").textContent).toBe("Website: Default model");
    expect(isOn("Opus")).toBe(true);
    fireEvent.click(dialog.getByRole("button", { name: "Reset all" }));
    await waitFor(() => expect(isOn("Opus")).toBe(false));
    expect(sent().at(-1)).toEqual({ type: "reset", runnerId: remote.runnerId });
  });

  test("Save again lets the host check the edit again", async () => {
    const { update } = await renderPage(EMPTY_MODEL_SETTINGS, { repositoryModel: true });
    update.mockImplementationOnce(async () => {
      throw new Error("The host is busy.");
    });
    fireEvent.click(modelSwitch("Opus"));
    await screen.findByText("A change was not saved. The host is busy.");
    expect(isOn("Opus")).toBe(true);
    fireEvent.click(screen.getByRole("button", { name: "Save again" }));
    await screen.findByRole("dialog", { name: "Turn off Opus?" });
    expect(screen.queryByText(/was not saved/)).toBeNull();
  });

  test("an edit keeps its runner when the page shows another one", async () => {
    const { update, sent, remote } = await renderPage(EMPTY_MODEL_SETTINGS, {
      repositoryModel: true,
    });
    const answer = Promise.withResolvers<void>();
    const host = update.getMockImplementation()!;
    update.mockImplementationOnce(async (input) => {
      await answer.promise;
      return host(input);
    });
    await openRunner("Studio");
    fireEvent.click(modelSwitch("Opus"));
    await openRunner("This computer");
    answer.resolve();
    await screen.findByRole("dialog", { name: "Turn off Opus on Studio?" });
    fireEvent.click(screen.getByRole("button", { name: "Turn off" }));
    await waitFor(() => expect(update).toHaveBeenCalledTimes(2));
    expect(sent()[1]).toMatchObject({ runnerId: remote.runnerId, enabled: false });
    expect(isOn("Opus")).toBe(true);
  });

  test("a later change ends the question of an edit that waited for the host", async () => {
    const { update, sent, remote } = await renderPage(EMPTY_MODEL_SETTINGS, {
      repositoryModel: true,
      studioLevel: { choices: [{ ...claude("opus"), favorite: true }], agentDefaults: {} },
    });
    const answer = Promise.withResolvers<void>();
    const host = update.getMockImplementation()!;
    update.mockImplementationOnce(async (input) => {
      await answer.promise;
      return host(input);
    });
    await openRunner("Studio");
    fireEvent.click(modelSwitch("Opus"));
    await waitFor(() => expect(isOn("Opus")).toBe(false));
    fireEvent.click(screen.getByRole("button", { name: "Reset 1 exception" }));
    answer.resolve();
    await waitFor(() => expect(update).toHaveBeenCalledTimes(2));
    await waitFor(() => expect(screen.queryByText("Exception")).toBeNull());
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(sent()[1]).toEqual({ type: "reset", runnerId: remote.runnerId });
    expect(isOn("Opus")).toBe(true);
  });

  test("a later switch keeps the other models of a bulk action that waited", async () => {
    const { update, sent } = await renderPage(EMPTY_MODEL_SETTINGS, { repositoryModel: true });
    const answer = Promise.withResolvers<void>();
    const host = update.getMockImplementation()!;
    update.mockImplementationOnce(async (input) => {
      await answer.promise;
      return host(input);
    });
    fireEvent.pointerDown(screen.getByRole("button", { name: "Actions" }), { button: 0 });
    fireEvent.click(await screen.findByRole("menuitem", { name: "Turn off 2 models" }));
    await waitFor(() => expect(isOn("Opus")).toBe(false));
    fireEvent.click(modelSwitch("Opus"));
    answer.resolve();
    await waitFor(() => expect(update).toHaveBeenCalledTimes(3));
    expect(sent().slice(1)).toMatchObject([
      { models: [claude("opus")], enabled: true },
      { models: [claude("haiku")], enabled: false },
    ]);
    await waitFor(() => expect(isOn("Haiku")).toBe(false));
    expect(isOn("Opus")).toBe(true);
    expect(screen.queryByRole("dialog")).toBeNull();
  });

  test("a runner can change only the effort of the shared default", async () => {
    const shared = { ...claude("opus"), variant: "low" };
    const { sent, remote } = await renderPage({
      levels: [{ runnerId: null, choices: [], defaultModel: shared, agentDefaults: {} }],
    });
    await openRunner("Studio");
    const row = within(screen.getByRole("listitem", { name: "Default model" }));
    fireEvent.click(
      await row.findByRole("button", { name: /^Select model, Claude, Opus, Effort low/i }),
    );
    const effort = await screen.findByRole("slider", { name: /Effort/ });
    fireEvent.keyDown(effort, { key: "ArrowRight" });
    await waitFor(() => expect(sent()).toHaveLength(1));
    expect(sent()[0]).toEqual({
      type: "default",
      runnerId: remote.runnerId,
      slot: { kind: "default" },
      model: { ...shared, variant: "high" },
    });
  });

  test("lists the models of an online runner without a repository", async () => {
    const { remote, previewModels } = await renderPage(EMPTY_MODEL_SETTINGS, {
      studioLinked: false,
    });
    expect(await screen.findByText("Only on This computer")).toBeTruthy();
    expect(previewModels).toHaveBeenCalledWith({
      runnerId: remote.runnerId,
      runtimeKind: "claude",
    });
    await openRunner("Studio");
    await waitFor(() => expect(screen.queryByText("Haiku")).toBeNull());
  });

  test("warns about a model that a runner does not have only on that runner", async () => {
    await renderPage({
      levels: [{ runnerId: null, choices: [], defaultModel: claude("haiku"), agentDefaults: {} }],
    });
    const row = () => within(screen.getByRole("listitem", { name: "Default model" }));
    expect(row().queryByRole("status")).toBeNull();
    await openRunner("Studio");
    await row().findByText("This model is not available.");
  });

  test("turns on the model of a default from its warning", async () => {
    const { sent } = await renderPage({
      levels: [
        {
          runnerId: null,
          choices: [{ ...claude("haiku"), enabled: false }],
          defaultModel: claude("opus"),
          namingModel: claude("haiku"),
          agentDefaults: {},
        },
      ],
    });
    const row = within(screen.getByRole("listitem", { name: "Naming model" }));
    await row.findByText(/This model is off/);
    fireEvent.click(row.getByRole("button", { name: "Turn it on" }));
    await waitFor(() => expect(isOn("Haiku")).toBe(true));
    expect(sent()).toMatchObject([{ runnerId: null, models: [claude("haiku")], enabled: true }]);
    await waitFor(() => expect(row.queryByRole("status")).toBeNull());
  });

  test("folds the roles that use the default model, and a cleared role keeps its row", async () => {
    await renderPage({
      levels: [
        {
          runnerId: null,
          choices: [],
          defaultModel: claude("opus"),
          agentDefaults: { build: claude("opus") },
        },
      ],
    });
    const rowNames = () =>
      within(screen.getByRole("region", { name: "Default models" }))
        .getAllByRole("listitem")
        .map((row) => row.getAttribute("aria-label") ?? "Other roles");
    expect(rowNames()).toEqual(["Default model", "Naming model", "Builder", "Other roles"]);

    fireEvent.click(screen.getByRole("button", { name: "Clear: Builder" }));
    await waitFor(() =>
      expect(screen.queryByRole("button", { name: "Clear: Builder" })).toBeNull(),
    );
    expect(rowNames()).toEqual(["Default model", "Naming model", "Builder", "Other roles"]);

    fireEvent.click(screen.getByRole("button", { name: "Other roles Same as default model" }));
    expect(rowNames()).toEqual([
      "Default model",
      "Naming model",
      "Builder",
      "Other roles",
      "Spec",
      "Planner",
      "QA",
    ]);
  });

  test("shows a placeholder for the models of a runtime that loads, and no model ID", async () => {
    const answer = Promise.withResolvers<void>();
    await renderPage(
      {
        levels: [{ runnerId: null, choices: [], defaultModel: claude("opus"), agentDefaults: {} }],
      },
      { catalogRead: () => answer.promise },
    );
    await screen.findByRole("status", { name: "Loading Claude models" });
    const row = within(screen.getByRole("listitem", { name: "Default model" }));
    expect(row.getByRole("status", { name: "Loading the model" })).toBeTruthy();
    expect(screen.queryByText("opus")).toBeNull();
    answer.resolve();
    await row.findByRole("button", { name: "Select model, Claude, Opus" });
    expect(screen.queryByRole("status", { name: /^Loading/ })).toBeNull();
  });

  test("edits an offline runner from the models of the other runners", async () => {
    const { sent, remote } = await renderPage(EMPTY_MODEL_SETTINGS, { studioOnline: false });
    await openRunner("Studio");
    fireEvent.click(modelSwitch("Haiku"));
    await waitFor(() => expect(sent()).toHaveLength(1));
    expect(sent()[0]).toMatchObject({ runnerId: remote.runnerId });

    const row = within(screen.getByRole("listitem", { name: "Default model" }));
    fireEvent.click(row.getByRole("button", { name: /^Select model/ }));
    fireEvent.click(await screen.findByRole("button", { name: /^Select Opus model/ }));
    await waitFor(() => expect(sent()).toHaveLength(2));
    expect(sent()[1]).toEqual({
      type: "default",
      runnerId: remote.runnerId,
      slot: { kind: "default" },
      model: { ...claude("opus"), variant: "low" },
    });
  });

  test("an older host asks for an update", async () => {
    await renderPage(EMPTY_MODEL_SETTINGS, { supported: false });
    expect(screen.getByText(/Update OpenDucktor on the host/)).toBeTruthy();
  });
});
