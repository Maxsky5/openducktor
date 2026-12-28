import { describe, expect, mock, test } from "bun:test";
import { checkoutBinding, type GitBranch, type SettingsRepoConfig } from "@openducktor/contracts";
import { act, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { createElement } from "react";
import { RepositoryConfigurationSection } from "./settings-repository-configuration-section";
import {
  TEST_RUNNER_ID,
  testRunnersList,
  testWorkspaceRecordCheckout,
} from "@openducktor/frontend-core/test-support/runner-fixture";
import { createWorkspaceRecordFixture } from "@/test-utils/shared-test-fixtures";
import { runnerQueryKeys } from "@openducktor/frontend-core/queries/runners";
import { createTestClientConnection } from "@openducktor/frontend-core/test-support/test-client-connection";
import { QueryProvider } from "@/test-utils/query-provider";
import type { RepositoryRunner } from "./settings-repository-runner";

type RepoConfigUpdater = (current: SettingsRepoConfig) => SettingsRepoConfig;

const renderSection = (overrides: Partial<SettingsRepoConfig> = {}) => {
  const updaters: RepoConfigUpdater[] = [];
  const rendered = render(
    createElement(RepositoryConfigurationSection, {
      selectedRepoConfig: { ...repoConfig, ...overrides },
      selectedWorkspace: null,
      selectedRepoBranches: [] satisfies GitBranch[],
      selectedRepoBranchesError: null,
      loadingState: {
        isLoadingSettings: false,
        isSaving: false,
        isLoadingSelectedRepoBranches: false,
      },
      onRetrySelectedRepoBranchesLoad: () => {},
      onUpdateSelectedRepoConfig: (updater: RepoConfigUpdater) => {
        updaters.push(updater);
      },
    }),
  );
  return { rendered, updaters };
};

const sectionElement = (
  overrides: Partial<SettingsRepoConfig>,
  onUpdateSelectedRepoConfig: (updater: RepoConfigUpdater) => void = () => {},
  iconDataUrl: string | null = null,
) =>
  createElement(RepositoryConfigurationSection, {
    selectedRepoConfig: { ...repoConfig, ...overrides },
    selectedWorkspace: { iconDataUrl },
    selectedRepoBranches: [] satisfies GitBranch[],
    selectedRepoBranchesError: null,
    loadingState: {
      isLoadingSettings: false,
      isSaving: false,
      isLoadingSelectedRepoBranches: false,
    },
    onRetrySelectedRepoBranchesLoad: () => {},
    onUpdateSelectedRepoConfig,
  });

const repoConfig: SettingsRepoConfig = {
  workspaceId: "repo",
  workspaceName: "Repo",
  environment: {},
  checkouts: [{ runnerId: TEST_RUNNER_ID, checkout: { repoPath: "/repo" } }],
  branchPrefix: "odt",
  defaultTargetBranch: { remote: "origin", branch: "main" },
  git: {},
  hooks: { beforeWorktreeRemoval: ["bun run clean"] },
  actions: { items: [], defaultActionId: null },
  worktreeCopyPaths: [".env"],
  promptOverrides: {},
  promptAppends: {},
  agentDefaults: {},
};

describe("RepositoryConfigurationSection", () => {
  test("shows the folders with their changes, and names an offline runner once", () => {
    const [runner] = testRunnersList().runners;
    const workspace = createWorkspaceRecordFixture({
      workspaceName: "Atlas",
      checkouts: [
        checkoutBinding({
          ...testWorkspaceRecordCheckout("/repos/atlas"),
          defaultWorktreeBasePath: "/data/worktrees/atlas",
        }),
      ],
    });
    const connection = createTestClientConnection();
    const show = (repositoryRunner: RepositoryRunner) => {
      connection.queryClient.setQueryData(runnerQueryKeys.list, {
        ...testRunnersList(),
        revision: repositoryRunner.runner.status === "online" ? 0 : 1,
        runners: [repositoryRunner.runner],
      });
      return createElement(RepositoryConfigurationSection, {
        ...sectionElement({}).props,
        repositoryRunner,
      });
    };
    const view = render(show({ runner: runner!, workspace, disabled: false }), {
      wrapper: ({ children }) => createElement(QueryProvider, { connection, children }),
    });
    expect(screen.getByRole("heading", { name: "Folders" })).toBeTruthy();
    expect(screen.getByTitle("/repos/atlas")).toBeTruthy();
    expect(screen.getByTitle("/data/worktrees/atlas")).toBeTruthy();
    expect(screen.getByRole("button", { name: "Change repository folder" })).toBeTruthy();
    expect(screen.getByRole("button", { name: "Change worktree folder" })).toBeTruthy();
    view.rerender(
      show({
        runner: { ...runner!, status: "offline", instanceId: null },
        workspace: { ...workspace, checkouts: [{ runnerId: TEST_RUNNER_ID, checkout: null }] },
        disabled: false,
      }),
    );
    expect(
      screen.getByRole("heading", { name: "Folders on This computer · Offline" }),
    ).toBeTruthy();
    expect(screen.getAllByText(/offline/iu)).toHaveLength(1);
    view.unmount();
  });

  test("keeps repository identity and branch fields without rendering script controls", () => {
    const updaters: Array<(current: SettingsRepoConfig) => SettingsRepoConfig> = [];
    const onUpdateSelectedRepoConfig = mock(
      (updater: (current: SettingsRepoConfig) => SettingsRepoConfig) => {
        updaters.push(updater);
      },
    );
    const rendered = render(
      createElement(RepositoryConfigurationSection, {
        selectedRepoConfig: repoConfig,
        selectedWorkspace: null,
        selectedRepoBranches: [] satisfies GitBranch[],
        selectedRepoBranchesError: null,
        loadingState: {
          isLoadingSettings: false,
          isSaving: false,
          isLoadingSelectedRepoBranches: false,
        },
        onRetrySelectedRepoBranchesLoad: () => {},
        onUpdateSelectedRepoConfig,
      }),
    );

    try {
      const workspaceNameInput = screen.getByLabelText("Name");
      fireEvent.change(workspaceNameInput, {
        target: { value: "Renamed Repo" },
      });

      expect(updaters[0]?.(repoConfig).workspaceName).toBe("Renamed Repo");
      expect(screen.getByLabelText("Branch prefix")).toBeTruthy();
      expect(
        screen.queryByText("Before worktree removal script (one command per line)"),
      ).toBeNull();
      expect(screen.queryByText("Actions")).toBeNull();
      expect(screen.queryByText("Files copied to worktrees (one path per line)")).toBeNull();
    } finally {
      rendered.unmount();
    }
  });

  test("groups workspace identity and branch defaults", () => {
    const { rendered } = renderSection();

    try {
      expect(
        screen.getAllByRole("heading", { level: 3 }).map((heading) => heading.textContent),
      ).toEqual(["Workspace", "Branches"]);
      const workspaceGroup = within(screen.getByRole("region", { name: "Workspace" }));
      expect(workspaceGroup.getByLabelText("Tile letters")).toBeTruthy();
      expect(workspaceGroup.getByLabelText("ID")).toBeTruthy();
    } finally {
      rendered.unmount();
    }
  });

  test("writes typed tile letters and shows the initials as the placeholder", () => {
    const { rendered, updaters } = renderSection();

    try {
      const lettersInput = screen.getByLabelText("Tile letters");
      expect(lettersInput.getAttribute("placeholder")).toBe("RE");
      expect(lettersInput.getAttribute("maxlength")).toBe("3");

      fireEvent.change(lettersInput, { target: { value: "iOS" } });

      expect(updaters[0]?.(repoConfig).abbreviation).toBe("iOS");
    } finally {
      rendered.unmount();
    }
  });

  test("tells the user that the repository image shows in place of the letters", () => {
    const rendered = render(sectionElement({}, () => {}, "data:image/png;base64,AAAA"));

    try {
      expect(screen.getByText("The repository image shows in place of the letters.")).toBeTruthy();
    } finally {
      rendered.unmount();
    }
  });

  test("shows the workspace ID read-only with a copy button", () => {
    const { rendered } = renderSection();

    try {
      const idInput = screen.getByLabelText<HTMLInputElement>("ID");
      expect(idInput.value).toBe("repo");
      expect(idInput.readOnly).toBe(true);
      expect(screen.getByRole("button", { name: "Copy workspace ID" })).toBeTruthy();
    } finally {
      rendered.unmount();
    }
  });

  test("previews the tile with the typed letters and the picked color", () => {
    const rendered = render(sectionElement({ abbreviation: "iOS", tileColor: "#3b82f6" }));

    try {
      const preview = screen.getAllByText("iOS")[0]?.closest("span[style]");
      expect(preview?.getAttribute("style")).toContain("background-color: #3b82f6");
    } finally {
      rendered.unmount();
    }
  });

  describe("tile color", () => {
    const openColors = () => {
      fireEvent.click(screen.getByRole("button", { name: /^Tile color/ }));
      return within(screen.getByRole("radiogroup", { name: "Tile color" }));
    };

    test("names the picked color on the field and to screen readers", () => {
      const rendered = render(sectionElement({ tileColor: "#3b82f6" }));

      try {
        expect(screen.getByRole("button", { name: "Tile color Blue" })).toBeTruthy();
        rendered.rerender(sectionElement({ tileColor: "#0f766e" }));
        expect(screen.getByRole("button", { name: "Tile color #0f766e" })).toBeTruthy();
        rendered.rerender(sectionElement({}));
        expect(screen.getByRole("button", { name: "Tile color No color" })).toBeTruthy();
      } finally {
        rendered.unmount();
      }
    });

    test("offers No color and the palette, and closes after a pick", async () => {
      const { rendered, updaters } = renderSection();

      try {
        const colors = openColors();
        expect(
          colors
            .getAllByRole("radio")
            .map((radio) => radio.getAttribute("aria-label") ?? radio.textContent?.trim()),
        ).toEqual([
          "No color",
          "Red",
          "Orange",
          "Amber",
          "Green",
          "Teal",
          "Sky",
          "Blue",
          "Violet",
          "Fuchsia",
          "Slate",
        ]);
        expect(colors.getByRole("radio", { name: "No color" }).getAttribute("aria-checked")).toBe(
          "true",
        );

        fireEvent.click(colors.getByRole("radio", { name: "Blue" }));

        expect(updaters[0]?.(repoConfig).tileColor).toBe("#3b82f6");
        await waitFor(() =>
          expect(screen.queryByRole("radiogroup", { name: "Tile color" })).toBeNull(),
        );
      } finally {
        rendered.unmount();
      }
    });

    test("clears the color when the user picks No color", () => {
      const { rendered, updaters } = renderSection({ tileColor: "#3b82f6" });

      try {
        fireEvent.click(openColors().getByRole("radio", { name: "No color" }));
        expect(updaters[0]?.({ ...repoConfig, tileColor: "#3b82f6" }).tileColor).toBeUndefined();
      } finally {
        rendered.unmount();
      }
    });

    test("applies a full hex value at once, and marks a short one only after the field loses focus", () => {
      const { rendered, updaters } = renderSection();

      try {
        openColors();
        const hexInput = screen.getByLabelText<HTMLInputElement>("Hex color");
        fireEvent.change(hexInput, { target: { value: "F08C00" } });
        expect(updaters.at(-1)?.(repoConfig).tileColor).toBe("#f08c00");

        const updateCount = updaters.length;
        fireEvent.change(hexInput, { target: { value: "f0x" } });
        expect(hexInput.getAttribute("aria-invalid")).toBe("true");
        expect(screen.getByText("Type 6 hex digits, such as #f08c00.")).toBeTruthy();

        fireEvent.change(hexInput, { target: { value: "#f0" } });
        expect(hexInput.getAttribute("aria-invalid")).toBe("false");
        fireEvent.blur(hexInput);
        expect(hexInput.getAttribute("aria-invalid")).toBe("true");
        expect(updaters).toHaveLength(updateCount);
      } finally {
        rendered.unmount();
      }
    });

    test("applies the color of the system picker and shows it in the hex field", () => {
      const updaters: RepoConfigUpdater[] = [];
      const rendered = render(sectionElement({}, (updater) => updaters.push(updater)));

      try {
        openColors();
        fireEvent.change(screen.getByLabelText("Pick a custom color"), {
          target: { value: "#0f766e" },
        });
        expect(updaters.at(-1)?.(repoConfig).tileColor).toBe("#0f766e");

        rendered.rerender(
          sectionElement({ tileColor: "#0f766e" }, (updater) => updaters.push(updater)),
        );
        expect(screen.getByLabelText<HTMLInputElement>("Hex color").value).toBe("#0f766e");
      } finally {
        rendered.unmount();
      }
    });

    test("keeps a typed hex value that names a palette color", () => {
      const updaters: RepoConfigUpdater[] = [];
      const onUpdate = (updater: RepoConfigUpdater) => updaters.push(updater);
      const rendered = render(sectionElement({ tileColor: "#0f766e" }, onUpdate));

      try {
        openColors();
        const hexInput = screen.getByLabelText<HTMLInputElement>("Hex color");
        fireEvent.change(hexInput, { target: { value: "#3b82f6" } });
        expect(updaters.at(-1)?.(repoConfig).tileColor).toBe("#3b82f6");

        rendered.rerender(sectionElement({ tileColor: "#3b82f6" }, onUpdate));
        expect(hexInput.value).toBe("#3b82f6");
      } finally {
        rendered.unmount();
      }
    });

    test("closes when the user picks the color that is already checked", async () => {
      const rendered = render(sectionElement({ tileColor: "#3b82f6" }));

      try {
        fireEvent.click(openColors().getByRole("radio", { name: "Blue" }));
        await waitFor(() =>
          expect(screen.queryByRole("radiogroup", { name: "Tile color" }) === null).toBe(true),
        );
      } finally {
        rendered.unmount();
      }
    });

    test("previews colors with the arrow keys and keeps the popover open", async () => {
      const updaters: RepoConfigUpdater[] = [];
      const rendered = render(
        sectionElement({ tileColor: "#ef4444" }, (updater) => updaters.push(updater)),
      );

      try {
        const red = openColors().getByRole("radio", { name: "Red" });
        act(() => red.focus());
        fireEvent.keyDown(red, { key: "ArrowRight" });
        const orange = screen.getByRole("radio", { name: "Orange" });
        await waitFor(() => expect(document.activeElement === orange).toBe(true));
        fireEvent.keyUp(orange, { key: "ArrowRight" });

        expect(updaters.at(-1)?.(repoConfig).tileColor).toBe("#f97316");
        expect(screen.queryByRole("radiogroup", { name: "Tile color" }) === null).toBe(false);
      } finally {
        rendered.unmount();
      }
    });
  });
});
