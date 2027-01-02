import { expect, mock, test } from "bun:test";
import type { RepoSharedSettingsReview } from "@openducktor/contracts";
import type { HostClient } from "@openducktor/host-client";
import { fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import {
  TEST_RUNNER_ID,
  testTwoRunnerWorkspace,
  testWorkspaceRecordCheckouts,
} from "@openducktor/frontend-core/test-support/runner-fixture";
import { createTestClientConnection } from "@openducktor/frontend-core/test-support/test-client-connection";
import { effectiveRepoConfigFixture } from "@openducktor/frontend-core/test-support/repo-config-fixture";
import { savedSettingsResult } from "@/test-utils/settings-save-fixtures";
import { QueryProvider } from "@/test-utils/query-provider";
import {
  createRepoSettingsConfigFixture,
  createSettingsSnapshotFixture,
} from "@/test-utils/shared-test-fixtures";
import { settingsReview } from "./repository-sharing/repository-sharing-test-harness";
import { SettingsCheckoutOverrides } from "./settings-checkout-overrides";

test("edits only one runner variable and keeps empty and inherited values distinct", async () => {
  const review = settingsReview(
    { version: 1 },
    {
      runnerId: crypto.randomUUID(),
      sources: [
        { name: "environment", entry: "MODE", source: "runner" },
        { name: "environment", entry: "BUILD_JOBS", source: "server" },
      ],
      overrides: { environment: { MODE: "dev" } },
    },
  );
  review.effective.environment = { MODE: "dev", BUILD_JOBS: "8" };
  const save = mock<HostClient["workspaceSaveSettingsSnapshot"]>(async () => ({
    type: "saved",
    shared: "saved",
    preferences: "unchanged",
    workspaces: [],
    runtimeApplications: [],
  }));
  const connection = createTestClientConnection({
    client: { workspaceSaveSettingsSnapshot: save },
  });
  const view = render(
    <QueryProvider connection={connection}>
      <SettingsCheckoutOverrides
        review={review}
        workspace={{ checkouts: testWorkspaceRecordCheckouts() }}
        runnerName="Lab"
        disabled={false}
      />
    </QueryProvider>,
  );
  try {
    const group = within(screen.getByRole("group", { name: "Environment variables" }));
    expect(group.getByText("This runner")).toBeDefined();
    expect(group.getByText("Workspace default")).toBeDefined();
    expect(
      group.queryByRole("button", { name: "Clear BUILD_JOBS in Environment variables" }),
    ).toBeNull();
    fireEvent.click(group.getByRole("button", { name: "Add variable" }));
    const create = within(screen.getByRole("dialog"));
    fireEvent.change(create.getByLabelText("Variable name"), {
      target: { value: "OPENDUCKTOR_CONFIG_DIR" },
    });
    expect(create.getByRole("button", { name: "Save variable" })).toHaveProperty("disabled", true);
    fireEvent.click(create.getByRole("button", { name: "Cancel" }));
    fireEvent.click(group.getByRole("button", { name: "Edit MODE in Environment variables" }));
    const dialog = within(screen.getByRole("dialog"));
    const submit = dialog.getByRole("button", { name: "Save variable" });
    fireEvent.change(dialog.getByLabelText("Value"), { target: { value: "" } });
    fireEvent.click(submit);
    await waitFor(() => expect(save).toHaveBeenCalledTimes(1));
    const checkout = { runnerId: review.runnerId, expectedRepoPath: "/repo" };
    expect(save.mock.calls[0]).toEqual([
      {
        workspaces: {
          repo: {
            checkout: {
              ...checkout,
              overrides: { environment: { MODE: { type: "set", value: "" } } },
            },
          },
        },
      },
      undefined,
      review.runnerId,
    ]);
    const clear = group.getByRole("button", { name: "Clear MODE in Environment variables" });
    await waitFor(() => expect(clear).toHaveProperty("disabled", false));
    fireEvent.click(clear);
    await waitFor(() => expect(save).toHaveBeenCalledTimes(2));
    expect(save.mock.calls[1]).toEqual([
      {
        workspaces: {
          repo: {
            checkout: { ...checkout, overrides: { environment: { MODE: { type: "clear" } } } },
          },
        },
      },
      undefined,
      review.runnerId,
    ]);
    expect(screen.queryByRole("dialog")).toBeNull();
  } finally {
    view.unmount();
    await connection.dispose();
  }
});

const keptAction = (id: string) => ({
  id,
  icon: "play" as const,
  name: id,
  command: `run ${id}`,
  runOnWorktreeCreate: true,
  waitBeforeAgentStart: false,
});

const last = keptAction("last");
/** The host reads of a workspace whose only action is "last". */
const workspaceReads = () => {
  const actions = { items: [last], defaultActionId: null };
  const workspace = { ...createRepoSettingsConfigFixture("repo", "/repo"), actions };
  return {
    workspaceGetRepoConfig: async () =>
      effectiveRepoConfigFixture({ actions: { items: [last], defaultActionId: "last" } }),
    workspaceGetSettingsSnapshot: async () =>
      createSettingsSnapshotFixture({ workspaces: { repo: workspace } }),
  } satisfies Partial<HostClient>;
};

const renderKeptValues = (
  client: Partial<HostClient> = {},
  checkouts = testWorkspaceRecordCheckouts(),
  changes: Partial<RepoSharedSettingsReview> = {},
) => {
  const shared = keptAction("shared");
  const items = ["setup", "test", "lint"].map(keptAction);
  const review = settingsReview(
    { version: 1, actions: [shared] },
    {
      local: {
        actions: items.map((action, position) => ({ position, action })),
        defaultActionId: "setup",
        beforeWorktreeRemoval: ["make clean"],
        worktreeCopyPaths: [],
      },
      sources: [
        { name: "actions", entry: "shared", source: "shared" },
        ...items.map(({ id }) => ({
          name: "actions" as const,
          entry: id,
          source: "local" as const,
        })),
        { name: "beforeWorktreeRemoval", source: "local" },
        { name: "worktreeCopyPaths", source: "default" },
      ],
      ...changes,
    },
  );
  review.effective.actions = { items: [shared, ...items], defaultActionId: "setup" };
  review.effective.hooks.beforeWorktreeRemoval = ["make clean"];
  const save = mock<HostClient["workspaceSaveSettingsSnapshot"]>(async () => ({
    type: "saved",
    shared: "saved",
    preferences: "unchanged",
    workspaces: [],
    runtimeApplications: [],
  }));
  const connection = createTestClientConnection({
    client: { ...workspaceReads(), workspaceSaveSettingsSnapshot: save, ...client },
  });
  const view = render(
    <QueryProvider connection={connection}>
      <SettingsCheckoutOverrides
        review={review}
        workspace={{ checkouts }}
        runnerName="Lab"
        disabled={false}
      />
    </QueryProvider>,
  );
  const press = async (name: string) => {
    const button = screen.getByRole("button", { name });
    await waitFor(() => expect(button.closest("[aria-busy=true]")).toBeNull());
    fireEvent.click(button);
  };
  return {
    save,
    press,
    dispose: async () => {
      view.unmount();
      await connection.dispose();
    },
  };
};

test("deletes and moves the values that an upgrade kept", async () => {
  const { save, press, dispose } = renderKeptValues();
  const saved = () => save.mock.calls.at(-1)?.[0].workspaces?.repo;
  try {
    expect(screen.queryByRole("button", { name: "Delete shared" })).toBeNull();
    expect(screen.queryByRole("button", { name: "Move shared down" })).toBeNull();
    expect(screen.getByRole("button", { name: "Move setup up" })).toHaveProperty("disabled", true);
    expect(screen.getByRole("button", { name: "Move lint down" })).toHaveProperty("disabled", true);

    await press("Delete setup");
    await waitFor(() => expect(save).toHaveBeenCalledTimes(1));
    expect(saved()?.checkout?.overrides).toEqual({ local: { actions: ["test", "lint"] } });

    await press("Move lint up");
    await waitFor(() => expect(save).toHaveBeenCalledTimes(2));
    expect(saved()?.checkout?.overrides).toEqual({ local: { actions: ["setup", "lint", "test"] } });

    expect(screen.queryByRole("button", { name: "Delete Files to copy to worktrees" })).toBeNull();
    await press("Delete Before worktree removal");
    await waitFor(() => expect(save).toHaveBeenCalledTimes(3));
    expect(saved()?.checkout?.overrides).toEqual({
      local: { beforeWorktreeRemoval: { type: "clear" } },
    });
  } finally {
    await dispose();
  }
});

test("moves an action of one runner to the workspace before it becomes the default", async () => {
  const { save, press, dispose } = renderKeptValues({}, testTwoRunnerWorkspace().checkouts);
  const saved = () => save.mock.calls.map(([snapshot]) => snapshot.workspaces?.repo);
  try {
    await screen.findByRole("button", { name: "Use lint on all runners" });
    // Each runner that trusts the file has its actions.
    expect(screen.queryByRole("button", { name: "Use shared on all runners" })).toBeNull();

    await press("Use setup on all runners");
    await waitFor(() => expect(save).toHaveBeenCalledTimes(2));
    expect(saved()).toEqual([
      // "setup" was the default of this runner, so it stays the default.
      { actions: { items: [last, keptAction("setup")], defaultActionId: "setup" } },
      {
        checkout: {
          runnerId: TEST_RUNNER_ID,
          expectedRepoPath: "/repo",
          overrides: { local: { actions: ["test", "lint"] } },
        },
      },
    ]);

    await press("Set lint as default");
    await waitFor(() => expect(save).toHaveBeenCalledTimes(4));
    expect(saved()[2]?.actions).toEqual({
      items: [last, keptAction("lint")],
      defaultActionId: "lint",
    });
  } finally {
    await dispose();
  }
});

test("the default of a single runner also moves to the workspace, for a runner that comes later", async () => {
  const { save, press, dispose } = renderKeptValues();
  try {
    await waitFor(() =>
      expect(screen.getByRole("button", { name: "Set lint as default" })).toHaveProperty(
        "disabled",
        false,
      ),
    );
    // No other runner can get the action, so only the default needs the move.
    expect(screen.queryByRole("button", { name: "Use lint on all runners" })).toBeNull();
    await press("Set lint as default");
    await waitFor(() => expect(save).toHaveBeenCalledTimes(2));
    expect(save.mock.calls[0]?.[0].workspaces?.repo).toEqual({
      actions: { items: [last, keptAction("lint")], defaultActionId: "lint" },
    });
  } finally {
    await dispose();
  }
});

test("a customized action of the shared file stays on its runner while the file waits for trust", async () => {
  const { save, press, dispose } = renderKeptValues({}, testTwoRunnerWorkspace().checkouts, {
    trust: "commands_changed",
    overrides: { actions: [keptAction("shared")] },
  });
  try {
    await screen.findByRole("button", { name: "Use lint on all runners" });
    expect(screen.queryByRole("button", { name: "Use shared on all runners" })).toBeNull();
    await press("Set shared as default");
    await waitFor(() => expect(save).toHaveBeenCalledTimes(1));
    // Only the default changes, so the runner keeps its version of the action.
    expect(save.mock.calls[0]?.[0].workspaces?.repo).toEqual({ defaultActionId: "shared" });
  } finally {
    await dispose();
  }
});

test("a failed move keeps the action on the runner and tells what to do", async () => {
  const save = mock<HostClient["workspaceSaveSettingsSnapshot"]>();
  const { press, dispose } = renderKeptValues(
    { workspaceSaveSettingsSnapshot: save },
    testTwoRunnerWorkspace().checkouts,
  );
  try {
    await screen.findByRole("button", { name: "Use lint on all runners" });
    save.mockRejectedValueOnce(new Error("The server is busy."));
    await press("Use lint on all runners");
    expect((await screen.findByRole("alert")).textContent).toBe("The server is busy.");
    // The workspace did not get the action, so the runner must not lose it.
    expect(save).toHaveBeenCalledTimes(1);

    save.mockResolvedValueOnce(savedSettingsResult());
    save.mockRejectedValueOnce(new Error("The runner is offline."));
    await press("Use lint on all runners");
    await waitFor(() =>
      expect(screen.getByRole("alert").textContent).toBe(
        'The workspace has "lint" now, but this runner also keeps its own copy. Delete or reset the copy. The runner is offline.',
      ),
    );
    expect(save).toHaveBeenCalledTimes(3);
  } finally {
    await dispose();
  }
});

test("saves a kept action in the shared file and shows why a save failed", async () => {
  const share = mock<HostClient["workspaceSaveSharedRepoSettings"]>(async () => ({
    path: "/repo/.openducktor.json",
    revision: "file-2",
  }));
  const { press, dispose } = renderKeptValues({
    workspaceSaveSharedRepoSettings: share,
    workspaceGetSharedRepoSettings: async () => settingsReview({ version: 1 }),
  });
  try {
    await press("Save test in repository");
    await waitFor(() => expect(share).toHaveBeenCalledTimes(1));
    expect(share.mock.calls[0]?.[0]).toMatchObject({
      expectedRevision: "file-1",
      file: { version: 1, actions: [keptAction("shared"), keptAction("test")] },
    });
    share.mockImplementationOnce(async () => {
      throw new Error("The file is read-only.");
    });
    await press("Save lint in repository");
    expect((await screen.findByRole("alert")).textContent).toContain("The file is read-only.");
  } finally {
    await dispose();
  }
});
