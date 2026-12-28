import { afterEach, describe, expect, mock, test } from "bun:test";
import {
  type AgentRuntimes,
  DEFAULT_AGENT_RUNTIMES,
  type RuntimeExecutableCheck,
  type RuntimeKind,
} from "@openducktor/contracts";
import { act, fireEvent, screen, waitFor, within } from "@testing-library/react";
import type { HostClient } from "@openducktor/host-client";
import { notifyManager } from "@tanstack/react-query";
import {
  runtimeDiscoveryQueryOptions,
  runtimeQueryKeys,
} from "@openducktor/frontend-core/queries/runtime";
import { filesystemQueryKeys } from "@openducktor/frontend-core/queries/filesystem";
import { TEST_RUNNER_ID } from "@openducktor/frontend-core/test-support/runner-fixture";
import { createSettingsSnapshotFixture } from "@/test-utils/shared-test-fixtures";
import {
  createCheck,
  createOnboardingTestHarness,
  continueFromNotificationsToWorkspace,
  enterRuntimeStage,
  opencodeSection,
  runtimeDefinitions,
  runtimeSection,
} from "./onboarding-page.test-support";
import { savedSettingsResult } from "@/test-utils/settings-save-fixtures";

const { cleanup, renderOnboarding } = createOnboardingTestHarness();
afterEach(cleanup);

/** The default runtimes, with each given runtime enabled at its path. */
const enabledRuntimes = (paths: Partial<Record<RuntimeKind, string>>): AgentRuntimes => {
  const runtimes = structuredClone(DEFAULT_AGENT_RUNTIMES);
  for (const { kind } of runtimeDefinitions) {
    const path = paths[kind];
    if (path === undefined) continue;
    runtimes[kind].enabled = true;
    runtimes[kind].executablePath = path;
  }
  return runtimes;
};

const opencodeCheck = (path: string): RuntimeExecutableCheck => ({
  runtimes: [{ kind: "opencode", path, ok: true, version: "1.0.0", error: null }],
});

describe("useOnboardingRuntimeSetup", () => {
  test("keeps runtime cards neutral while exact paths are being checked", async () => {
    const runtimes = enabledRuntimes({
      opencode: "/valid/opencode",
      codex: "/valid/codex",
      claude: "/valid/claude",
      antigravity: "/valid/agy",
    });
    const validation = Promise.withResolvers<RuntimeExecutableCheck>();
    const client: Partial<HostClient> = {};
    client.runtimeExecutablesCheck = mock(async () => validation.promise);

    renderOnboarding({ client, runtimes });
    fireEvent.click(
      screen.getByRole<HTMLButtonElement>("button", { name: "Configure coding agents" }),
    );

    await screen.findByRole("heading", { name: "Configure coding agents" });
    expect(screen.getAllByText("Checking")).toHaveLength(runtimeDefinitions.length);
    expect(screen.queryByText("Unavailable")).toBeNull();
    expect(screen.getAllByText("Checking executable path…")).toHaveLength(
      runtimeDefinitions.length,
    );
    for (const input of screen.getAllByRole("textbox", { name: "Executable path" })) {
      expect(input.getAttribute("aria-invalid")).toBe("false");
    }

    await act(async () => {
      validation.resolve(createCheck(runtimes, true));
    });
    await within(opencodeSection()).findByText("Available");
    expect(within(opencodeSection()).getByText("1.0.0")).toBeTruthy();
  });

  test("uses runtime brand marks and opens Browse in the configured executable directory", async () => {
    const runtimes = enabledRuntimes({ opencode: "/Users/dev/.local/bin/opencode" });
    const queryClient = renderOnboarding({
      client: { runtimeExecutablesCheck: async () => createCheck(runtimes, true) },
      runtimes,
    });
    await enterRuntimeStage();

    for (const definition of runtimeDefinitions) {
      const section = screen.getByRole("heading", { name: definition.label }).closest("section");
      if (!section) throw new Error(`${definition.label} section is missing`);
      const logo = section.querySelector<HTMLElement>(`[data-runtime-logo="${definition.kind}"]`);
      expect(logo?.querySelector("svg")).toBeTruthy();
    }

    const directory = "/Users/dev/.local/bin";
    queryClient.setQueryData(filesystemQueryKeys.directory(TEST_RUNNER_ID, directory, true), {
      currentPath: directory,
      currentPathIsGitRepo: false,
      parentPath: "/Users/dev/.local",
      homePath: "/Users/dev",
      entries: [
        {
          name: "opencode",
          path: `${directory}/opencode`,
          isDirectory: false,
          isGitRepo: false,
        },
      ],
    });
    fireEvent.click(within(opencodeSection()).getByRole("button", { name: "Browse" }));
    const picker = within(screen.getByRole("dialog", { name: "Choose coding agent executable" }));
    expect(picker.getByText(directory)).toBeTruthy();
    expect(picker.getByRole("button", { name: "opencode" })).toBeTruthy();
    await act(async () => fireEvent.click(picker.getByRole("button", { name: "Cancel" })));
  });

  test.each([
    ["workspaceGetSettingsSnapshot", "Settings snapshot failed"],
    ["runtimeDefinitionsList", "Runtime definitions failed"],
  ] as const)("shows and retries a failed %s before a draft exists", async (command, message) => {
    const runtimes = DEFAULT_AGENT_RUNTIMES;
    const validation = Promise.withResolvers<RuntimeExecutableCheck>();
    let attempts = 0;
    const failFirstRead = (readCommand: typeof command): void => {
      if (readCommand !== command) return;
      attempts += 1;
      if (attempts === 1) throw new Error(message);
    };
    const client: Partial<HostClient> = {
      runtimeExecutablesCheck: async () => validation.promise,
      runtimeDefinitionsList: async () => {
        failFirstRead("runtimeDefinitionsList");
        return runtimeDefinitions;
      },
      workspaceGetSettingsSnapshot: async () => {
        failFirstRead("workspaceGetSettingsSnapshot");
        return createSettingsSnapshotFixture({ agentRuntimes: runtimes });
      },
    };

    renderOnboarding({ client, runtimes, prefillSettings: false, prefillDefinitions: false });
    await act(async () => {
      fireEvent.click(
        screen.getByRole<HTMLButtonElement>("button", { name: "Configure coding agents" }),
      );
    });

    await screen.findByText(message);
    expect(screen.queryByLabelText("Loading coding agent settings")).toBeNull();
    await act(async () => {
      fireEvent.click(screen.getByRole<HTMLButtonElement>("button", { name: "Retry" }));
    });

    await waitFor(() => expect(attempts).toBe(2));
    await screen.findByRole("heading", { name: "OpenCode" });
    // The executable check ends after the retried read, so no wait above ends while it lands.
    await act(async () => {
      validation.resolve(createCheck(runtimes));
    });
    await within(opencodeSection()).findByText("OpenCode executable is invalid.");
    await waitFor(() =>
      expect(screen.getByRole<HTMLButtonElement>("button", { name: /Continue/ }).disabled).toBe(
        false,
      ),
    );
  });

  test("keeps runtime controls available after a runtime validation request fails", async () => {
    const runtimes = enabledRuntimes({ opencode: "/valid/opencode" });
    const client: Partial<HostClient> = {};
    client.runtimeExecutablesCheck = mock(async (input) => {
      if (input.mode === "validate" && Object.hasOwn(input.paths, "opencode")) {
        throw new Error("Runtime validation failed");
      }
      return createCheck(runtimes, true);
    });

    renderOnboarding({ client, runtimes });
    await enterRuntimeStage();
    await screen.findByText("Runtime validation failed");
    expect(screen.queryByText("Coding agent setup could not load")).toBeNull();
    expect(
      within(opencodeSection()).getByRole<HTMLInputElement>("textbox", {
        name: "Executable path",
      }).disabled,
    ).toBe(false);
    expect(
      within(opencodeSection()).getByRole<HTMLButtonElement>("switch", { name: "Enabled" })
        .disabled,
    ).toBe(false);
  });

  test("waits for an active runtime validation before checking the latest edited path", async () => {
    const runtimes = enabledRuntimes({ opencode: "/initial/opencode" });
    const initialValidation = Promise.withResolvers<RuntimeExecutableCheck>();
    const latestValidation = Promise.withResolvers<RuntimeExecutableCheck>();
    const opencodePaths: string[] = [];
    const client: Partial<HostClient> = {};
    client.runtimeExecutablesCheck = mock(async (input) => {
      if (input.mode !== "validate") return createCheck(runtimes, true);
      const opencodePath = input.paths.opencode;
      if (opencodePath !== undefined) {
        opencodePaths.push(opencodePath);
        if (opencodePath === "/initial/opencode") return initialValidation.promise;
        return latestValidation.promise;
      }
      return createCheck(runtimes, true);
    });

    try {
      renderOnboarding({ client, runtimes });
      await act(async () => {
        fireEvent.click(
          screen.getByRole<HTMLButtonElement>("button", { name: "Configure coding agents" }),
        );
        await Promise.resolve();
        await Promise.resolve();
      });
      await waitFor(() => expect(opencodePaths).toEqual(["/initial/opencode"]));

      const input = within(opencodeSection()).getByRole("textbox", { name: "Executable path" });
      await act(async () => {
        fireEvent.change(input, { target: { value: "/intermediate/opencode" } });
        fireEvent.change(input, { target: { value: "/latest/opencode" } });
        await Promise.resolve();
      });
      expect(opencodePaths).toEqual(["/initial/opencode"]);

      await act(async () => {
        initialValidation.resolve(opencodeCheck("/initial/opencode"));
        await Promise.resolve();
      });

      await waitFor(() => expect(opencodePaths).toEqual(["/initial/opencode", "/latest/opencode"]));
      expect(opencodePaths).not.toContain("/intermediate/opencode");
      await act(async () => {
        latestValidation.resolve(opencodeCheck("/latest/opencode"));
        await Promise.resolve();
      });
      await within(opencodeSection()).findByText("Available");
    } finally {
      initialValidation.resolve(createCheck(runtimes, true));
      latestValidation.resolve(createCheck(runtimes, true));
    }
    // This flow renders runtime setup and waits for validation updates.
  }, 2_500);

  test("keeps an enabled runtime usable while a disabled runtime check is pending and after it fails", async () => {
    const runtimes = enabledRuntimes({ opencode: "/valid/opencode" });
    runtimes.claude.executablePath = "/slow/claude";
    const claudeValidation = Promise.withResolvers<RuntimeExecutableCheck>();
    const opencodePaths: string[] = [];
    const client: Partial<HostClient> = {};
    client.runtimeExecutablesCheck = mock(async (input) => {
      if (input.mode === "validate" && Object.hasOwn(input.paths, "claude")) {
        return claudeValidation.promise;
      }
      if (input.mode === "validate" && input.paths.opencode !== undefined) {
        opencodePaths.push(input.paths.opencode);
        return opencodeCheck(input.paths.opencode);
      }
      return createCheck(runtimes, true);
    });

    try {
      const queryClient = renderOnboarding({ client, runtimes });
      await act(async () =>
        fireEvent.click(screen.getByRole("button", { name: "Configure coding agents" })),
      );
      const opencode = within(opencodeSection());
      await opencode.findByText("Available");
      const continueButton = screen.getByRole<HTMLButtonElement>("button", { name: /Continue/ });
      const claudeCheck = runtimeQueryKeys.executable(
        TEST_RUNNER_ID,
        "claude",
        runtimes.claude.executablePath,
      );

      expect(continueButton.disabled).toBe(false);
      expect(queryClient.getQueryState(claudeCheck)?.fetchStatus).toBe("fetching");
      await act(async () => {
        fireEvent.change(opencode.getByRole("textbox", { name: "Executable path" }), {
          target: { value: "/updated/opencode" },
        });
      });
      expect(opencodePaths).toEqual(["/valid/opencode", "/updated/opencode"]);
      await opencode.findByText("Available");

      const failure = new Error("Disabled Claude validation failed");
      await act(async () => claudeValidation.reject(failure));
      expect(queryClient.getQueryState(claudeCheck)?.error).toBe(failure);
      // The query tells the page in a timer. Let the failure reach the page before the checks below.
      await act(async () => {
        await new Promise<void>((resolve) => notifyManager.schedule(resolve));
      });
      expect(continueButton.disabled).toBe(false);
      expect(screen.queryByText(failure.message)).toBeNull();
    } finally {
      claudeValidation.resolve(createCheck(runtimes, true));
    }
  });

  test("keeps Continue available after an optional runtime rediscovery fails", async () => {
    const runtimes = enabledRuntimes({ opencode: "/valid/opencode" });
    const saveSettingsSnapshot = mock(async () => savedSettingsResult());
    let discoveryAttempts = 0;
    const client: Partial<HostClient> = {};
    client.runtimeExecutablesCheck = mock(async (input) => {
      if (input.mode === "discover") {
        discoveryAttempts += 1;
        if (discoveryAttempts === 1) throw new Error("Runtime discovery failed");
      }
      return createCheck(runtimes, true);
    });

    renderOnboarding({ client, runtimes, saveSettingsSnapshot });
    await enterRuntimeStage();
    await within(opencodeSection()).findByText("Available");

    await act(async () => {
      fireEvent.click(
        screen.getByRole<HTMLButtonElement>("button", { name: "Scan for coding agents" }),
      );
    });
    await screen.findByText("Runtime discovery failed");

    expect(screen.getByRole<HTMLButtonElement>("button", { name: /Continue/ }).disabled).toBe(
      false,
    );
    await act(async () => {
      fireEvent.click(screen.getByRole("button", { name: /Continue/ }));
    });
    await continueFromNotificationsToWorkspace();
    expect(saveSettingsSnapshot).toHaveBeenCalledTimes(1);
    // This flow renders runtime setup and waits for validation updates.
  }, 2_500);

  test("locks runtime edits during discovery and applies the cached result for the new path", async () => {
    const runtimes = enabledRuntimes({ opencode: "/valid/opencode" });
    const discovered = createCheck(
      {
        ...runtimes,
        opencode: { ...runtimes.opencode, executablePath: "/discovered/opencode" },
      },
      true,
    );
    const discovery = Promise.withResolvers<RuntimeExecutableCheck>();
    const check = mock<HostClient["runtimeExecutablesCheck"]>(async (input) => {
      if (input.mode === "discover") return discovery.promise;
      const checkedRuntimes = {
        ...runtimes,
        opencode: {
          ...runtimes.opencode,
          executablePath: input.paths?.opencode ?? runtimes.opencode.executablePath,
        },
      };
      return createCheck(checkedRuntimes, true);
    });

    const queryClient = renderOnboarding({ client: { runtimeExecutablesCheck: check }, runtimes });
    const queryKey = runtimeDiscoveryQueryOptions(TEST_RUNNER_ID).queryKey;
    try {
      await enterRuntimeStage();
      const opencode = within(opencodeSection());
      await opencode.findByText("Available");
      check.mockClear();
      await act(async () => {
        fireEvent.click(screen.getByRole("button", { name: "Scan for coding agents" }));
      });
      expect(screen.getByRole("button", { name: "Scanning..." })).toHaveProperty("disabled", true);
      expect(queryClient.getQueryState(queryKey)?.fetchStatus).toBe("fetching");

      const pathInput = opencode.getByRole<HTMLInputElement>("textbox", {
        name: "Executable path",
      });
      const enabled = opencode.getByRole("switch", { name: "Enabled" });
      expect(pathInput.disabled).toBe(true);
      expect(enabled).toHaveProperty("disabled", true);
      expect(opencode.getByRole("button", { name: "Browse" })).toHaveProperty("disabled", true);
      expect(screen.getByRole("button", { name: "Back" })).toHaveProperty("disabled", true);
      expect(screen.getByRole("button", { name: /Continue/ })).toHaveProperty("disabled", true);

      await act(async () => discovery.resolve(discovered));
      expect(queryClient.getQueryData(queryKey)).toEqual(discovered);
      expect(pathInput.value).toBe("/discovered/opencode");
      expect(pathInput.disabled).toBe(false);
      expect(opencode.getByText("Available")).toBeTruthy();
      expect(check.mock.calls.map(([request]) => request.mode)).toEqual(["discover"]);
    } finally {
      discovery.resolve(discovered);
    }
  });

  test("fills the Antigravity path from discovery but leaves the runtime off", async () => {
    const runtimes = structuredClone(DEFAULT_AGENT_RUNTIMES);
    const client: Partial<HostClient> = {};
    client.runtimeExecutablesCheck = mock(async (input) => {
      const check = createCheck(runtimes, true);
      if (input.mode !== "discover") return check;
      return {
        runtimes: check.runtimes.map((row) =>
          row.kind === "antigravity"
            ? { ...row, path: "/found/agy", ok: true, version: "1.5.14", error: null }
            : row,
        ),
      };
    });

    renderOnboarding({ client, runtimes });
    await enterRuntimeStage();
    await act(async () => {
      fireEvent.click(
        screen.getByRole<HTMLButtonElement>("button", { name: "Scan for coding agents" }),
      );
    });

    await waitFor(() =>
      expect(
        screen.getByLabelText<HTMLInputElement>("Executable path", {
          selector: "#runtime-executable-antigravity",
        }).value,
      ).toBe("/found/agy"),
    );
    expect(
      within(runtimeSection("Antigravity"))
        .getByRole<HTMLButtonElement>("switch", { name: "Enabled" })
        .getAttribute("aria-checked"),
    ).toBe("false");
    expect(
      within(opencodeSection())
        .getByRole<HTMLButtonElement>("switch", { name: "Enabled" })
        .getAttribute("aria-checked"),
    ).toBe("true");
  });

  test("shows fresh discovery status when a runtime changes at the same path", async () => {
    const runtimes = enabledRuntimes({ opencode: "/tools/opencode" });
    const client: Partial<HostClient> = {};
    client.runtimeExecutablesCheck = mock(async (input) =>
      input.mode === "discover" ? createCheck(runtimes, true) : createCheck(runtimes, false),
    );

    renderOnboarding({ client, runtimes });
    await enterRuntimeStage();
    await within(opencodeSection()).findByText("Needs attention");
    await act(async () => {
      fireEvent.click(
        screen.getByRole<HTMLButtonElement>("button", { name: "Scan for coding agents" }),
      );
    });

    await within(opencodeSection()).findByText("Available");
    expect(within(opencodeSection()).getByText("1.0.0")).toBeTruthy();
  });

  test("shows the update steps and found version of an incompatible runtime", async () => {
    const runtimes = enabledRuntimes({ opencode: "/tools/opencode" });
    const error =
      "OpenCode at '/tools/opencode' is not compatible with OpenDucktor. OpenDucktor needs OpenCode 2 or later. Run `opencode upgrade`, or select another OpenCode executable. Then try again.";
    const client: Partial<HostClient> = {};
    client.runtimeExecutablesCheck = mock(async () => {
      const check = createCheck(runtimes);
      return {
        runtimes: check.runtimes.map((row) =>
          row.kind === "opencode" ? { ...row, version: "1.0.0", error } : row,
        ),
      };
    });

    renderOnboarding({ client, runtimes });
    await enterRuntimeStage();

    await within(opencodeSection()).findByText("Needs attention");
    const status = document.getElementById("runtime-executable-opencode-status");
    expect(status?.textContent).toContain(error.replaceAll("`", ""));
    expect(within(opencodeSection()).getByText("opencode upgrade").tagName).toBe("CODE");
    expect(within(opencodeSection()).getByText("Found version: 1.0.0")).toBeTruthy();
  });

  test("shows a disabled runtime that fails its check as unavailable, not missing", async () => {
    const runtimes = structuredClone(DEFAULT_AGENT_RUNTIMES);
    runtimes.opencode.executablePath = "/tools/opencode";
    const client: Partial<HostClient> = {};
    client.runtimeExecutablesCheck = mock(async () => createCheck(runtimes));

    renderOnboarding({ client, runtimes });
    await enterRuntimeStage();

    await within(opencodeSection()).findByText("Unavailable");
    expect(within(opencodeSection()).queryByText("Not found")).toBeNull();
  });

  test("blocks Continue while a changed path is being checked and rejects the new invalid path", async () => {
    const initialRuntimes = enabledRuntimes({ opencode: "/valid/opencode" });
    const invalidCheck = Promise.withResolvers<RuntimeExecutableCheck>();
    const runtimeExecutablesCheck = mock(async (input) => {
      if (input.mode === "validate" && input.paths.opencode === "/invalid/opencode") {
        return invalidCheck.promise;
      }
      return createCheck(initialRuntimes, true);
    });
    const saveSettingsSnapshot = mock(async () => savedSettingsResult());
    const client: Partial<HostClient> = {};
    client.runtimeExecutablesCheck = runtimeExecutablesCheck;

    renderOnboarding({ client, runtimes: initialRuntimes, saveSettingsSnapshot });
    await enterRuntimeStage();
    await within(opencodeSection()).findByText("Available");

    fireEvent.change(
      screen.getByLabelText<HTMLInputElement>("Executable path", {
        selector: "#runtime-executable-opencode",
      }),
      {
        target: { value: "/invalid/opencode" },
      },
    );

    expect(screen.getByRole<HTMLButtonElement>("button", { name: /Continue/ }).disabled).toBe(true);
    expect(within(opencodeSection()).queryByText("Available")).toBeNull();
    await act(async () => {
      invalidCheck.resolve(
        createCheck(
          {
            ...initialRuntimes,
            opencode: {
              defaults: { rules: [] },
              roleOverrides: {},
              enabled: true,
              executablePath: "/invalid/opencode",
            },
          },
          false,
        ),
      );
    });
    await waitFor(() =>
      expect(screen.getByRole<HTMLButtonElement>("button", { name: /Continue/ }).disabled).toBe(
        false,
      ),
    );
    fireEvent.click(screen.getByRole<HTMLButtonElement>("button", { name: /Continue/ }));

    expect(screen.getAllByText("OpenCode executable is invalid.").length).toBeGreaterThan(0);
    expect(saveSettingsSnapshot).not.toHaveBeenCalled();
    expect(document.activeElement).toBe(
      screen.getByLabelText<HTMLInputElement>("Executable path", {
        selector: "#runtime-executable-opencode",
      }),
    );
  });

  test("checks only the runtime whose executable path changed", async () => {
    const runtimes = enabledRuntimes({
      opencode: "/valid/opencode",
      codex: "/valid/codex",
      claude: "/valid/claude",
    });
    const requests: RuntimeKind[][] = [];
    const changedCheck = Promise.withResolvers<RuntimeExecutableCheck>();
    const client: Partial<HostClient> = {};
    client.runtimeExecutablesCheck = mock(async (input) => {
      if (input.mode !== "validate") return createCheck(runtimes, true);
      const kinds = runtimeDefinitions
        .map((definition) => definition.kind)
        .filter((kind) => kind in input.paths);
      requests.push(kinds);
      if (input.paths.opencode === "/changed/opencode") return changedCheck.promise;
      return {
        runtimes: kinds.map((kind) => ({
          kind,
          path: input.paths[kind] ?? "",
          ok: true,
          version: `${kind} 1.0.0`,
          error: null,
        })),
      };
    });

    renderOnboarding({ client, runtimes });
    await enterRuntimeStage();
    requests.length = 0;

    fireEvent.change(
      screen.getByLabelText<HTMLInputElement>("Executable path", {
        selector: "#runtime-executable-opencode",
      }),
      { target: { value: "/changed/opencode" } },
    );

    await within(opencodeSection()).findByText("Checking");
    expect(requests).toEqual([["opencode"]]);
    const codexSection = screen.getByRole("heading", { name: "Codex" }).closest("section");
    if (!codexSection) throw new Error("Codex section is missing");
    expect(within(codexSection).queryByText("Checking")).toBeNull();

    await act(async () => {
      changedCheck.resolve(opencodeCheck("/changed/opencode"));
    });
    await within(opencodeSection()).findByText("1.0.0");
    expect(within(opencodeSection()).queryByText(/\/changed\/opencode/)).toBeNull();
  });

  test("auto-enables a valid custom path unless the user changed the switch", async () => {
    const runtimes = DEFAULT_AGENT_RUNTIMES;
    const client: Partial<HostClient> = {};
    client.runtimeExecutablesCheck = mock(async (input) => {
      if (input.mode !== "validate") return createCheck(runtimes);
      const kinds = runtimeDefinitions
        .map((definition) => definition.kind)
        .filter((kind) => kind in input.paths);
      return {
        runtimes: kinds.map((kind) => {
          const path = input.paths[kind] ?? "";
          const ok = kind === "opencode" && path.startsWith("/custom/");
          return {
            kind,
            path,
            ok,
            version: ok ? "1.0.0" : null,
            error: ok ? null : `${kind} executable is invalid.`,
          };
        }),
      };
    });

    renderOnboarding({ client, runtimes });
    await enterRuntimeStage();
    const pathInput = screen.getByLabelText<HTMLInputElement>("Executable path", {
      selector: "#runtime-executable-opencode",
    });
    const enabledSwitch = within(opencodeSection()).getByRole<HTMLButtonElement>("switch", {
      name: "Enabled",
    });

    fireEvent.change(pathInput, { target: { value: "/custom/opencode" } });
    await waitFor(() => expect(enabledSwitch.getAttribute("aria-checked")).toBe("true"));
    fireEvent.click(enabledSwitch);
    expect(enabledSwitch.getAttribute("aria-checked")).toBe("false");
    fireEvent.change(pathInput, { target: { value: "/custom/opencode-v2" } });
    await within(opencodeSection()).findByText("1.0.0");
    expect(within(opencodeSection()).queryByText(/\/custom\/opencode-v2/)).toBeNull();
    expect(enabledSwitch.getAttribute("aria-checked")).toBe("false");
  });

  test("preserves the user-entered path when validation resolves another executable path", async () => {
    const runtimes = DEFAULT_AGENT_RUNTIMES;
    const client: Partial<HostClient> = {};
    client.runtimeExecutablesCheck = mock(async (input) => {
      if (input.mode !== "validate") return createCheck(runtimes);
      const kinds = runtimeDefinitions
        .map((definition) => definition.kind)
        .filter((kind) => kind in input.paths);
      return {
        runtimes: kinds.map((kind) => {
          const requestedPath = input.paths[kind] ?? "";
          const ok = kind === "opencode" && requestedPath === "~/.local/bin/opencode";
          return {
            kind,
            path: ok ? "/Users/dev/.local/bin/opencode" : requestedPath,
            ok,
            version: ok ? "1.0.0" : null,
            error: ok ? null : `${kind} executable is invalid.`,
          };
        }),
      };
    });

    renderOnboarding({ client, runtimes });
    await enterRuntimeStage();
    const pathInput = screen.getByLabelText<HTMLInputElement>("Executable path", {
      selector: "#runtime-executable-opencode",
    });

    fireEvent.change(pathInput, { target: { value: "~/.local/bin/opencode" } });

    await within(opencodeSection()).findByText("1.0.0");
    expect(pathInput.value).toBe("~/.local/bin/opencode");
    expect(
      within(opencodeSection())
        .getByRole<HTMLButtonElement>("switch", { name: "Enabled" })
        .getAttribute("aria-checked"),
    ).toBe("true");
  });

  // This test renders and visits three onboarding stages before it checks Back navigation.
  test("keeps the runtime step on save failure and supports retry, Workspace, and Back", async () => {
    const runtimes = DEFAULT_AGENT_RUNTIMES;
    let saveCalls = 0;
    const saveSettingsSnapshot = mock(async () => {
      saveCalls += 1;
      if (saveCalls === 1) throw new Error("Settings write failed");
      return savedSettingsResult();
    });
    const client: Partial<HostClient> = {};
    client.runtimeExecutablesCheck = mock(async () => createCheck(runtimes));

    renderOnboarding({ client, runtimes, saveSettingsSnapshot });
    await enterRuntimeStage();
    await waitFor(() =>
      expect(screen.getByRole<HTMLButtonElement>("button", { name: /Continue/ }).disabled).toBe(
        false,
      ),
    );
    fireEvent.click(screen.getByRole<HTMLButtonElement>("button", { name: /Continue/ }));
    await screen.findByRole("dialog", { name: "Continue without a coding agent?" });
    fireEvent.click(
      screen.getByRole<HTMLButtonElement>("button", { name: "Continue without a coding agent" }),
    );
    const saveError = await screen.findByText("Settings write failed");
    expect(screen.getByText("Configure coding agents")).toBeTruthy();
    expect(screen.queryByRole("dialog", { name: "Continue without a coding agent?" })).toBeNull();
    expect(document.activeElement).toBe(saveError);

    fireEvent.click(screen.getByRole<HTMLButtonElement>("button", { name: /Continue/ }));
    await screen.findByRole("dialog", { name: "Continue without a coding agent?" });
    await act(async () => {
      fireEvent.click(screen.getByRole("button", { name: "Continue without a coding agent" }));
    });
    await continueFromNotificationsToWorkspace();
    fireEvent.click(screen.getByRole<HTMLButtonElement>("button", { name: /Back/ }));
    await screen.findByRole("heading", { name: "Configure notifications" });
    fireEvent.click(screen.getByRole<HTMLButtonElement>("button", { name: /Back/ }));
    expect(screen.getByRole("heading", { name: "Configure coding agents" })).toBeTruthy();
    expect(saveSettingsSnapshot).toHaveBeenCalledTimes(2);
  }, 5_000);

  // This test renders the full coding-agent form and waits for an async save.
  test("keeps the coding-agent form visually stable while save is pending", async () => {
    const runtimes = enabledRuntimes({
      opencode: "/valid/opencode",
      codex: "/valid/codex",
      claude: "/valid/claude",
    });
    const availableCheck: RuntimeExecutableCheck = {
      runtimes: runtimeDefinitions.map(({ kind }) => ({
        kind,
        path: runtimes[kind].executablePath,
        ok: true,
        version: `${kind} 1.0.0`,
        error: null,
      })),
    };
    const save = Promise.withResolvers<void>();
    const saveSettingsSnapshot = mock(async () => {
      await save.promise;
      return savedSettingsResult();
    });
    const client: Partial<HostClient> = {};
    client.runtimeExecutablesCheck = mock(async () => availableCheck);

    renderOnboarding({ client, runtimes, saveSettingsSnapshot });
    await enterRuntimeStage();
    await waitFor(() =>
      expect(screen.getAllByText("Available")).toHaveLength(runtimeDefinitions.length),
    );

    const heading = screen.getByRole("heading", { name: "Configure coding agents" });
    const stage = heading.closest('[data-slot="card"]');
    const pathInput = screen.getByLabelText<HTMLInputElement>("Executable path", {
      selector: "#runtime-executable-opencode",
    });
    const enabledSwitch = within(opencodeSection()).getByRole<HTMLButtonElement>("switch", {
      name: "Enabled",
    });
    const scanButton = screen.getByRole<HTMLButtonElement>("button", {
      name: "Scan for coding agents",
    });
    const continueButton = screen.getByRole<HTMLButtonElement>("button", {
      name: "Continue to notifications",
    });

    await act(async () => {
      fireEvent.click(continueButton);
      await Promise.resolve();
    });
    await waitFor(() => expect(saveSettingsSnapshot).toHaveBeenCalledTimes(1));

    expect(stage?.hasAttribute("inert")).toBe(true);
    expect(stage?.textContent?.match(/Available/g)).toHaveLength(runtimeDefinitions.length);
    expect(stage?.textContent).not.toContain("Checking");
    expect(pathInput.disabled).toBe(false);
    expect(enabledSwitch.disabled).toBe(false);
    expect(scanButton.disabled).toBe(false);
    expect(continueButton.disabled).toBe(true);
    expect(screen.getByRole<HTMLButtonElement>("button", { name: "Saving coding agents..." })).toBe(
      continueButton,
    );

    await act(async () => save.resolve());
    await continueFromNotificationsToWorkspace();
  }, 5_000);

  test("submits the no-runtime confirmation only once while saving", async () => {
    const runtimes = DEFAULT_AGENT_RUNTIMES;
    const save = Promise.withResolvers<void>();
    const saveSettingsSnapshot = mock(async () => {
      await save.promise;
      return savedSettingsResult();
    });
    const client: Partial<HostClient> = {};
    client.runtimeExecutablesCheck = mock(async () => createCheck(runtimes));

    renderOnboarding({ client, runtimes, saveSettingsSnapshot });
    await enterRuntimeStage();
    fireEvent.click(screen.getByRole<HTMLButtonElement>("button", { name: /Continue/ }));
    await screen.findByRole("dialog", { name: "Continue without a coding agent?" });

    const confirmButton = screen.getByRole<HTMLButtonElement>("button", {
      name: "Continue without a coding agent",
    });
    fireEvent.click(confirmButton);
    fireEvent.click(confirmButton);

    expect(saveSettingsSnapshot).toHaveBeenCalledTimes(1);
    expect(screen.getByRole<HTMLButtonElement>("button", { name: "Saving…" }).disabled).toBe(true);
    expect(screen.getByRole<HTMLButtonElement>("button", { name: "Cancel" }).disabled).toBe(true);

    await act(async () => save.resolve());
    await continueFromNotificationsToWorkspace();
    // This test renders the confirmation dialog through a pending save.
  }, 2_500);

  test("keeps the no-runtime warning visible after confirmation is cancelled", async () => {
    const runtimes = DEFAULT_AGENT_RUNTIMES;
    const client: Partial<HostClient> = {};
    client.runtimeExecutablesCheck = mock(async () => createCheck(runtimes));

    renderOnboarding({ client, runtimes });
    await enterRuntimeStage();
    fireEvent.click(screen.getByRole<HTMLButtonElement>("button", { name: /Continue/ }));
    await screen.findByRole("dialog", { name: "Continue without a coding agent?" });

    fireEvent.click(await screen.findByRole<HTMLButtonElement>("button", { name: "Cancel" }));

    expect(screen.queryByRole("dialog", { name: "Continue without a coding agent?" })).toBeNull();
    expect(
      screen.getByText(
        "Agent sessions will not work until you configure and enable a valid coding agent in Settings.",
      ),
    ).toBeTruthy();
  });
});
