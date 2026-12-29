import { WorkflowTestProvider } from "@/test-utils/workflow-provider";
import { describe, expect, mock, test } from "bun:test";
import {
  ANTIGRAVITY_RUNTIME_DESCRIPTOR,
  type AgentRuntimes,
  CLAUDE_RUNTIME_DESCRIPTOR,
  CODEX_RUNTIME_DESCRIPTOR,
  DEFAULT_AGENT_RUNTIMES,
  defaultRuntimeProfileFromSetting,
  OPENCODE_RUNTIME_DESCRIPTOR,
  type RuntimeProfileSettings,
} from "@openducktor/contracts";
import { act, fireEvent, screen, render as testingRender, waitFor } from "@testing-library/react";
import {
  type ComponentProps,
  createElement,
  type Dispatch,
  type ReactNode,
  type SetStateAction,
  useState,
} from "react";
import { AgentRuntimesSection } from "./settings-agent-runtimes-section";
import {
  type PendingRuntimeProfileSecrets,
  validateRuntimeProfilesDraft,
} from "./settings-runtime-profiles-model";
import { createSettingsSnapshotFixture } from "@/test-utils/shared-test-fixtures";
import {
  type RuntimeProfilesControllerSlice,
  useRuntimeProfileSecretsState,
} from "./use-settings-modal-controller-helpers";

const withQueryProvider = (ui: ReactNode): ReactNode => (
  <WorkflowTestProvider>{ui}</WorkflowTestProvider>
);

const render = (ui: ReactNode) => {
  const rendered = testingRender(withQueryProvider(ui));
  return {
    ...rendered,
    rerender: (next: ReactNode) => rendered.rerender(withQueryProvider(next)),
  };
};

const runtimeDefinitionRequestProps = {
  isLoadingRuntimeDefinitions: false,
  runtimeDefinitionsError: null,
  runtimeDiscoveryError: null,
  onRetryRuntimeDefinitions: async () => [],
  onCheckAgain: async () => {},
  isCheckingExecutables: false,
  executableValidation: {
    results: [],
    checkingRuntimeKinds: [],
    error: null,
    refetch: async () => {},
  },
};

const createSection = (
  agentRuntimes: AgentRuntimes = DEFAULT_AGENT_RUNTIMES,
  overrides: Partial<ComponentProps<typeof AgentRuntimesSection>> = {},
) =>
  createElement(AgentRuntimesSection, {
    ...runtimeDefinitionRequestProps,
    agentRuntimes,
    runtimeDefinitions: [
      CLAUDE_RUNTIME_DESCRIPTOR,
      CODEX_RUNTIME_DESCRIPTOR,
      OPENCODE_RUNTIME_DESCRIPTOR,
    ],
    disabled: false,
    requiresClaudeDangerAcknowledgement: false,
    isClaudeDangerAcknowledged: false,
    onClaudeDangerAcknowledgedChange: () => {},
    requiresCodexDangerAcknowledgement: false,
    isCodexDangerAcknowledged: false,
    onCodexDangerAcknowledgedChange: () => {},
    onUpdateAgentRuntimes: () => {},
    ...overrides,
  });

const renderCodexSectionHtml = (
  agentRuntimes: AgentRuntimes = DEFAULT_AGENT_RUNTIMES,
  { requiresCodexDangerAcknowledgement = false } = {},
): string => {
  const renderer = render(createSection(agentRuntimes, { requiresCodexDangerAcknowledgement }));
  try {
    fireEvent.click(screen.getByRole("tab", { name: /Codex/i }));
    return renderer.container.innerHTML;
  } finally {
    renderer.unmount();
  }
};

describe("AgentRuntimesSection", () => {
  test("keeps the active runtime while loading another runner's profiles", () => {
    const view = render(createSection());
    try {
      fireEvent.click(screen.getByRole("tab", { name: /Codex/i }));
      view.rerender(createSection(undefined, { agentRuntimes: null }));
      expect(screen.queryByLabelText("Executable path")).toBeNull();
      view.rerender(
        createSection({
          ...DEFAULT_AGENT_RUNTIMES,
          codex: { ...DEFAULT_AGENT_RUNTIMES.codex, executablePath: "/opt/bin/codex" },
        }),
      );
      expect(screen.getByLabelText<HTMLInputElement>("Executable path").value).toBe(
        "/opt/bin/codex",
      );
    } finally {
      view.unmount();
    }
  });

  test("shows runtime definition failures and retries them", async () => {
    const retryRuntimeDefinitions = mock(async () => [OPENCODE_RUNTIME_DESCRIPTOR]);
    const renderer = render(
      createSection(undefined, {
        runtimeDefinitions: [],
        runtimeDefinitionsError: "Definitions failed",
        onRetryRuntimeDefinitions: retryRuntimeDefinitions,
      }),
    );

    try {
      expect(screen.getByText(/Could not load runtimes: Definitions failed/i)).toBeTruthy();
      fireEvent.click(screen.getByRole("button", { name: "Reload runtimes" }));
      await waitFor(() => expect(retryRuntimeDefinitions).toHaveBeenCalledTimes(1));
    } finally {
      renderer.unmount();
    }
  });

  test("shows runtime executable request failures and retries them", async () => {
    const refetch = mock(async () => {});
    const renderer = render(
      createSection(undefined, {
        executableValidation: {
          results: [],
          checkingRuntimeKinds: [],
          error: new Error("Executable request failed"),
          refetch,
        },
        runtimeDefinitions: [OPENCODE_RUNTIME_DESCRIPTOR],
      }),
    );

    try {
      expect(
        screen.getByText(/Failed to check runtime executables: Executable request failed/i),
      ).toBeTruthy();
      fireEvent.click(screen.getByRole("button", { name: "Retry executable check" }));
      await waitFor(() => expect(refetch).toHaveBeenCalledTimes(1));
    } finally {
      renderer.unmount();
    }
  });

  test("shows explicit rediscovery failures and retries through the controller action", async () => {
    const checkAgain = mock(async () => {});
    const renderer = render(
      createSection(undefined, {
        runtimeDefinitions: [OPENCODE_RUNTIME_DESCRIPTOR],
        runtimeDiscoveryError: "Runtime rediscovery failed",
        onCheckAgain: checkAgain,
      }),
    );

    try {
      expect(
        screen.getByText(/Failed to check runtime executables: Runtime rediscovery failed/i),
      ).toBeTruthy();
      fireEvent.click(screen.getByRole("button", { name: "Retry runtime detection" }));
      await waitFor(() => expect(checkAgain).toHaveBeenCalledTimes(1));
    } finally {
      renderer.unmount();
    }
  });

  test("shows one selected runtime editor with logo tabs and selects OpenCode first", () => {
    const renderer = render(
      createSection({
        ...DEFAULT_AGENT_RUNTIMES,
        opencode: { ...DEFAULT_AGENT_RUNTIMES.opencode, enabled: true },
      }),
    );

    try {
      const tabs = screen.getAllByRole("tab");
      expect(tabs).toHaveLength(3);
      expect(tabs[0]?.textContent).toContain("OpenCode");
      expect(tabs[0]?.textContent).toContain("Enabled");
      expect(tabs[1]?.textContent).toContain("Claude");
      expect(tabs[1]?.textContent).toContain("Disabled");
      expect(tabs[2]?.textContent).toContain("Codex");
      expect(tabs[2]?.textContent).toContain("Disabled");
      expect(tabs[0]?.getAttribute("aria-selected")).toBe("true");
      expect(tabs[0]?.querySelector('[data-runtime-logo="opencode"]')).toBeTruthy();
      expect(tabs[1]?.querySelector('[data-runtime-logo="claude"]')).toBeTruthy();
      expect(tabs[2]?.querySelector('[data-runtime-logo="codex"]')).toBeTruthy();
      expect(screen.getAllByLabelText("Executable path")).toHaveLength(1);
      expect(screen.getByPlaceholderText("Path to OpenCode")).toBeTruthy();
      expect(renderer.container.innerHTML).not.toContain(
        "Local OpenCode runtime connected through the OpenDucktor MCP bridge.",
      );
      expect(renderer.container.innerHTML).not.toContain(
        "OpenDucktor uses these exact paths for checks and agent sessions.",
      );
      expect(renderer.container.innerHTML).not.toContain("Supports workspace, task, build");
      expect(
        screen
          .getByRole("switch", { name: "Enable OpenCode permissions role overrides" })
          .getAttribute("aria-checked"),
      ).toBe("false");
      expect(renderer.container.innerHTML).not.toContain("Sandbox mode");

      fireEvent.click(screen.getByRole("tab", { name: /Codex/i }));
      expect(screen.queryByPlaceholderText("Path to OpenCode")).toBeNull();
      expect(screen.getByPlaceholderText("Path to Codex")).toBeTruthy();
    } finally {
      renderer.unmount();
    }
  });

  test("arrow keys move focus and the selected runtime together", () => {
    const view = render(createSection());
    try {
      const tabs = screen.getAllByRole("tab");
      tabs[0]!.focus();
      for (const [key, index] of [
        ["ArrowUp", 2],
        ["ArrowRight", 0],
        ["ArrowDown", 1],
        ["End", 2],
        ["Home", 0],
      ] as const) {
        fireEvent.keyDown(document.activeElement!, { key });
        expect(document.activeElement === tabs[index]).toBe(true);
        expect(tabs.filter((tab) => tab.tabIndex === 0)).toEqual([tabs[index]!]);
        expect(tabs[index]!.getAttribute("aria-selected")).toBe("true");
      }
    } finally {
      view.unmount();
    }
  });

  test("selects and focuses the requested invalid runtime", async () => {
    const focusRequest = { kind: "runtime-executable" as const, runtimeKind: "codex" as const };
    const onFocusRequestHandled = mock(() => {});
    const props = {
      ...runtimeDefinitionRequestProps,
      agentRuntimes: DEFAULT_AGENT_RUNTIMES,
      runtimeDefinitions: [
        CLAUDE_RUNTIME_DESCRIPTOR,
        CODEX_RUNTIME_DESCRIPTOR,
        OPENCODE_RUNTIME_DESCRIPTOR,
      ],
      disabled: false,
      requiresClaudeDangerAcknowledgement: false,
      isClaudeDangerAcknowledged: false,
      onClaudeDangerAcknowledgedChange: () => {},
      requiresCodexDangerAcknowledgement: false,
      isCodexDangerAcknowledged: false,
      onCodexDangerAcknowledgedChange: () => {},
      onUpdateAgentRuntimes: () => {},
      onFocusRequestHandled,
    };
    const renderer = render(createElement(AgentRuntimesSection, { ...props, focusRequest: null }));

    try {
      renderer.rerender(createElement(AgentRuntimesSection, { ...props, focusRequest }));
      const codexInput = await screen.findByPlaceholderText("Path to Codex");
      await waitFor(() => expect(document.activeElement === codexInput).toBe(true));
      expect(screen.getByRole("tab", { name: /Codex/i }).getAttribute("aria-selected")).toBe(
        "true",
      );
      expect(onFocusRequestHandled).toHaveBeenCalledWith(focusRequest);
    } finally {
      renderer.unmount();
    }
  });

  test("keeps runtime controls active while showing the selected runtime check", () => {
    const renderer = render(
      createSection(undefined, {
        agentRuntimes: {
          ...DEFAULT_AGENT_RUNTIMES,
          opencode: {
            defaults: { rules: [] },
            roleOverrides: {},
            enabled: true,
            executablePath: "/opt/homebrew/bin/opencode",
          },
        },
        runtimeDefinitions: [OPENCODE_RUNTIME_DESCRIPTOR],
        isCheckingExecutables: true,
      }),
    );

    try {
      expect(screen.getByRole<HTMLButtonElement>("tab", { name: /OpenCode/i }).disabled).toBe(
        false,
      );
      expect(screen.getByRole<HTMLButtonElement>("switch", { name: "Enabled" }).disabled).toBe(
        false,
      );
      expect(
        screen.getByRole<HTMLInputElement>("textbox", { name: "Executable path" }).disabled,
      ).toBe(false);
      expect(screen.getByRole<HTMLButtonElement>("button", { name: "Browse" }).disabled).toBe(
        false,
      );
      expect(screen.getByRole<HTMLButtonElement>("button", { name: "Checking…" }).disabled).toBe(
        true,
      );
    } finally {
      renderer.unmount();
    }
  });

  test("shows only the version and aligns Check again with the runtime status", async () => {
    const renderer = render(
      createSection(undefined, {
        executableValidation: {
          ...runtimeDefinitionRequestProps.executableValidation,
          results: [
            {
              kind: "opencode" as const,
              path: "/opt/homebrew/bin/opencode",
              requestedPath: "/opt/homebrew/bin/opencode",
              ok: true,
              version: "1.18.9",
              error: null,
            },
          ],
        },
        agentRuntimes: {
          ...DEFAULT_AGENT_RUNTIMES,
          opencode: {
            defaults: { rules: [] },
            roleOverrides: {},
            enabled: true,
            executablePath: "/opt/homebrew/bin/opencode",
          },
        },
        runtimeDefinitions: [OPENCODE_RUNTIME_DESCRIPTOR],
      }),
    );

    try {
      await screen.findByText("1.18.9");
      expect(screen.queryByText("1.18.9 at /opt/homebrew/bin/opencode")).toBeNull();
      const statusRow = renderer.container.querySelector('[data-runtime-status-row="opencode"]');
      expect(statusRow).toBeTruthy();
      expect(statusRow?.contains(screen.getByRole("button", { name: "Check again" }))).toBe(true);
    } finally {
      renderer.unmount();
    }
  });

  test("shows disabled status in runtime tab titles", () => {
    const renderer = render(
      createSection({
        ...DEFAULT_AGENT_RUNTIMES,
        opencode: {
          defaults: { rules: [] },
          roleOverrides: {},
          enabled: false,
          executablePath: "",
        },
      }),
    );

    try {
      expect(screen.getByRole("tab", { name: /OpenCode/i }).textContent).toContain("Disabled");
    } finally {
      renderer.unmount();
    }
  });

  test("renders Codex configuration only when Codex is selected", () => {
    const renderer = render(createSection());

    try {
      fireEvent.click(screen.getByRole("tab", { name: /Codex/i }));

      expect(screen.getByRole("tab", { name: /Codex/i }).getAttribute("aria-selected")).toBe(
        "true",
      );
      expect(renderer.container.innerHTML).toContain("Role override");
      expect(renderer.container.innerHTML).toContain("Sandbox mode");
      expect(renderer.container.innerHTML).not.toContain(
        "Local OpenCode runtime connected through the OpenDucktor MCP bridge.",
      );
    } finally {
      renderer.unmount();
    }
  });

  test("renders Codex feature groups from contract values", () => {
    const html = renderCodexSectionHtml();

    expect(html).toContain("Role override");
    expect(html).toContain("Workspace-write");
    expect(html).toContain("Danger full access");
    expect(html).toContain("On request");
    expect(html).toContain("User");
    expect(html).toContain("Command network access");
    expect(html).toContain("Keep command network blocked in sandboxed Codex turns.");
    expect(html).toContain("bg-info-surface");
  });

  test("role override sections hide role rows until enabled", () => {
    const renderer = render(createSection());

    try {
      fireEvent.click(screen.getByRole("tab", { name: /Codex/i }));

      expect(
        screen
          .getByRole("switch", { name: "Enable Sandbox mode role overrides" })
          .getAttribute("aria-checked"),
      ).toBe("false");
      expect(screen.getByRole("button", { name: "Default sandbox mode" }).textContent).toContain(
        "Workspace-write",
      );
      expect(screen.queryByRole("button", { name: "Spec" })).toBeNull();
      expect(renderer.container.innerHTML).not.toContain("Inherits the default value.");
    } finally {
      renderer.unmount();
    }
  });

  test("role override rows render only when a setting has an override", () => {
    const renderer = render(
      createSection({
        ...DEFAULT_AGENT_RUNTIMES,
        codex: {
          ...DEFAULT_AGENT_RUNTIMES.codex,
          roleOverrides: {
            spec: { sandboxMode: "read-only" },
          },
        },
      }),
    );

    try {
      fireEvent.click(screen.getByRole("tab", { name: /Codex/i }));

      expect(
        screen
          .getByRole("switch", { name: "Enable Sandbox mode role overrides" })
          .getAttribute("aria-checked"),
      ).toBe("true");
      expect(screen.getByRole("button", { name: "Spec" }).textContent).toContain("Read-only");
      expect(screen.getByRole("button", { name: "Planner" }).textContent).toContain("Inherited");
      expect(renderer.container.innerHTML).not.toContain("Uses the default value.");
      expect(renderer.container.innerHTML).not.toContain("Override set for this role.");
    } finally {
      renderer.unmount();
    }
  });

  test("enabling role overrides opens inherited rows without writing overrides", () => {
    const updates: AgentRuntimes[] = [];
    const renderer = render(
      createSection(undefined, {
        runtimeDefinitions: [CODEX_RUNTIME_DESCRIPTOR, OPENCODE_RUNTIME_DESCRIPTOR],
        onUpdateAgentRuntimes: (updater) => {
          updates.push(updater(DEFAULT_AGENT_RUNTIMES));
        },
      }),
    );

    try {
      fireEvent.click(screen.getByRole("tab", { name: /Codex/i }));
      fireEvent.click(screen.getByRole("switch", { name: "Enable Sandbox mode role overrides" }));

      expect(updates).toHaveLength(0);
      expect(screen.getByRole("button", { name: "Spec" }).textContent).toContain("Inherited");
      expect(screen.getByRole("button", { name: "Planner" }).textContent).toContain("Inherited");
      expect(screen.getByRole("button", { name: "Builder" }).textContent).toContain("Inherited");
      expect(screen.getByRole("button", { name: "QA" }).textContent).toContain("Inherited");
    } finally {
      renderer.unmount();
    }
  });

  test("sets the Antigravity session mode and keeps read-only roles in Default", () => {
    const updates: AgentRuntimes[] = [];
    const renderer = render(
      createSection(undefined, {
        runtimeDefinitions: [ANTIGRAVITY_RUNTIME_DESCRIPTOR, OPENCODE_RUNTIME_DESCRIPTOR],
        onUpdateAgentRuntimes: (updater) => {
          updates.push(updater(DEFAULT_AGENT_RUNTIMES));
        },
      }),
    );

    try {
      fireEvent.click(screen.getByRole("tab", { name: /Antigravity/i }));
      expect(screen.getByRole("region", { name: "Session mode" })).toBeDefined();
      expect(screen.getByRole("button", { name: "Default mode" }).textContent).toContain("Auto");

      fireEvent.click(screen.getByRole("switch", { name: "Enable Session mode role overrides" }));
      expect(updates).toHaveLength(0);
      // A read-only role can choose a mode: its file edits stay refused in every mode.
      const spec = screen.getByRole("button", { name: "Spec" });
      expect(spec.textContent).toContain("Inherited");
      expect(spec.hasAttribute("disabled")).toBe(false);
      expect(renderer.container.textContent).toContain(
        "Read-only role. OpenDucktor refuses its file edits in every mode.",
      );
      const builder = screen.getByRole("button", { name: "Builder" });
      expect(builder.textContent).toContain("Inherited");
      expect(builder.hasAttribute("disabled")).toBe(false);
    } finally {
      renderer.unmount();
    }
  });

  test("command network access uses dropdowns instead of setting switches", () => {
    const renderer = render(createSection());

    try {
      fireEvent.click(screen.getByRole("tab", { name: /Codex/i }));

      expect(
        screen.getByRole("button", { name: "Default command network access" }).textContent,
      ).toContain("Off");
      expect(screen.queryByRole("switch", { name: "Command network access" })).toBeNull();
      expect(
        screen.getByRole("switch", { name: "Enable Command network access role overrides" }),
      ).toBeTruthy();
      expect(renderer.container.innerHTML).toContain(
        "Keep command network blocked in sandboxed Codex turns.",
      );
    } finally {
      renderer.unmount();
    }
  });

  test("default read-only shows Builder effective workspace-write reason", () => {
    const renderer = render(
      createSection({
        ...DEFAULT_AGENT_RUNTIMES,
        codex: {
          ...DEFAULT_AGENT_RUNTIMES.codex,
          defaults: { ...DEFAULT_AGENT_RUNTIMES.codex.defaults, sandboxMode: "read-only" },
        },
      }),
    );

    try {
      fireEvent.click(screen.getByRole("tab", { name: /Codex/i }));
      const html = renderer.container.innerHTML;

      expect(html).toContain(
        "Build role requires workspace-write when sandboxMode is inherited from read-only.",
      );
    } finally {
      renderer.unmount();
    }
  });

  test("renders reviewer, network, and risky acknowledgement copy", () => {
    const html = renderCodexSectionHtml(
      {
        ...DEFAULT_AGENT_RUNTIMES,
        codex: {
          ...DEFAULT_AGENT_RUNTIMES.codex,
          defaults: {
            ...DEFAULT_AGENT_RUNTIMES.codex.defaults,
            approvalPolicy: "never",
            sandboxMode: "danger-full-access",
          },
        },
      },
      { requiresCodexDangerAcknowledgement: true },
    );

    expect(html).toContain("has no effect while approval prompts are never");
    expect(html).toContain("Danger full access is unrestricted");
    expect(html).toContain("Confirm reduced Codex protections");
    expect(html).toContain("Danger full access removes sandbox boundaries");
    expect(html).toContain("The Never approval prompt option lets Codex proceed without asking");
    expect(html).toContain("Approval prompts go to the user");
    expect(html).toContain("I understand these Codex settings reduce safety protections.");
  });

  test("renders risky acknowledgement before policy sections", () => {
    const html = renderCodexSectionHtml(
      {
        ...DEFAULT_AGENT_RUNTIMES,
        codex: {
          ...DEFAULT_AGENT_RUNTIMES.codex,
          defaults: {
            ...DEFAULT_AGENT_RUNTIMES.codex.defaults,
            sandboxMode: "danger-full-access",
          },
        },
      },
      { requiresCodexDangerAcknowledgement: true },
    );

    expect(html.indexOf("Confirm reduced Codex protections")).toBeLessThan(
      html.indexOf("Sandbox mode"),
    );
  });

  test("hides risky acknowledgement control when Codex selections are safe", () => {
    const html = renderCodexSectionHtml();

    expect(html).not.toContain("I understand these Codex settings reduce safety protections.");
  });

  test("hides risky acknowledgement control when risky settings do not require acknowledgement", () => {
    const html = renderCodexSectionHtml({
      ...DEFAULT_AGENT_RUNTIMES,
      codex: {
        ...DEFAULT_AGENT_RUNTIMES.codex,
        defaults: {
          ...DEFAULT_AGENT_RUNTIMES.codex.defaults,
          sandboxMode: "danger-full-access",
        },
      },
    });

    expect(html).not.toContain("Confirm reduced Codex protections");
    expect(html).not.toContain("I understand these Codex settings reduce safety protections.");
  });

  test("toggles risky acknowledgement through parent state", () => {
    let acknowledged = false;
    const renderer = render(
      createSection(undefined, {
        agentRuntimes: {
          ...DEFAULT_AGENT_RUNTIMES,
          codex: {
            ...DEFAULT_AGENT_RUNTIMES.codex,
            defaults: {
              ...DEFAULT_AGENT_RUNTIMES.codex.defaults,
              approvalPolicy: "never",
            },
          },
        },
        runtimeDefinitions: [CODEX_RUNTIME_DESCRIPTOR, OPENCODE_RUNTIME_DESCRIPTOR],
        requiresCodexDangerAcknowledgement: true,
        isCodexDangerAcknowledged: acknowledged,
        onCodexDangerAcknowledgedChange: (next) => {
          acknowledged = next;
        },
      }),
    );

    try {
      fireEvent.click(screen.getByRole("tab", { name: /Codex/i }));
      fireEvent.click(screen.getByRole("switch", { name: /reduce safety protections/i }));

      expect(acknowledged).toBe(true);
    } finally {
      renderer.unmount();
    }
  });

  test("selects a valid runtime tab after definitions load asynchronously", () => {
    const renderer = render(
      createSection(undefined, {
        runtimeDefinitions: [],
      }),
    );

    try {
      renderer.rerender(
        createSection(undefined, {
          runtimeDefinitions: [CODEX_RUNTIME_DESCRIPTOR, OPENCODE_RUNTIME_DESCRIPTOR],
        }),
      );

      expect(screen.getByRole("tab", { name: /OpenCode/i }).getAttribute("aria-selected")).toBe(
        "true",
      );
    } finally {
      renderer.unmount();
    }
  });

  test("falls back to an available runtime when the selected runtime disappears", () => {
    const renderer = render(createSection());

    try {
      fireEvent.click(screen.getByRole("tab", { name: /Codex/i }));
      expect(screen.getByRole("tab", { name: /Codex/i }).getAttribute("aria-selected")).toBe(
        "true",
      );

      renderer.rerender(
        createSection(undefined, {
          runtimeDefinitions: [OPENCODE_RUNTIME_DESCRIPTOR],
        }),
      );

      expect(screen.getByRole("tab", { name: /OpenCode/i }).getAttribute("aria-selected")).toBe(
        "true",
      );
      expect(renderer.container.innerHTML).not.toContain(
        "Local OpenCode runtime connected through the OpenDucktor MCP bridge.",
      );
    } finally {
      renderer.unmount();
    }
  });

  test("lists multiple profiles in the runtime sidebar tree and switches between them", async () => {
    const initialProfiles: RuntimeProfileSettings[] = [
      {
        id: "opencode",
        runtimeKind: "opencode" as const,
        name: "OpenCode",
        enabled: true,
        executablePath: "/usr/local/bin/opencode",
        loginFolder: null,
        arguments: [],
        environment: [],
      },
      {
        id: "claude",
        runtimeKind: "claude" as const,
        name: "Claude",
        enabled: true,
        executablePath: "/usr/local/bin/claude",
        loginFolder: null,
        arguments: [],
        environment: [],
      },
      {
        id: "claude-work",
        runtimeKind: "claude" as const,
        name: "Work",
        enabled: true,
        executablePath: "/usr/local/bin/claude",
        loginFolder: "/tmp/claude-work",
        arguments: [],
        environment: [],
      },
    ];
    let profiles = initialProfiles;
    const buildSlice = (): RuntimeProfilesControllerSlice => ({
      draft: profiles,
      baseline: undefined,
      supportsRuntimeProfiles: true,
      secretValues: new Map(),
      validation: validateRuntimeProfilesDraft(profiles, undefined),
      confirmEntries: null,
      confirm: () => {},
      cancelConfirm: () => {},
      updateProfiles: (updater) => {
        profiles = updater(profiles);
        renderer.rerender(renderWithProfiles());
      },
      setSecretValues: () => {},
      setActiveIncompleteEnvironmentRow: () => {},
    });
    const renderWithProfiles = (focus = false) =>
      createSection(DEFAULT_AGENT_RUNTIMES, {
        runtimeProfiles: buildSlice(),
        modelSelection: {
          resources: [],
          hasCheckout: true,
          snapshot: { workspaces: {} },
          workspaces: [],
        },
        focusRequest: focus ? { kind: "runtime-executable", runtimeKind: "claude" } : null,
        runtimeDefinitions: [CLAUDE_RUNTIME_DESCRIPTOR, OPENCODE_RUNTIME_DESCRIPTOR],
      });
    const renderer = render(renderWithProfiles());

    try {
      const claudeProfilesGroup = screen.getByRole("group", { name: "Claude profiles" });
      const workButton = screen.getByRole("button", { name: "Work" });
      expect(claudeProfilesGroup.contains(workButton)).toBe(true);
      expect(screen.getByRole("tab", { name: /Claude/i }).textContent).toContain("2 enabled");

      fireEvent.click(workButton);
      expect(workButton.getAttribute("aria-current")).toBe("true");
      expect(screen.getByLabelText<HTMLInputElement>("Profile name").value).toBe("Work");
      expect(screen.getByLabelText<HTMLInputElement>(/Login folder/).value).toBe(
        "/tmp/claude-work",
      );

      expect(screen.getByRole("region", { name: "Models" })).toBeTruthy();
      expect(screen.getByRole("button", { name: "Add Claude profile" })).toBeTruthy();
      renderer.rerender(renderWithProfiles(true));
      expect(document.activeElement === screen.getByLabelText("Executable path")).toBe(true);
      renderer.rerender(renderWithProfiles());
      expect(screen.getByLabelText<HTMLInputElement>("Profile name").value).toBe("Claude");
      expect(screen.queryByLabelText(/Login folder/)).toBeNull();
      fireEvent.click(screen.getByRole("button", { name: "Add Claude profile" }));
      await waitFor(() => {
        const nameInput = screen.getByLabelText<HTMLInputElement>("Profile name");
        expect(document.activeElement === nameInput).toBe(true);
      });
      expect(profiles.filter((profile) => profile.runtimeKind === "claude")).toHaveLength(3);
    } finally {
      renderer.unmount();
    }
  });

  function renderProfiles(...names: string[]) {
    const initial: RuntimeProfileSettings = {
      ...defaultRuntimeProfileFromSetting("claude", DEFAULT_AGENT_RUNTIMES.claude),
      environment: names.map((name) => ({ name, secret: true })),
    };
    const snapshot = createSettingsSnapshotFixture({ runtimeProfiles: [initial] });
    let latestProfiles = [initial];
    let pending: PendingRuntimeProfileSecrets = {};
    let updateProfiles: Dispatch<SetStateAction<RuntimeProfileSettings[]>> = () => {};
    function Harness() {
      const [profiles, setProfiles] = useState([initial]);
      updateProfiles = setProfiles;
      const secrets = useRuntimeProfileSecretsState({
        open: true,
        snapshotDraft: { ...snapshot, runtimeProfiles: profiles },
        draftBaseline: snapshot,
      });
      latestProfiles = profiles;
      pending = secrets.pendingRuntimeProfileSecrets;
      return createSection(DEFAULT_AGENT_RUNTIMES, {
        runtimeProfiles: {
          draft: secrets.runtimeProfilesDraft,
          baseline: secrets.baselineRuntimeProfiles,
          supportsRuntimeProfiles: true,
          validation: secrets.visibleRuntimeProfileValidation,
          confirmEntries: null,
          confirm: () => {},
          cancelConfirm: () => {},
          updateProfiles: setProfiles,
          secretValues: secrets.secretValues,
          setSecretValues: secrets.setSecretValues,
          setActiveIncompleteEnvironmentRow: secrets.setActiveIncompleteEnvironmentRow,
        },
        runtimeDefinitions: [CLAUDE_RUNTIME_DESCRIPTOR, CODEX_RUNTIME_DESCRIPTOR],
      });
    }
    const renderer = render(<Harness />);
    return {
      unmount: renderer.unmount,
      environment: () => latestProfiles[0]?.environment,
      pending: () => pending.claude ?? {},
      profilesWithChanges: () => Object.keys(pending),
      /** A settings read shows that another client removed the first variable. */
      removeFirstInHost: () =>
        act(() =>
          updateProfiles((current) =>
            current.map((profile) => ({ ...profile, environment: profile.environment.slice(1) })),
          ),
        ),
    };
  }

  const rename = (index: number, value: string) =>
    fireEvent.change(screen.getAllByLabelText("Secret name")[index]!, { target: { value } });
  const password = (index: number) =>
    screen.getAllByLabelText<HTMLInputElement>(/^Secret value for /)[index]!;
  const setPassword = (index: number, value: string) =>
    fireEvent.change(password(index), { target: { value } });

  function renderDuplicate() {
    const editor = renderProfiles("TOKEN", "OTHER");
    setPassword(0, "first");
    setPassword(1, "second");
    rename(1, "TOKEN");
    return editor;
  }

  test("typing a second name through a saved name never borrows its replacement", () => {
    const editor = renderProfiles("TOKEN");
    setPassword(0, "first");
    fireEvent.click(screen.getByRole("button", { name: "Add secret" }));
    rename(1, "TOKEN");
    expect(password(1).value.length).toBe(0);
    expect(Object.keys(editor.pending())).toEqual([]);
    rename(1, "TOKEN_2");
    expect(editor.pending()).toEqual({ TOKEN: "first" });
  });

  test("editing a duplicate secret changes only its own value after the names diverge", () => {
    const editor = renderDuplicate();
    expect(password(1).value).toBe("second");
    setPassword(1, "edited");
    expect(password(0).value).toBe("first");
    rename(1, "TOKEN_2");
    expect(editor.pending()).toEqual({ TOKEN: "first", TOKEN_2: "edited" });
  });

  test("renaming the original secret publishes the remaining row under its now unique name", () => {
    const editor = renderDuplicate();
    rename(0, "API");
    expect(editor.pending()).toEqual({ API: "first", TOKEN: "second" });
  });

  test.each([0, 1])("removing duplicate row %i keeps the other row's value", (index) => {
    const editor = renderDuplicate();
    fireEvent.click(screen.getAllByRole("button", { name: "Remove secret TOKEN" })[index]!);
    const remaining = index === 0 ? "second" : "first";
    expect(editor.pending()).toEqual({ TOKEN: remaining });
    expect(password(0).value).toBe(remaining);
  });

  test("a secret keeps its value across a profile switch while its name is empty", () => {
    const editor = renderProfiles("TOKEN");
    setPassword(0, "first");
    rename(0, "");
    fireEvent.click(screen.getByRole("tab", { name: /Codex/i }));
    fireEvent.click(screen.getByRole("tab", { name: /Claude/i }));
    rename(0, "NEW");
    expect(editor.pending()).toEqual({ NEW: "first" });
  });

  test("a typed secret never goes to another secret after a settings read moves the rows", () => {
    const editor = renderProfiles("TOKEN", "OTHER");
    setPassword(0, "first");
    editor.removeFirstInHost();
    expect(password(0).value).toBe("");
    expect(Object.keys(editor.pending())).toEqual([]);
  });

  test("a new secret named constructor requires a typed value", () => {
    const editor = renderProfiles("OTHER");
    rename(0, "constructor");
    expect(password(0).getAttribute("aria-invalid")).toBe("true");
    setPassword(0, "first");
    expect(editor.pending()).toEqual({ constructor: "first" });
  });

  test("a secret with an invalid name becomes pending only after correction", () => {
    const editor = renderProfiles("TOKEN");
    setPassword(0, "first");
    rename(0, "1BAD");
    expect(Object.keys(editor.pending())).toEqual([]);
    rename(0, "VALID");
    expect(editor.pending()).toEqual({ VALID: "first" });
  });

  test("removing a draft profile drops its pending secret changes", () => {
    const editor = renderProfiles();
    fireEvent.click(screen.getByRole("button", { name: "Add Claude profile" }));
    fireEvent.click(screen.getByRole("button", { name: "Add secret" }));
    rename(0, "TOKEN");
    setPassword(0, "first");
    expect(editor.profilesWithChanges()).toHaveLength(1);
    fireEvent.click(screen.getByRole("button", { name: "Remove" }));
    expect(editor.profilesWithChanges()).toEqual([]);
  });

  test("manages plain environment variables and keychain secrets in separate sections", async () => {
    const renderer = renderProfiles();

    try {
      fireEvent.click(screen.getByRole("button", { name: "Add secret" }));
      await waitFor(() => {
        const secretNameInput = screen.getByLabelText<HTMLInputElement>("Secret name");
        expect(document.activeElement === secretNameInput).toBe(true);
      });
      expect(screen.queryByRole("checkbox")).toBeNull();
      expect(screen.getByLabelText<HTMLInputElement>("Secret value for variable").disabled).toBe(
        true,
      );

      fireEvent.change(screen.getByLabelText("Secret name"), {
        target: { value: "API_TOKEN" },
      });
      const secretInput = screen.getByLabelText<HTMLInputElement>("Secret value for API_TOKEN");
      expect(secretInput.disabled).toBe(false);
      fireEvent.change(secretInput, { target: { value: "top-secret" } });
      expect(renderer.pending().API_TOKEN).toBe("top-secret");

      fireEvent.click(screen.getByRole("button", { name: "Add variable" }));
      await waitFor(() => {
        const variableNameInput = screen.getByLabelText<HTMLInputElement>("Variable name");
        expect(document.activeElement === variableNameInput).toBe(true);
      });
      // Variables and secrets each count their rows from 1.
      expect(screen.getByRole("button", { name: "Remove variable 1" })).toBeTruthy();
      fireEvent.change(screen.getByLabelText("Variable name"), {
        target: { value: "api_token" },
      });
      expect(screen.getAllByRole("alert")).toHaveLength(2);
      expect(Object.keys(renderer.pending())).toEqual([]);

      fireEvent.change(screen.getByLabelText("Variable name"), {
        target: { value: "MY_ENV" },
      });
      fireEvent.change(screen.getByLabelText("Value for MY_ENV"), {
        target: { value: "work-mode" },
      });
      expect(screen.queryByRole("alert")).toBeNull();
      expect(renderer.environment()).toEqual([
        { name: "API_TOKEN", secret: true },
        { name: "MY_ENV", secret: false, value: "work-mode" },
      ]);

      fireEvent.click(screen.getByRole("button", { name: "Remove secret API_TOKEN" }));
      expect(renderer.environment()).toEqual([
        { name: "MY_ENV", secret: false, value: "work-mode" },
      ]);
      expect(renderer.pending().API_TOKEN).toBeUndefined();
    } finally {
      renderer.unmount();
    }
  });
});
