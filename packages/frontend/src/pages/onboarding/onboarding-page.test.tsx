import { testRunnersList } from "@openducktor/frontend-core/test-support/runner-fixture";
import { afterEach, describe, expect, mock, test } from "bun:test";
import { DEFAULT_AGENT_RUNTIMES } from "@openducktor/contracts";
import type { HostClient } from "@openducktor/host-client";
import { act, fireEvent, screen, waitFor, within } from "@testing-library/react";
import { runnerQueryKeys } from "@openducktor/frontend-core/queries/runners";
import {
  continueFromNotificationsToWorkspace,
  createCheck,
  createOnboardingTestHarness,
  enterRuntimeStage,
  opencodeSection,
} from "./onboarding-page.test-support";

const { cleanup, renderOnboarding } = createOnboardingTestHarness();
afterEach(cleanup);

const runtimes = {
  ...DEFAULT_AGENT_RUNTIMES,
  opencode: {
    ...DEFAULT_AGENT_RUNTIMES.opencode,
    enabled: true,
    executablePath: "/valid/opencode",
  },
};
const emptyHome: HostClient["filesystemListDirectory"] = async () => ({
  currentPath: "/home",
  homePath: "/home",
  currentPathIsGitRepo: false,
  parentPath: "/",
  entries: [],
});
const openCloneStep = async () => {
  await enterRuntimeStage();
  await act(async () => {
    fireEvent.click(screen.getByRole("button", { name: "Continue to notifications" }));
  });
  await continueFromNotificationsToWorkspace();
  fireEvent.click(await screen.findByRole("radio", { name: "Clone" }));
};

describe("OnboardingPage", () => {
  test("opens runner registration on an empty server before it offers agent setup", async () => {
    const check = mock(async () => createCheck(DEFAULT_AGENT_RUNTIMES));
    renderOnboarding({
      runtimes: DEFAULT_AGENT_RUNTIMES,
      runners: { ...testRunnersList(), runners: [] },
      client: { runtimeExecutablesCheck: check, runnerTokenList: async () => [] },
    });
    expect(await screen.findByRole("button", { name: "Connect runner" })).toBeTruthy();
    expect(screen.queryByRole("button", { name: "Configure coding agents" })).toBeNull();
    expect(check).not.toHaveBeenCalled();
  });

  test("keeps the step, the draft and the runner while the connection is down", async () => {
    const list = testRunnersList();
    const local = list.runners[0]!;
    const queryClient = renderOnboarding({
      runtimes: DEFAULT_AGENT_RUNTIMES,
      client: { runtimeExecutablesCheck: async () => createCheck(DEFAULT_AGENT_RUNTIMES) },
    });
    let revision = list.revision;
    const show = (runners: typeof list.runners) =>
      act(async () => {
        queryClient.setQueryData(runnerQueryKeys.list, { ...list, revision: ++revision, runners });
        await new Promise((resolve) => setTimeout(resolve, 0));
      });
    await enterRuntimeStage();
    const blocked = (element: HTMLElement) =>
      element.closest<HTMLFieldSetElement>("fieldset")?.disabled;
    const path = () => within(opencodeSection()).getByRole<HTMLInputElement>("textbox");
    fireEvent.change(path(), { target: { value: "/draft/opencode" } });

    await show([{ ...local, status: "offline" }]);
    screen.getByText(/Reconnect This computer/);
    expect(path().value).toBe("/draft/opencode");
    expect(blocked(path())).toBe(true);
    expect(blocked(screen.getByRole("button", { name: /Continue/ }))).toBe(true);

    await show([
      local,
      { ...local, runnerId: crypto.randomUUID(), kind: "remote", displayName: "Studio" },
    ]);
    expect(path().value).toBe("/draft/opencode");
    expect(blocked(path())).toBe(false);

    await show([{ ...local, status: "offline" }]);
    fireEvent.click(screen.getByRole("button", { name: "Choose another runner" }));
    await screen.findByRole("heading", { name: "Where will your agents run?" });
  });

  test("connects one Azure DevOps organization before the first workspace", async () => {
    const connectionId = crypto.randomUUID();
    const open = mock<HostClient["azureOrganizationConnectionOpen"]>(async ({ organization }) => ({
      connectionId,
      organization,
      state: { status: "connected", account: null },
    }));
    renderOnboarding({
      runtimes,
      client: {
        runtimeExecutablesCheck: async () => createCheck(runtimes, true),
        workspaceCatalogGet: async () => ({
          catalogRevision: 1,
          openWorkspaces: [],
          closedWorkspaces: [],
          incompleteRemovals: [],
        }),
        azureOrganizationConnectionOpen: open,
        azureOrganizationConnectionDiscard: async () => {},
        listCloneRepositories: async () => [
          { name: "shop/api", url: "https://dev.azure.com/contoso/shop/_git/api" },
        ],
        filesystemListDirectory: emptyHome,
      },
    });
    await openCloneStep();
    fireEvent.click(screen.getByRole("button", { name: "Azure DevOps" }));
    fireEvent.change(await screen.findByLabelText("Organization"), {
      target: { value: "contoso" },
    });
    expect(screen.queryByRole("radiogroup", { name: "Azure DevOps connection" })).toBeNull();
    expect(open).not.toHaveBeenCalled();
    fireEvent.change(screen.getByLabelText("Personal access token"), { target: { value: "pat" } });
    fireEvent.click(screen.getByRole("button", { name: "Save and validate PAT" }));
    fireEvent.click(await screen.findByRole("option", { name: "shop/api" }));
    await waitFor(() =>
      expect(screen.getByLabelText<HTMLInputElement>("New destination folder").value).toBe(
        "/home/api",
      ),
    );
  });

  test("applies the chosen theme during onboarding and saves it to the host", async () => {
    const setTheme = mock(async () => undefined);

    renderOnboarding({ runtimes: DEFAULT_AGENT_RUNTIMES, client: { setTheme } });
    const header = screen.getByRole("banner");
    const themeTrigger = within(header).getByRole("button", { name: "Theme" });
    await act(async () => {
      fireEvent.click(themeTrigger);
    });

    const darkOption = (await screen.findAllByText("Dark")).at(-1);
    if (!darkOption) {
      throw new Error("Expected the Dark theme option to be rendered");
    }
    await act(async () => {
      fireEvent.click(darkOption);
    });

    await waitFor(() => expect(document.documentElement.classList.contains("dark")).toBe(true));
    expect(setTheme).toHaveBeenCalledWith("dark");
  });

  test("announces the current onboarding step and resets scroll when it changes", async () => {
    renderOnboarding({ runtimes: DEFAULT_AGENT_RUNTIMES });
    const currentStep = () =>
      within(screen.getByRole("navigation", { name: "Onboarding progress" })).getByRole(
        "listitem",
        {
          current: "step",
        },
      );
    expect(currentStep().textContent).toBe("Welcome");
    const onboardingShell = document.querySelector(".onboarding-shell");
    if (!(onboardingShell instanceof HTMLElement)) {
      throw new Error("Onboarding scroll container is missing");
    }
    onboardingShell.scrollTop = 320;

    await act(async () => {
      fireEvent.click(screen.getByRole("button", { name: "Configure coding agents" }));
      await Promise.resolve();
      await Promise.resolve();
    });
    await screen.findByRole("heading", { name: "Configure coding agents" });

    expect(currentStep().textContent).toBe("Coding agents");
    expect(onboardingShell.scrollTop).toBe(0);
  });

  test.each(["successful", "AbortError"])(
    "captures stage changes and clears animation state for %s transitions",
    async (outcome) => {
      const originalDescriptor = Object.getOwnPropertyDescriptor(document, "startViewTransition");
      const capturedHeadings: string[] = [];
      const startViewTransition = mock((update: () => void) => {
        const heading =
          screen.queryByRole("heading", { name: "Set up your local coding workspace" }) ??
          screen.queryByRole("heading", { name: "Configure coding agents" });
        if (!heading) throw new Error("Current onboarding heading is missing");
        capturedHeadings.push(heading.textContent ?? "");
        update();
        return {
          ready:
            outcome === "successful"
              ? Promise.resolve()
              : Promise.reject(new DOMException("Transition was aborted", outcome)),
          updateCallbackDone: Promise.resolve(),
          finished: Promise.resolve(),
        };
      });
      Object.defineProperty(document, "startViewTransition", {
        configurable: true,
        value: startViewTransition,
      });

      try {
        renderOnboarding({ runtimes: DEFAULT_AGENT_RUNTIMES });

        await act(async () => {
          fireEvent.click(screen.getByRole("button", { name: "Configure coding agents" }));
          await Promise.resolve();
          await Promise.resolve();
        });
        await screen.findByRole("heading", { name: "Configure coding agents" });

        await act(async () => {
          fireEvent.click(screen.getByRole("button", { name: "Back" }));
          await Promise.resolve();
        });
        await screen.findByRole("heading", { name: "Set up your local coding workspace" });
        expect(document.body.textContent).toContain("Git repository on this computer");
        expect(document.body.textContent).not.toContain("your runner");

        expect(document.documentElement.classList.contains("onboarding-stage-transition")).toBe(
          false,
        );
        expect(startViewTransition).toHaveBeenCalledTimes(2);
        expect(capturedHeadings).toEqual([
          "Set up your local coding workspace",
          "Configure coding agents",
        ]);
      } finally {
        if (originalDescriptor) {
          Object.defineProperty(document, "startViewTransition", originalDescriptor);
        } else {
          Reflect.deleteProperty(document, "startViewTransition");
        }
      }
    },
  );

  test("keeps coding-agent discovery in the compact stage header", async () => {
    renderOnboarding({ runtimes: DEFAULT_AGENT_RUNTIMES });
    await act(async () => {
      fireEvent.click(screen.getByRole("button", { name: "Configure coding agents" }));
      await Promise.resolve();
      await Promise.resolve();
    });

    const heading = await screen.findByRole("heading", { name: "Configure coding agents" });
    const headerRow = heading.parentElement;
    if (!headerRow) throw new Error("Coding-agent header row is missing");

    expect(within(headerRow).getByRole("button", { name: "Scan for coding agents" })).toBeTruthy();
    expect(screen.getAllByRole("button", { name: "Scan for coding agents" })).toHaveLength(1);
  });
});
