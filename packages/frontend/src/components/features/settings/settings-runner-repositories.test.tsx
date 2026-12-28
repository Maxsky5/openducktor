import { expect, mock, test } from "bun:test";
import { checkoutBinding, type RunnerSummary } from "@openducktor/contracts";
import {
  testRunnersList,
  testWorkspaceRecordCheckout,
} from "@openducktor/frontend-core/test-support/runner-fixture";
import { effectiveRepoConfigFixture } from "@openducktor/frontend-core/test-support/repo-config-fixture";
import { createTestClientConnection } from "@openducktor/frontend-core/test-support/test-client-connection";
import { fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { mockDialogExitMotion } from "@/test-utils/dialog-exit-motion";
import { QueryProvider } from "@/test-utils/query-provider";
import {
  createSettingsSnapshotFixture,
  createWorkspaceRecordFixture,
} from "@/test-utils/shared-test-fixtures";
import { settingsReview } from "./repository-sharing/repository-sharing-test-harness";
import { SettingsRunnersSection } from "./settings-runners-section";
import { SettingsRunnerFavorites } from "./settings-runner-favorites";
import { RunnerRepositories } from "./settings-runner-repositories";

test("browses a computer without switching the workspace runner and only loads settings for the requested folder", async () => {
  const list = testRunnersList();
  const first = list.runners[0]!;
  const runnerId = crypto.randomUUID();
  const offline = crypto.randomUUID();
  list.runners.push(
    { ...first, kind: "remote", runnerId, displayName: "Studio" },
    {
      ...first,
      kind: "remote",
      runnerId: offline,
      displayName: "Laptop",
      status: "offline",
      instanceId: null,
    },
  );
  const workspace = createWorkspaceRecordFixture({
    workspaceId: "repo",
    workspaceName: "Atlas",
    checkouts: [
      checkoutBinding(testWorkspaceRecordCheckout("/repo")),
      checkoutBinding({ ...testWorkspaceRecordCheckout("/repo"), runnerId }),
      { runnerId: offline, checkout: null },
    ],
  });
  const review = mock(async () =>
    settingsReview(
      { version: 1 },
      { runnerId, trust: "untrusted", settings: { state: "missing", revision: "absent" } },
    ),
  );
  const connection = createTestClientConnection({
    client: {
      runnersList: async () => list,
      runnerTokenList: async () => [],
      workspaceGetSettingsSnapshot: async () => createSettingsSnapshotFixture(),
      workspaceGetSharedRepoSettings: review,
    },
  });
  const onConfigureGit = mock();
  connection.runnerSelection.select(workspace.workspaceId, first.runnerId);
  const view = render(
    <QueryProvider connection={connection}>
      <SettingsRunnersSection
        repositories={{ workspaces: [workspace], saving: false, onConfigureGit }}
      />
    </QueryProvider>,
  );
  try {
    fireEvent.click(await screen.findByRole("button", { name: /Laptop Offline/ }));
    expect(screen.getByRole("button", { name: /Atlas/ })).toHaveProperty("disabled", true);
    expect(screen.getByRole("button", { name: /Laptop Offline/, current: true })).toBeDefined();
    fireEvent.click(screen.getByRole("button", { name: /Studio Online/ }));
    expect(review).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole("button", { name: /Atlas/ }));
    expect(screen.getByRole("dialog", { name: "Atlas" })).toBeDefined();
    await screen.findByRole("heading", { name: "Repository actions" });
    expect(review).toHaveBeenCalledWith({ runnerId, workspaceId: workspace.workspaceId });
    expect(connection.runnerSelection.chosen(list, workspace)).toBe(first.runnerId);
    expect(onConfigureGit).not.toHaveBeenCalled();
  } finally {
    view.unmount();
    await connection.dispose();
  }
});

test("opens the shared link dialog for this computer from a repository without a folder", async () => {
  const restoreMotion = mockDialogExitMotion();
  const runner = testRunnersList().runners[0]!;
  const workspace = createWorkspaceRecordFixture({
    workspaceId: "repo",
    workspaceName: "Atlas",
    checkouts: [],
  });
  const onConfigureGit = mock();
  const connection = createTestClientConnection({
    client: {
      runnersList: async () => testRunnersList(),
      workspaceGetRepoConfig: async () => effectiveRepoConfigFixture({ workspaceId: "repo" }),
    },
  });
  const ui = (machine: RunnerSummary) => (
    <QueryProvider connection={connection}>
      <RunnerRepositories
        runner={machine}
        settings={{ workspaces: [workspace], saving: false, onConfigureGit }}
      />
    </QueryProvider>
  );
  const view = render(ui({ ...runner, status: "offline", instanceId: null }));
  try {
    const link = screen.getByRole<HTMLButtonElement>("button", { name: "Link repository Atlas" });
    expect(link.disabled).toBe(true);
    view.rerender(ui(runner));
    link.focus();
    fireEvent.click(link);
    const dialog = screen.getByRole("dialog", {
      name: "Link another runner",
      description: "Atlas",
    });
    expect(within(dialog).getByText(runner.displayName)).toBeDefined();
    fireEvent.click(within(dialog).getByRole("button", { name: "Close" }));
    await waitFor(() => expect(dialog.getAttribute("data-state")).toBe("closed"));
    expect(dialog.isConnected).toBe(true);
    await waitFor(() => expect(document.activeElement === link).toBe(true));
    fireEvent.click(link);
    fireEvent.click(await screen.findByRole("radio", { name: "Clone" }));
    fireEvent.click(await screen.findByRole("button", { name: "Set up Git to clone" }));
    expect(onConfigureGit).toHaveBeenCalledWith("repo");
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
  } finally {
    view.unmount();
    restoreMotion();
    await connection.dispose();
  }
});

test("removes a saved star on the offline runner without a checkout or model catalog", async () => {
  const local = testRunnersList().runners[0]!;
  const runner = {
    ...local,
    kind: "remote" as const,
    runnerId: crypto.randomUUID(),
    status: "offline" as const,
    instanceId: null,
  };
  const star = {
    runnerId: runner.runnerId,
    runtimeKind: "codex" as const,
    providerId: "codex",
    modelId: "archived-model",
  };
  const localStar = { ...star, runnerId: local.runnerId };
  const first = Promise.withResolvers<(typeof star)[]>();
  const save = mock(async () => [localStar]).mockImplementationOnce(() => first.promise);
  const connection = createTestClientConnection({
    client: {
      workspaceGetSettingsSnapshot: async () =>
        createSettingsSnapshotFixture({ agentModelFavorites: [localStar, star] }),
      workspaceUpdateAgentModelFavorites: save,
    },
  });
  const view = render(
    <QueryProvider connection={connection}>
      <SettingsRunnerFavorites
        runner={runner}
        settings={{ workspaces: [], saving: false, onConfigureGit: mock() }}
      />
    </QueryProvider>,
  );
  try {
    fireEvent.click(await screen.findByRole("button", { name: "Favorite models 1" }));
    fireEvent.click(
      await screen.findByRole("option", { name: "Remove archived-model from favorites" }),
    );
    await waitFor(() => expect(save).toHaveBeenCalledWith({ target: star, favorite: false }));
    first.reject(new Error("Cannot save favorites"));
    await screen.findByText("Cannot save favorites");
    expect(
      screen.getByRole("option", { name: "Remove archived-model from favorites" }),
    ).toBeDefined();
    fireEvent.click(screen.getByRole("button", { name: "Retry" }));
    await waitFor(() => expect(save).toHaveBeenCalledTimes(2));
  } finally {
    view.unmount();
    await connection.dispose();
  }
});

test("keeps a variable draft offline and only resumes it for the original folder", async () => {
  const runner = testRunnersList().runners[0]!;
  const { runnerId } = runner;
  const connection = createTestClientConnection({
    client: {
      workspaceGetSharedRepoSettings: async () => settingsReview({ version: 1 }, { runnerId }),
    },
  });
  const ui = (machine: RunnerSummary, path: string | null) => {
    const workspace = createWorkspaceRecordFixture({
      workspaceId: "repo",
      workspaceName: "Atlas",
      checkouts: [
        path ? checkoutBinding(testWorkspaceRecordCheckout(path)) : { runnerId, checkout: null },
      ],
    });
    return (
      <QueryProvider connection={connection}>
        <RunnerRepositories
          runner={machine}
          settings={{ workspaces: [workspace], saving: false, onConfigureGit: mock() }}
        />
      </QueryProvider>
    );
  };
  const view = render(ui(runner, "/repo"));
  try {
    fireEvent.click(screen.getByRole("button", { name: /Atlas/ }));
    fireEvent.click(await screen.findByRole("button", { name: "Add variable" }));
    fireEvent.change(screen.getByLabelText("Variable name"), { target: { value: "JOBS" } });
    fireEvent.change(screen.getByLabelText("Value"), { target: { value: "6" } });
    const save = screen.getByRole<HTMLButtonElement>("button", { name: "Save variable" });
    expect(save.disabled).toBe(false);
    view.rerender(ui({ ...runner, status: "offline", instanceId: null }, null));
    expect(screen.getByRole("alert").textContent).toContain(runner.displayName);
    expect(save.disabled).toBe(true);
    view.rerender(ui(runner, "/repo"));
    await waitFor(() => expect(save.disabled).toBe(false));
    expect(screen.getByLabelText<HTMLTextAreaElement>("Value").value).toBe("6");
    view.rerender(ui(runner, "/moved"));
    expect(screen.queryByLabelText("Variable name")).toBeNull();
    expect(screen.getByRole("alert").textContent).toContain("folder changed");
  } finally {
    view.unmount();
    await connection.dispose();
  }
});
