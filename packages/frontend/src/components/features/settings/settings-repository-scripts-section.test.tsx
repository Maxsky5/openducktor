import { describe, expect, mock, test } from "bun:test";
import { checkoutBinding, type RepoAction, type SettingsRepoConfig } from "@openducktor/contracts";
import {
  TEST_RUNNER_ID,
  testRunnersList,
  testWorkspaceRecordCheckout,
} from "@openducktor/frontend-core/test-support/runner-fixture";
import { createTestClientConnection } from "@openducktor/frontend-core/test-support/test-client-connection";
import { fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { createElement, useState } from "react";
import { QueryProvider } from "@/test-utils/query-provider";
import { createWorkspaceRecordFixture } from "@/test-utils/shared-test-fixtures";
import { RepositorySharingScope } from "./repository-sharing/repository-sharing-scope";
import { settingsReview } from "./repository-sharing/repository-sharing-test-harness";
import type { SettingsContentFocusRequest } from "./settings-deep-link";
import { RepositoryScriptsSection } from "./settings-repository-scripts-section";

const createRepoConfig = (overrides: Partial<SettingsRepoConfig> = {}): SettingsRepoConfig => ({
  workspaceId: "repo",
  workspaceName: "Repo",
  environment: {},
  checkouts: [{ runnerId: TEST_RUNNER_ID, checkout: { repoPath: "/repo" } }],
  branchPrefix: "odt",
  defaultTargetBranch: { remote: "origin", branch: "main" },
  git: {},
  hooks: { beforeWorktreeRemoval: [] },
  actions: { items: [], defaultActionId: null },
  worktreeCopyPaths: [],
  promptOverrides: {},
  promptAppends: {},
  agentDefaults: {},
  ...overrides,
});

const createAction = (overrides: Partial<RepoAction> & Pick<RepoAction, "id" | "name">) => ({
  icon: "play" as const,
  command: "bun run dev",
  runOnWorktreeCreate: false,
  waitBeforeAgentStart: false,
  ...overrides,
});

const renderStatefulSection = (initialRepoConfig: SettingsRepoConfig) => {
  let latestRepoConfig = initialRepoConfig;

  const Wrapper = () => {
    const [selectedRepoConfig, setSelectedRepoConfig] = useState(initialRepoConfig);
    latestRepoConfig = selectedRepoConfig;
    return createElement(RepositoryScriptsSection, {
      selectedRepoConfig,
      loadingState: { isLoadingSettings: false, isSaving: false },
      onUpdateSelectedRepoConfig: (
        updater: (current: SettingsRepoConfig) => SettingsRepoConfig,
      ) => {
        setSelectedRepoConfig((current) => updater(current));
      },
    });
  };

  const rendered = render(createElement(Wrapper));
  return { rendered, getLatestRepoConfig: () => latestRepoConfig };
};

const getActionDialog = (name: "Add action" | "Edit action") =>
  within(screen.getByRole("dialog", { name }));

const waitForDialogToClose = async (): Promise<void> => {
  await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull(), { timeout: 500 });
};

describe("RepositoryScriptsSection", () => {
  test("keeps the before worktree removal script and copied files and edits them as draft lines", () => {
    const { rendered, getLatestRepoConfig } = renderStatefulSection(createRepoConfig());

    try {
      expect(screen.getByRole("heading", { name: "Actions" })).toBeTruthy();
      expect(screen.queryByText("Worktree setup script (one command per line)")).toBeNull();

      fireEvent.change(
        screen.getByLabelText("Before worktree removal script (one command per line)"),
        {
          target: { value: "bun run clean\n" },
        },
      );
      fireEvent.change(screen.getByLabelText("Files copied to worktrees (one path per line)"), {
        target: { value: ".env\n" },
      });

      expect(getLatestRepoConfig().hooks.beforeWorktreeRemoval).toEqual(["bun run clean", ""]);
      expect(getLatestRepoConfig().worktreeCopyPaths).toEqual([".env", ""]);
    } finally {
      rendered.unmount();
    }
  });

  test("names each invalid copied path under its field, and blank lines are no paths", () => {
    const { rendered } = renderStatefulSection(createRepoConfig());
    try {
      const field = screen.getByLabelText("Files copied to worktrees (one path per line)");
      fireEvent.change(field, { target: { value: ".env\n\n../evil\n.git/config" } });
      expect(field.getAttribute("aria-invalid")).toBe("true");
      const errors = screen.getByRole("list");
      expect(field.getAttribute("aria-describedby")).toBe(errors.id);
      expect(
        within(errors)
          .getAllByRole("listitem")
          .map(({ textContent }) => textContent),
      ).toEqual([
        "../evil: Use a path inside the repository. Remove the .. segments.",
        ".git/config: Git metadata cannot be copied. Remove the .git path.",
      ]);
      fireEvent.change(field, { target: { value: ".env\n" } });
      expect(field.getAttribute("aria-invalid")).toBe("false");
      expect(screen.queryByRole("list")).toBeNull();
    } finally {
      rendered.unmount();
    }
  });

  test("adds the first action from the empty state, and the first action is the default", async () => {
    const { rendered, getLatestRepoConfig } = renderStatefulSection(createRepoConfig());

    try {
      expect(screen.getByText("No workspace actions yet.")).toBeTruthy();
      fireEvent.click(screen.getByRole("button", { name: "Add action" }));

      const dialog = getActionDialog("Add action");
      fireEvent.click(dialog.getByRole("button", { name: "Icon: Play" }));
      fireEvent.click(screen.getByRole("button", { name: "Build" }));
      expect(dialog.getByRole("button", { name: "Icon: Build" })).toBeTruthy();
      fireEvent.change(dialog.getByLabelText("Name"), { target: { value: "  Build  " } });
      fireEvent.change(dialog.getByLabelText("Command"), {
        target: { value: "  bun install\nbun run build \n" },
      });
      fireEvent.click(dialog.getByRole("button", { name: "Save action" }));
      await waitForDialogToClose();

      const { actions } = getLatestRepoConfig();
      expect(actions.items).toEqual([
        {
          id: expect.any(String),
          icon: "build",
          name: "Build",
          command: "bun install\nbun run build",
          runOnWorktreeCreate: false,
          waitBeforeAgentStart: false,
        },
      ]);
      // The first action is the default without a choice, so the add does not change the choice.
      expect(actions.defaultActionId).toBeNull();
      expect(screen.queryByText("No workspace actions yet.")).toBeNull();
      expect(screen.getByText("Default")).toBeTruthy();

      fireEvent.click(screen.getByRole("button", { name: "Add action" }));
      const secondDialog = getActionDialog("Add action");
      fireEvent.change(secondDialog.getByLabelText("Name"), { target: { value: "Lint" } });
      fireEvent.change(secondDialog.getByLabelText("Command"), {
        target: { value: "bun run lint" },
      });
      fireEvent.click(secondDialog.getByRole("button", { name: "Save action" }));
      await waitForDialogToClose();

      const updated = getLatestRepoConfig().actions;
      expect(updated.items.map(({ name }) => name)).toEqual(["Build", "Lint"]);
      expect(updated.items[1]).toMatchObject({ id: expect.any(String) });
      expect(updated.items[1]?.id).not.toBe(actions.items[0]?.id);
      expect(updated.defaultActionId).toBe(actions.defaultActionId);
    } finally {
      rendered.unmount();
    }
  });

  test("keeps the dialog open and shows field errors when the name or command is blank", () => {
    const { rendered, getLatestRepoConfig } = renderStatefulSection(createRepoConfig());

    try {
      fireEvent.click(screen.getByRole("button", { name: "Add action" }));
      const dialog = getActionDialog("Add action");
      fireEvent.change(dialog.getByLabelText("Name"), { target: { value: "   " } });
      fireEvent.click(dialog.getByRole("button", { name: "Save action" }));

      expect(screen.getByRole("dialog", { name: "Add action" })).toBeTruthy();
      expect(dialog.getByText("Enter an action name.")).toBeTruthy();
      expect(dialog.getByText("Enter a command.")).toBeTruthy();
      expect(dialog.getByLabelText("Name").getAttribute("aria-invalid")).toBe("true");
      expect(dialog.getByLabelText("Command").getAttribute("aria-invalid")).toBe("true");
      expect(getLatestRepoConfig().actions.items).toEqual([]);

      fireEvent.change(dialog.getByLabelText("Name"), { target: { value: "Test" } });

      expect(dialog.queryByText("Enter an action name.")).toBeNull();
      expect(dialog.getByLabelText("Name").getAttribute("aria-invalid")).toBeNull();
      expect(dialog.getByText("Enter a command.")).toBeTruthy();

      fireEvent.change(dialog.getByLabelText("Command"), {
        target: { value: "# later\n" },
      });
      fireEvent.click(dialog.getByRole("button", { name: "Save action" }));
      expect(
        dialog.getByText("Add a command line. Lines that start with # are comments."),
      ).toBeTruthy();
      expect(getLatestRepoConfig().actions.items).toEqual([]);
    } finally {
      rendered.unmount();
    }
  });

  test("enables the wait toggle only while the action runs on worktree creation", () => {
    const { rendered } = renderStatefulSection(createRepoConfig());

    try {
      fireEvent.click(screen.getByRole("button", { name: "Add action" }));
      const dialog = getActionDialog("Add action");
      const runOnWorktreeCreate = dialog.getByRole("switch", {
        name: "Run automatically on worktree creation",
      });
      const waitBeforeAgentStart = dialog.getByRole("switch", {
        name: "Wait for it to finish before the agent starts",
      });

      expect(runOnWorktreeCreate.getAttribute("aria-checked")).toBe("false");
      expect(waitBeforeAgentStart.hasAttribute("disabled")).toBe(true);

      fireEvent.click(runOnWorktreeCreate);
      expect(waitBeforeAgentStart.hasAttribute("disabled")).toBe(false);
      fireEvent.click(waitBeforeAgentStart);
      expect(waitBeforeAgentStart.getAttribute("aria-checked")).toBe("true");

      fireEvent.click(runOnWorktreeCreate);
      expect(waitBeforeAgentStart.getAttribute("aria-checked")).toBe("false");
      expect(waitBeforeAgentStart.hasAttribute("disabled")).toBe(true);
    } finally {
      rendered.unmount();
    }
  });

  test("shows each action with its labels and changes the default, order, and list", async () => {
    const { rendered, getLatestRepoConfig } = renderStatefulSection(
      createRepoConfig({
        actions: {
          items: [
            createAction({ id: "dev", name: "Dev", command: "bun install\nbun run dev" }),
            createAction({
              id: "setup",
              name: "Setup",
              icon: "configure",
              command: "bun install",
              runOnWorktreeCreate: true,
              waitBeforeAgentStart: true,
            }),
            createAction({ id: "lint", name: "Lint", icon: "lint", command: "bun run lint" }),
          ],
          defaultActionId: "dev",
        },
      }),
    );
    const itemIds = (): string[] => getLatestRepoConfig().actions.items.map(({ id }) => id);

    try {
      const rows = within(screen.getByRole("list", { name: "Actions" })).getAllByRole("listitem");
      const [devRow, setupRow] = rows;
      if (!devRow || !setupRow) {
        throw new Error("Expected action rows");
      }
      expect(within(devRow).getByText("Default")).toBeTruthy();
      expect(within(devRow).getByText("bun install")).toBeTruthy();
      expect(within(devRow).queryByText("bun run dev")).toBeNull();
      expect(within(devRow).queryByRole("button", { name: "Set Dev as default" })).toBeNull();
      expect(within(setupRow).getByText("Runs on worktree creation")).toBeTruthy();
      expect(within(setupRow).getByText("Agent waits")).toBeTruthy();
      expect(within(setupRow).queryByText("Default")).toBeNull();
      expect(screen.getByRole("button", { name: "Move Dev up" }).hasAttribute("disabled")).toBe(
        true,
      );
      expect(screen.getByRole("button", { name: "Move Lint down" }).hasAttribute("disabled")).toBe(
        true,
      );

      fireEvent.click(screen.getByRole("button", { name: "Set Lint as default" }));
      expect(getLatestRepoConfig().actions.defaultActionId).toBe("lint");

      fireEvent.click(screen.getByRole("button", { name: "Move Lint up" }));
      expect(itemIds()).toEqual(["dev", "lint", "setup"]);
      fireEvent.click(screen.getByRole("button", { name: "Move Dev down" }));
      expect(itemIds()).toEqual(["lint", "dev", "setup"]);

      fireEvent.click(screen.getByRole("button", { name: "Add action" }));
      const dialog = getActionDialog("Add action");
      fireEvent.change(dialog.getByLabelText("Name"), { target: { value: "Test" } });
      fireEvent.change(dialog.getByLabelText("Command"), { target: { value: "bun test" } });
      fireEvent.click(dialog.getByRole("button", { name: "Save action" }));
      await waitForDialogToClose();
      expect(getLatestRepoConfig().actions.defaultActionId).toBe("lint");
      fireEvent.click(screen.getByRole("button", { name: "Delete Test" }));

      fireEvent.click(screen.getByRole("button", { name: "Delete Lint" }));
      expect(itemIds()).toEqual(["dev", "setup"]);
      expect(getLatestRepoConfig().actions.defaultActionId).toBeNull();
      expect(screen.getByText("Default").closest("li")?.textContent).toContain("Dev");

      fireEvent.click(screen.getByRole("button", { name: "Delete Setup" }));
      expect(itemIds()).toEqual(["dev"]);

      fireEvent.click(screen.getByRole("button", { name: "Delete Dev" }));
      expect(getLatestRepoConfig().actions).toEqual({ items: [], defaultActionId: null });
      expect(screen.getByText("No workspace actions yet.")).toBeTruthy();
    } finally {
      rendered.unmount();
    }
  });

  test("edits an action in place and keeps its id", async () => {
    const { rendered, getLatestRepoConfig } = renderStatefulSection(
      createRepoConfig({
        actions: {
          items: [
            createAction({ id: "dev", name: "Dev" }),
            createAction({ id: "test", name: "Test", icon: "test", command: "bun test" }),
          ],
          defaultActionId: "dev",
        },
      }),
    );

    try {
      fireEvent.click(screen.getByRole("button", { name: "Edit Test" }));
      const dialog = getActionDialog("Edit action");
      expect(dialog.getByLabelText<HTMLInputElement>("Name").value).toBe("Test");
      expect(dialog.getByLabelText<HTMLTextAreaElement>("Command").value).toBe("bun test");
      expect(dialog.getByRole("button", { name: "Icon: Test" })).toBeTruthy();

      fireEvent.change(dialog.getByLabelText("Name"), { target: { value: "Unit tests" } });
      fireEvent.change(dialog.getByLabelText("Command"), {
        target: { value: "bun test --watch" },
      });
      fireEvent.click(
        dialog.getByRole("switch", { name: "Run automatically on worktree creation" }),
      );
      fireEvent.click(
        dialog.getByRole("switch", { name: "Wait for it to finish before the agent starts" }),
      );
      fireEvent.click(dialog.getByRole("button", { name: "Save action" }));
      await waitForDialogToClose();

      expect(getLatestRepoConfig().actions).toEqual({
        items: [
          createAction({ id: "dev", name: "Dev" }),
          createAction({
            id: "test",
            name: "Unit tests",
            icon: "test",
            command: "bun test --watch",
            runOnWorktreeCreate: true,
            waitBeforeAgentStart: true,
          }),
        ],
        defaultActionId: "dev",
      });
    } finally {
      rendered.unmount();
    }
  });

  test("discards dialog edits when the user cancels", async () => {
    const initialRepoConfig = createRepoConfig({
      actions: { items: [createAction({ id: "dev", name: "Dev" })], defaultActionId: "dev" },
    });
    const { rendered, getLatestRepoConfig } = renderStatefulSection(initialRepoConfig);

    try {
      fireEvent.click(screen.getByRole("button", { name: "Edit Dev" }));
      const dialog = getActionDialog("Edit action");
      fireEvent.change(dialog.getByLabelText("Name"), { target: { value: "Renamed" } });
      fireEvent.click(dialog.getByRole("button", { name: "Cancel" }));
      await waitForDialogToClose();

      expect(getLatestRepoConfig()).toBe(initialRepoConfig);
    } finally {
      rendered.unmount();
    }
  });

  test("disables the full section while saving", () => {
    const rendered = render(
      createElement(RepositoryScriptsSection, {
        selectedRepoConfig: createRepoConfig({
          actions: { items: [createAction({ id: "dev", name: "Dev" })], defaultActionId: "dev" },
        }),
        loadingState: { isLoadingSettings: false, isSaving: true },
        onUpdateSelectedRepoConfig: () => {},
      }),
    );

    try {
      for (const name of ["Add action", "Edit Dev", "Delete Dev"]) {
        expect(screen.getByRole("button", { name }).hasAttribute("disabled")).toBe(true);
      }
      expect(
        screen.getByLabelText<HTMLTextAreaElement>(
          "Before worktree removal script (one command per line)",
        ).disabled,
      ).toBe(true);
    } finally {
      rendered.unmount();
    }
  });

  test("handles one semantic focus request exactly once", () => {
    const scrollIntoView = mock(() => {});
    const onFocusRequestHandled = mock(() => {});
    const focusRequest: SettingsContentFocusRequest = { kind: "repository-actions" };
    const props = {
      selectedRepoConfig: createRepoConfig(),
      loadingState: { isLoadingSettings: false, isSaving: false },
      onFocusRequestHandled,
      onUpdateSelectedRepoConfig: () => {},
    };
    const rendered = render(
      createElement(RepositoryScriptsSection, {
        ...props,
        focusRequest: null,
      }),
    );
    const actionsAnchor = rendered.container.querySelector("#repository-actions");
    if (!(actionsAnchor instanceof HTMLElement)) {
      throw new Error("Expected actions list anchor");
    }
    actionsAnchor.scrollIntoView = scrollIntoView;

    rendered.rerender(
      createElement(RepositoryScriptsSection, {
        ...props,
        focusRequest,
      }),
    );

    expect(scrollIntoView).toHaveBeenCalledTimes(1);
    expect(onFocusRequestHandled).toHaveBeenCalledWith(focusRequest);
    rendered.rerender(
      createElement(RepositoryScriptsSection, {
        ...props,
        focusRequest,
      }),
    );
    expect(scrollIntoView).toHaveBeenCalledTimes(1);
    rendered.unmount();
  });
});

test("names the values that only the runner has and opens them", async () => {
  const runner = testRunnersList().runners[0]!;
  const workspace = createWorkspaceRecordFixture({
    workspaceId: "repo",
    workspaceName: "Atlas",
    checkouts: [checkoutBinding(testWorkspaceRecordCheckout("/repo"))],
  });
  const kept = createAction({ id: "kept", name: "Kept" });
  const marked = createAction({ id: "marked", name: "Marked" });
  const review = settingsReview(
    { version: 1 },
    {
      local: { actions: [{ position: 0, action: kept }], beforeWorktreeRemoval: ["a", "b"] },
      sources: [
        { name: "actions", entry: "kept", source: "local" },
        { name: "actions", entry: "marked", source: "server" },
        { name: "beforeWorktreeRemoval", source: "local" },
        { name: "worktreeCopyPaths", source: "default" },
      ],
    },
  );
  review.effective.actions = { items: [kept, marked], defaultActionId: "kept" };
  review.effective.hooks.beforeWorktreeRemoval = ["a", "b"];
  const connection = createTestClientConnection({
    client: { workspaceGetSharedRepoSettings: async () => review },
  });
  const scope = { workspaceId: "repo", runnerId: runner.runnerId, repoPath: "/repo" };
  const view = render(
    <QueryProvider connection={connection}>
      <RepositorySharingScope
        sharing={{
          scope,
          workspaceName: "Atlas",
          review,
          readError: null,
          retry: () => undefined,
          setting: () => null,
        }}
        disabled={false}
        getCatalogForRuntime={() => null}
      >
        <RepositoryScriptsSection
          selectedRepoConfig={createRepoConfig({
            actions: { items: [marked], defaultActionId: null },
          })}
          repositoryRunner={{ runner, workspace, disabled: false }}
          loadingState={{ isLoadingSettings: false, isSaving: false }}
          onUpdateSelectedRepoConfig={() => undefined}
        />
      </RepositorySharingScope>
    </QueryProvider>,
  );
  try {
    expect(screen.getByText("1 action, 2 removal commands for this runner only.")).toBeTruthy();
    // The default is the kept action, so no action of this list is the default.
    expect(screen.queryByText("Default")).toBeNull();
    expect(screen.getByRole("button", { name: "Set Marked as default" })).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Configure Atlas" }));
    const dialog = within(screen.getByRole("dialog", { name: "Atlas" }));
    expect(await dialog.findByRole("button", { name: "Delete Kept" })).toBeTruthy();
  } finally {
    view.unmount();
    await connection.dispose();
  }
});
