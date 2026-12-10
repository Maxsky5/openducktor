import { describe, expect, mock, test } from "bun:test";
import type { GitBranch, SettingsRepoConfig } from "@openducktor/contracts";
import { act, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { createElement } from "react";
import { RepositoryConfigurationSection } from "./settings-repository-configuration-section";

type RepoConfigUpdater = (current: SettingsRepoConfig) => SettingsRepoConfig;

const renderSection = (overrides: Partial<SettingsRepoConfig> = {}) => {
  const updaters: RepoConfigUpdater[] = [];
  const rendered = render(
    createElement(RepositoryConfigurationSection, {
      selectedRepoConfig: { ...repoConfig, ...overrides },
      selectedRepoEffectiveWorktreeBasePath: "/tmp/worktrees",
      selectedWorkspace: null,
      savedTileColor: null,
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
  savedTileColor: string | null = null,
) =>
  createElement(RepositoryConfigurationSection, {
    selectedRepoConfig: { ...repoConfig, ...overrides },
    selectedRepoEffectiveWorktreeBasePath: "/tmp/worktrees",
    selectedWorkspace: null,
    savedTileColor,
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
  repoPath: "/repo",
  worktreeBasePath: undefined,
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
        selectedRepoEffectiveWorktreeBasePath: "/tmp/worktrees",
        selectedWorkspace: null,
        savedTileColor: null,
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
      const workspaceNameInput = screen.getByLabelText("Workspace name");
      fireEvent.change(workspaceNameInput, { target: { value: "Renamed Repo" } });

      expect(updaters[0]?.(repoConfig).workspaceName).toBe("Renamed Repo");
      expect(screen.getByLabelText("Repository path")).toBeTruthy();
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

  test("writes a typed abbreviation and shows the automatic value as the placeholder", () => {
    const { rendered, updaters } = renderSection();

    try {
      const abbreviationInput = screen.getByLabelText("Abbreviation");
      expect(abbreviationInput.getAttribute("placeholder")).toBe("RE");
      expect(abbreviationInput.getAttribute("maxlength")).toBe("3");

      fireEvent.change(abbreviationInput, { target: { value: "iOS" } });

      expect(updaters[0]?.(repoConfig).abbreviation).toBe("iOS");
    } finally {
      rendered.unmount();
    }
  });

  test("previews the tile with the typed abbreviation and the picked color", () => {
    const rendered = render(sectionElement({ abbreviation: "iOS", tileColor: "#3b82f6" }));

    try {
      const tileCard = screen.getByRole("region", { name: "Workspace tile" });
      const preview = within(tileCard).getAllByText("iOS")[0]?.closest("span[style]");
      expect(preview?.getAttribute("style")).toContain("background-color: #3b82f6");
    } finally {
      rendered.unmount();
    }
  });

  test("offers Automatic, the curated hues, and Custom in one radio group", () => {
    const { rendered, updaters } = renderSection();

    try {
      const colors = within(screen.getByRole("radiogroup", { name: "Color" }));
      expect(colors.getAllByRole("radio").map((radio) => radio.getAttribute("aria-label"))).toEqual(
        [
          "Automatic",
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
          "Custom",
        ],
      );
      expect(colors.getByRole("radio", { name: "Automatic" }).getAttribute("aria-checked")).toBe(
        "true",
      );

      fireEvent.click(colors.getByRole("radio", { name: "Blue" }));
      expect(updaters[0]?.(repoConfig).tileColor).toBe("#3b82f6");
    } finally {
      rendered.unmount();
    }
  });

  test("shows only the first character of the label on the Automatic swatch", () => {
    const rendered = render(sectionElement({ abbreviation: "WEB" }));

    try {
      expect(screen.getByRole("radio", { name: "Automatic" }).textContent).toBe("W");
    } finally {
      rendered.unmount();
    }
  });

  test("reports a character that is not hex at once", async () => {
    const { rendered, updaters } = renderSection();

    try {
      fireEvent.click(screen.getByRole("radio", { name: "Custom" }));
      const hexInput = await screen.findByLabelText<HTMLInputElement>("Hex color");
      fireEvent.change(hexInput, { target: { value: "f0x" } });
      expect(screen.getByRole("alert").textContent).toContain("Enter a 6-digit RGB hex value");
      expect(hexInput.getAttribute("aria-invalid")).toBe("true");
      expect(updaters).toHaveLength(0);
    } finally {
      rendered.unmount();
    }
  });

  test("clears the color when the user picks Automatic", () => {
    const { rendered, updaters } = renderSection({ tileColor: "#3b82f6" });

    try {
      fireEvent.click(screen.getByRole("radio", { name: "Automatic" }));
      expect(updaters[0]?.({ ...repoConfig, tileColor: "#3b82f6" }).tileColor).toBeUndefined();
    } finally {
      rendered.unmount();
    }
  });

  test("shows a saved color outside the palette as the Custom choice", () => {
    const rendered = render(sectionElement({ tileColor: "#ffffff" }));

    try {
      const custom = screen.getByRole("radio", { name: "Custom (#ffffff)" });
      expect(custom.getAttribute("aria-checked")).toBe("true");
    } finally {
      rendered.unmount();
    }
  });

  test("applies a valid hex value from the Custom popover and reports an incomplete one", async () => {
    const { rendered, updaters } = renderSection({ tileColor: "#3b82f6" });

    try {
      fireEvent.click(screen.getByRole("radio", { name: "Custom" }));
      const hexInput = await screen.findByLabelText<HTMLInputElement>("Hex color");
      expect(hexInput.value).toBe("");

      fireEvent.change(hexInput, { target: { value: "F08C00" } });
      expect(updaters.at(-1)?.(repoConfig).tileColor).toBe("#f08c00");

      const updateCount = updaters.length;
      fireEvent.change(hexInput, { target: { value: "f08" } });
      expect(screen.queryByRole("alert")).toBeNull();
      fireEvent.keyDown(hexInput, { key: "Enter" });
      expect(screen.getByRole("alert").textContent).toContain("Enter a 6-digit RGB hex value");
      expect(updaters).toHaveLength(updateCount);
    } finally {
      rendered.unmount();
    }
  });

  test("brings back the custom color after the user picks a hue", async () => {
    const rendered = render(sectionElement({ tileColor: "#f08c00" }));
    const updaters: RepoConfigUpdater[] = [];

    try {
      rendered.rerender(
        sectionElement({ tileColor: "#3b82f6" }, (updater) => {
          updaters.push(updater);
        }),
      );
      fireEvent.click(screen.getByRole("radio", { name: "Custom (#f08c00)" }));
      expect(updaters[0]?.(repoConfig).tileColor).toBe("#f08c00");
    } finally {
      rendered.unmount();
    }
  });

  test("keeps a saved custom color on the Custom swatch after a hue is picked", () => {
    const updaters: RepoConfigUpdater[] = [];
    // The card mounts again with the draft hue when the user comes back to the section.
    const rendered = render(
      sectionElement({ tileColor: "#3b82f6" }, (updater) => updaters.push(updater), "#0f766e"),
    );

    try {
      expect(screen.getByRole("radio", { name: "Blue" }).getAttribute("aria-checked")).toBe("true");
      fireEvent.click(screen.getByRole("radio", { name: "Custom (#0f766e)" }));
      expect(updaters[0]?.(repoConfig).tileColor).toBe("#0f766e");
    } finally {
      rendered.unmount();
    }
  });

  test("applies the custom color but keeps the popover closed when arrow keys reach Custom", async () => {
    const updaters: RepoConfigUpdater[] = [];
    const rendered = render(
      sectionElement({ tileColor: "#64748b" }, (updater) => updaters.push(updater), "#0f766e"),
    );

    try {
      const slate = screen.getByRole("radio", { name: "Slate" });
      act(() => slate.focus());
      fireEvent.keyDown(slate, { key: "ArrowRight" });
      const custom = screen.getByRole("radio", { name: "Custom (#0f766e)" });
      await waitFor(() => expect(document.activeElement === custom).toBe(true));
      fireEvent.keyUp(custom, { key: "ArrowRight" });

      expect(updaters.at(-1)?.(repoConfig).tileColor).toBe("#0f766e");
      expect(screen.queryByLabelText("Hex color") === null).toBe(true);
      expect(custom.getAttribute("aria-expanded")).toBe("false");
    } finally {
      rendered.unmount();
    }
  });

  test("opens the hex field with Enter and returns focus to Custom on Escape", async () => {
    const rendered = render(sectionElement({}));

    try {
      const custom = screen.getByRole("radio", { name: "Custom" });
      act(() => custom.focus());
      fireEvent.keyDown(custom, { key: "Enter" });
      const hexInput = await screen.findByLabelText("Hex color");
      await waitFor(() => expect(document.activeElement === hexInput).toBe(true));

      fireEvent.keyDown(hexInput, { key: "Escape" });
      await waitFor(() => expect(screen.queryByLabelText("Hex color") === null).toBe(true));
      await waitFor(() => expect(document.activeElement === custom).toBe(true));
    } finally {
      rendered.unmount();
    }
  });

  test("drops the custom color of a workspace when the user switches to another one", () => {
    const rendered = render(sectionElement({ workspaceId: "repo", tileColor: "#f08c00" }));

    try {
      expect(screen.getByRole("radio", { name: "Custom (#f08c00)" })).toBeTruthy();

      rendered.rerender(sectionElement({ workspaceId: "other-repo", tileColor: "#3b82f6" }));

      expect(screen.getByRole("radio", { name: "Custom" })).toBeTruthy();
      expect(screen.getByRole("radio", { name: "Blue" }).getAttribute("aria-checked")).toBe("true");
    } finally {
      rendered.unmount();
    }
  });
});
