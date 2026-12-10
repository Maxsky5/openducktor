import { afterEach, beforeEach, describe, expect, mock, test } from "bun:test";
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
  iconDataUrl: string | null = null,
) =>
  createElement(RepositoryConfigurationSection, {
    selectedRepoConfig: { ...repoConfig, ...overrides },
    selectedRepoEffectiveWorktreeBasePath: "/tmp/worktrees",
    selectedWorkspace: { iconDataUrl, tileColor: savedTileColor },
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
      fireEvent.change(workspaceNameInput, {
        target: { value: "Renamed Repo" },
      });

      expect(updaters[0]?.(repoConfig).workspaceName).toBe("Renamed Repo");
      expect(screen.getByLabelText("Repository folder")).toBeTruthy();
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
    const rendered = render(sectionElement({}, () => {}, null, "data:image/png;base64,AAAA"));

    try {
      expect(screen.getByText("The repository image shows in place of the letters.")).toBeTruthy();
    } finally {
      rendered.unmount();
    }
  });

  test("shows the workspace ID as text with a copy button", () => {
    const { rendered } = renderSection();

    try {
      expect(screen.getByText("repo").tagName).toBe("CODE");
      expect(screen.getByRole("button", { name: "Copy workspace ID" })).toBeTruthy();
      expect(screen.queryByRole("textbox", { name: "Workspace ID" })).toBeNull();
    } finally {
      rendered.unmount();
    }
  });

  test("previews the tile with the typed letters and the picked color", () => {
    const rendered = render(sectionElement({ abbreviation: "iOS", tileColor: "#3b82f6" }));

    try {
      const preview = screen.getByText("iOS").closest("span[style]");
      expect(preview?.getAttribute("style")).toContain("background-color: #3b82f6");
    } finally {
      rendered.unmount();
    }
  });

  test("offers Automatic, the curated hues, and Custom in one radio group", () => {
    const { rendered, updaters } = renderSection();

    try {
      const colors = within(screen.getByRole("radiogroup", { name: "Tile color" }));
      expect(
        colors
          .getAllByRole("radio")
          .map((radio) => radio.textContent || radio.getAttribute("aria-label")),
      ).toEqual([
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
      ]);
      expect(colors.getByRole("radio", { name: "Automatic" }).getAttribute("aria-checked")).toBe(
        "true",
      );

      fireEvent.click(colors.getByRole("radio", { name: "Blue" }));
      expect(updaters[0]?.(repoConfig).tileColor).toBe("#3b82f6");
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
      const custom = screen.getByRole("radio", {
        name: "Custom color #ffffff",
      });
      expect(custom.getAttribute("aria-checked")).toBe("true");
    } finally {
      rendered.unmount();
    }
  });

  describe("system color picker", () => {
    const showPicker = mock(() => {});
    const originalShowPicker = HTMLInputElement.prototype.showPicker;

    beforeEach(() => {
      showPicker.mockClear();
      HTMLInputElement.prototype.showPicker = showPicker;
    });

    afterEach(() => {
      HTMLInputElement.prototype.showPicker = originalShowPicker;
    });

    const colorInput = (): HTMLInputElement => {
      const input = document.querySelector<HTMLInputElement>('input[type="color"]');
      if (!input) throw new Error("The color input is missing.");
      return input;
    };

    test("opens the system picker from Custom and applies the picked color", () => {
      const { rendered, updaters } = renderSection();

      try {
        fireEvent.click(screen.getByRole("radio", { name: "Custom color" }));
        expect(showPicker).toHaveBeenCalledTimes(1);
        expect(updaters).toHaveLength(0);

        fireEvent.change(colorInput(), { target: { value: "#F08C00" } });
        expect(updaters.at(-1)?.(repoConfig).tileColor).toBe("#f08c00");
      } finally {
        rendered.unmount();
      }
    });

    test("opens the system picker with Enter", () => {
      const rendered = render(sectionElement({}));

      try {
        fireEvent.keyDown(screen.getByRole("radio", { name: "Custom color" }), {
          key: "Enter",
        });
        expect(showPicker).toHaveBeenCalledTimes(1);
      } finally {
        rendered.unmount();
      }
    });

    test("starts the system picker on the remembered custom color", () => {
      const rendered = render(sectionElement({ tileColor: "#3b82f6" }, () => {}, "#0f766e"));

      try {
        fireEvent.click(screen.getByRole("radio", { name: "Custom color #0f766e" }));
        expect(colorInput().value).toBe("#0f766e");
      } finally {
        rendered.unmount();
      }
    });

    test("brings back the saved custom color after the user picks a hue", () => {
      const updaters: RepoConfigUpdater[] = [];
      // The fields mount again with the draft hue when the user comes back to the section.
      const rendered = render(
        sectionElement({ tileColor: "#3b82f6" }, (updater) => updaters.push(updater), "#0f766e"),
      );

      try {
        expect(screen.getByRole("radio", { name: "Blue" }).getAttribute("aria-checked")).toBe(
          "true",
        );
        fireEvent.click(screen.getByRole("radio", { name: "Custom color #0f766e" }));
        expect(updaters[0]?.(repoConfig).tileColor).toBe("#0f766e");
      } finally {
        rendered.unmount();
      }
    });

    test("applies the custom color but keeps the picker closed when arrow keys reach Custom", async () => {
      const updaters: RepoConfigUpdater[] = [];
      const rendered = render(
        sectionElement({ tileColor: "#64748b" }, (updater) => updaters.push(updater), "#0f766e"),
      );

      try {
        const slate = screen.getByRole("radio", { name: "Slate" });
        act(() => slate.focus());
        fireEvent.keyDown(slate, { key: "ArrowRight" });
        const custom = screen.getByRole("radio", {
          name: "Custom color #0f766e",
        });
        await waitFor(() => expect(document.activeElement === custom).toBe(true));
        fireEvent.keyUp(custom, { key: "ArrowRight" });

        expect(updaters.at(-1)?.(repoConfig).tileColor).toBe("#0f766e");
        expect(showPicker).not.toHaveBeenCalled();
      } finally {
        rendered.unmount();
      }
    });
  });

  test("drops the custom color of a workspace when the user switches to another one", () => {
    const rendered = render(sectionElement({ workspaceId: "repo", tileColor: "#f08c00" }));

    try {
      expect(screen.getByRole("radio", { name: "Custom color #f08c00" })).toBeTruthy();

      rendered.rerender(sectionElement({ workspaceId: "other-repo", tileColor: "#3b82f6" }));

      expect(screen.getByRole("radio", { name: "Custom color" })).toBeTruthy();
      expect(screen.getByRole("radio", { name: "Blue" }).getAttribute("aria-checked")).toBe("true");
    } finally {
      rendered.unmount();
    }
  });
});
