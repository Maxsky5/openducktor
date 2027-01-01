import { expect, mock, test } from "bun:test";
import {
  type BranchAutoUpdateSnapshot,
  type BranchUpdateResult,
  checkoutBinding,
  type RunnerSummary,
  type RunnerWorkspaceRef,
} from "@openducktor/contracts";
import {
  TEST_RUNNER_ID,
  testRunnersList,
  testTwoRunnerWorkspace,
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
      name: "Link repository",
      description: "Atlas",
    });
    expect(within(dialog).getByText(runner.displayName)).toBeDefined();
    fireEvent.click(within(dialog).getByRole("button", { name: "Close" }));
    await waitFor(() => expect(dialog.getAttribute("data-state")).toBe("closed"));
    expect(dialog.isConnected).toBe(true);
    await waitFor(() => expect(document.activeElement === link).toBe(true));
    fireEvent.click(link);
    fireEvent.click(await screen.findByRole("radio", { name: "Clone" }));
    fireEvent.click(await screen.findByRole("button", { name: "Set up Git provider" }));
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

test("shows the automatic branch update of each repository on the selected computer only", async () => {
  const { list, remote, checkouts } = testTwoRunnerWorkspace();
  const checkedAt = "2027-01-01T10:00:00.000Z";
  const results = new Map<string, BranchAutoUpdateSnapshot["checkouts"]>([
    [
      "atlas",
      [
        {
          runnerId: TEST_RUNNER_ID,
          result: {
            outcome: "failed",
            branch: "main",
            message: "Git could not fetch origin.",
            details: "git fetch origin failed\nfatal: no access",
            checkedAt,
          },
        },
        { runnerId: remote.runnerId, result: { outcome: "up_to_date", branch: "main", checkedAt } },
      ],
    ],
    ["journal", [{ runnerId: TEST_RUNNER_ID, result: null }]],
    ["off", []],
  ]);
  const workspaces = [...results.keys()].map((workspaceId) =>
    createWorkspaceRecordFixture({ workspaceId, workspaceName: workspaceId, checkouts }),
  );
  const connection = createTestClientConnection({
    client: {
      runnersList: async () => list,
      runnerTokenList: async () => [],
      workspaceGetSettingsSnapshot: async () => createSettingsSnapshotFixture(),
      branchAutoUpdateStatusGet: async ({ workspaceId }) => ({
        workspaceId,
        checkouts: results.get(workspaceId)!,
      }),
    },
  });
  const view = render(
    <QueryProvider connection={connection}>
      <SettingsRunnersSection
        repositories={{ workspaces, saving: false, onConfigureGit: mock() }}
      />
    </QueryProvider>,
  );
  try {
    await screen.findByText("main could not be updated");
    const rows = () =>
      within(screen.getByRole("list"))
        .getAllByRole("listitem")
        .map((row) => row.textContent);
    expect(rows()[0]).toContain("Git could not fetch origin.");
    expect(rows()[0]).toContain("fatal: no access");
    expect(rows()[1]).toContain("Checking for new commits…");
    expect(rows()[2]).not.toMatch(/main|Checking/);

    screen.getByRole("button", {
      name: /Online, a branch update needs attention/,
      current: true,
    });
    fireEvent.click(screen.getByRole("button", { name: /Studio Online$/ }));
    expect(rows()[0]).toContain("main is up to date");
    expect(rows()[0]).not.toContain("could not be updated");
  } finally {
    view.unmount();
    await connection.dispose();
  }
});

test("tries a failed branch update again and tells when the problem stays", async () => {
  const { runners } = testRunnersList();
  const problem = {
    outcome: "not_updated" as const,
    branch: "main",
    message: "The repository folder has uncommitted changes.",
    checkedAt: "2027-01-01T10:00:00.000Z",
  };
  const replies = [problem, { outcome: "up_to_date" as const, branch: "main", checkedAt: "later" }];
  const snapshot = (result: BranchUpdateResult | null) => ({
    workspaceId: "repo",
    checkouts: [{ runnerId: TEST_RUNNER_ID, result }],
  });
  const run = mock(async (_checkout: RunnerWorkspaceRef) => snapshot(replies.shift() ?? null));
  const connection = createTestClientConnection({
    client: {
      branchAutoUpdateStatusGet: async () => snapshot(problem),
      branchAutoUpdateRun: run,
    },
  });
  const workspace = createWorkspaceRecordFixture({
    workspaceId: "repo",
    workspaceName: "Atlas",
    checkouts: [checkoutBinding(testWorkspaceRecordCheckout("/repo"))],
  });
  const view = render(
    <QueryProvider connection={connection}>
      <RunnerRepositories
        runner={runners[0]!}
        settings={{ workspaces: [workspace], saving: false, onConfigureGit: mock() }}
      />
    </QueryProvider>,
  );
  try {
    fireEvent.click(await screen.findByRole("button", { name: "Try again" }));
    await screen.findByText("Checked again. The problem is still there.");
    expect(run).toHaveBeenCalledWith({ workspaceId: "repo", runnerId: TEST_RUNNER_ID });

    fireEvent.click(screen.getByRole("button", { name: "Try again" }));
    await screen.findByText("main is up to date");
    expect(screen.queryByRole("button", { name: "Try again" })).toBeNull();
  } finally {
    view.unmount();
    await connection.dispose();
  }
});
