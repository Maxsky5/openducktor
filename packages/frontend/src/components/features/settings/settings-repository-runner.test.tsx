import { expect, mock, test } from "bun:test";
import type {
  RepoAction,
  RepoSharedSettingsReview,
  SharedRepoSettingsSaveInput,
} from "@openducktor/contracts";
import type { HostClient } from "@openducktor/host-client";
import { sharedRepoFilesQueryKeys } from "@openducktor/frontend-core/queries/shared-repo-files";
import { workspaceQueryKeys } from "@openducktor/frontend-core/queries/workspace";
import { runnerQueryKeys } from "@openducktor/frontend-core/queries/runners";
import {
  TEST_RUNNER_ID,
  testRunnersList,
  testTwoRunnerWorkspace,
} from "@openducktor/frontend-core/test-support/runner-fixture";
import { createTestClientConnection } from "@openducktor/frontend-core/test-support/test-client-connection";
import { fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { effectiveRepoConfigFixture } from "@openducktor/frontend-core/test-support/repo-config-fixture";
import { QueryProvider } from "@/test-utils/query-provider";
import { createSettingsSnapshotFixture } from "@/test-utils/shared-test-fixtures";
import {
  harnessWorkspace,
  localConfig,
  renderHarness,
} from "./repository-sharing/repository-sharing-test-harness";
import { settingsReview } from "@openducktor/frontend-core/test-support/settings-review-fixture";
import { RepositoryScriptsSection } from "./settings-repository-scripts-section";

const action = (id: string, name: string): RepoAction => ({
  id,
  icon: "play",
  name,
  command: `run ${id}`,
  runOnWorktreeCreate: false,
  waitBeforeAgentStart: false,
});
const lint = action("lint", "Lint");
const setup = action("setup", "Setup");
const dev = action("dev", "Dev");

/** A repository that nobody trusted yet, on a runner that kept its values at the upgrade. */
const upgradedReview = (): RepoSharedSettingsReview => {
  const review = settingsReview(
    { version: 1, worktreeCopyPaths: [".env.shared"] },
    {
      trust: "untrusted",
      local: {
        actions: [setup, dev].map((kept, position) => ({ position, action: kept })),
        defaultActionId: "dev",
        beforeWorktreeRemoval: [],
        worktreeCopyPaths: [".env"],
      },
      sources: [
        { name: "actions", entry: "setup", source: "local" },
        { name: "actions", entry: "dev", source: "local" },
        { name: "actions", entry: "lint", source: "server" },
        { name: "beforeWorktreeRemoval", source: "default" },
        { name: "worktreeCopyPaths", source: "local" },
      ],
    },
  );
  review.effective.actions = { items: [setup, dev, lint], defaultActionId: "dev" };
  review.effective.worktreeCopyPaths = [".env"];
  return review;
};

const renderUpgraded = (runners = testRunnersList()) => {
  const workspace = localConfig({ actions: { items: [lint], defaultActionId: null } });
  const save = mock<HostClient["workspaceSaveSettingsSnapshot"]>(async () => ({
    type: "saved",
    shared: "saved",
    preferences: "unchanged",
    workspaces: [],
    runtimeApplications: [],
  }));
  const state = renderHarness(
    {
      workspaceGetSharedRepoSettings: async () => upgradedReview(),
      workspaceSaveSettingsSnapshot: save,
      workspaceGetRepoConfig: async () =>
        effectiveRepoConfigFixture({ actions: { items: [lint], defaultActionId: "lint" } }),
      workspaceGetSettingsSnapshot: async () =>
        createSettingsSnapshotFixture({ workspaces: { repo: workspace } }),
    },
    workspace,
    { runners },
  );
  return { state, saved: () => save.mock.calls.at(-1)?.[0].workspaces?.repo };
};

const rowOf = (name: string) => within(screen.getByText(name).closest("li")!);
const defaultRowNames = () =>
  screen
    .getAllByText("Default")
    .map((badge) => badge.closest("li")?.querySelector(".truncate")?.textContent);

test("the actions that the runner keeps save at once, and an unsaved default never replaces theirs", async () => {
  const { state, saved } = renderUpgraded();
  fireEvent.click(await screen.findByRole("button", { name: "Move Dev up" }));
  await waitFor(() =>
    expect(saved()?.checkout?.overrides).toEqual({ local: { actions: ["dev", "setup"] } }),
  );
  expect(defaultRowNames()).toEqual(["Dev"]);

  // The default of the workspace action is unsaved. Then the user chooses a kept action.
  fireEvent.click(rowOf("Lint").getByRole("button", { name: "Set Lint as default" }));
  expect(defaultRowNames()).toEqual(["Lint"]);
  const setDefault = rowOf("Setup").getByRole("button", { name: "Set Setup as default" });
  await waitFor(() => expect(setDefault.closest("[aria-busy=true]")).toBeNull());
  fireEvent.click(setDefault);
  expect(defaultRowNames()).toEqual(["Setup"]);
  await waitFor(() =>
    expect(saved()?.checkout?.overrides).toEqual({ local: { actions: ["dev"] } }),
  );
  await waitFor(() => expect(state.current.local.actions.defaultActionId).toBe("setup"));
  expect(state.current.local.actions.items).toEqual([lint]);
});

test("a kept list shows under its empty field until the user replaces it", async () => {
  const { state } = renderUpgraded();
  const field = screen.getByRole("textbox", { name: /Files copied to worktrees/ });
  expect(await screen.findByText("In use · Changes save immediately")).toBeTruthy();
  expect(field).toHaveProperty("value", "");
  expect(screen.getByText(".env")).toBeTruthy();
  expect(screen.getByRole("button", { name: "Edit Files to copy to worktrees" })).toBeTruthy();
  // The runner keeps no removal command, so nothing shows under that field.
  expect(screen.queryByRole("button", { name: "Edit Before worktree removal" })).toBeNull();

  fireEvent.change(field, { target: { value: "config.lock" } });
  expect(screen.getByText(/^Save settings replaces this value/)).toBeTruthy();
  fireEvent.click(screen.getByRole("button", { name: "Use it" }));
  expect(state.current.local.sharedSettingOverrides).toBeUndefined();
  expect(field).toHaveProperty("value", "");
  expect(screen.getByText("In use · Changes save immediately")).toBeTruthy();
});

test("Save in repository over the empty field shares the list that the runner keeps", async () => {
  const saves: SharedRepoSettingsSaveInput[] = [];
  const review = settingsReview(
    { version: 1 },
    {
      local: { worktreeCopyPaths: [".env"] },
      sources: [{ name: "worktreeCopyPaths", source: "local" }],
    },
  );
  review.effective.worktreeCopyPaths = [".env"];
  renderHarness({
    workspaceGetSharedRepoSettings: async () => review,
    workspaceSaveSharedRepoSettings: async (input) => {
      saves.push(input);
      return { path: "/repo/.openducktor.json", revision: "file-2" };
    },
  });
  fireEvent.click(
    await screen.findByRole("button", { name: "Save Files copied to worktrees in repository" }),
  );
  fireEvent.click(screen.getByRole("button", { name: "Save shared" }));
  await waitFor(() => expect(saves).toHaveLength(1));
  expect(saves[0]?.file).toEqual({ version: 1, worktreeCopyPaths: [".env"] });
});

test("the values name their runner when the user has several", async () => {
  renderUpgraded(testTwoRunnerWorkspace().list);
  expect(await screen.findByText("On This computer · Changes save immediately")).toBeTruthy();
  expect(screen.getByText("In use on This computer · Changes save immediately")).toBeTruthy();
});

test("an offline runner shows its last values locked and names the cause once", async () => {
  const list = testRunnersList();
  const runner = { ...list.runners[0]!, status: "offline" as const, instanceId: null };
  const connection = createTestClientConnection();
  connection.queryClient.setQueryData(runnerQueryKeys.list, { ...list, runners: [runner] });
  connection.queryClient.setQueryData(
    sharedRepoFilesQueryKeys.review({ workspaceId: "repo", runnerId: TEST_RUNNER_ID }),
    upgradedReview(),
  );
  connection.queryClient.setQueryData(
    workspaceQueryKeys.repoConfig("repo", null),
    effectiveRepoConfigFixture(),
  );
  const view = render(
    <QueryProvider connection={connection}>
      <RepositoryScriptsSection
        selectedRepoConfig={localConfig()}
        repositoryRunner={{ runner, workspace: harnessWorkspace, disabled: false }}
        loadingState={{ isLoadingSettings: false, isSaving: false }}
        onUpdateSelectedRepoConfig={() => undefined}
      />
    </QueryProvider>,
  );
  try {
    expect(screen.getAllByText(/Offline/)).toHaveLength(1);
    expect(screen.getByText("Offline").parentElement?.title).toBe("This computer");
    expect(screen.queryByText(/save immediately/)).toBeNull();
    expect(rowOf("Dev").getByRole("button", { name: "Delete Dev" })).toHaveProperty(
      "disabled",
      true,
    );
  } finally {
    view.unmount();
    await connection.dispose();
  }
});
