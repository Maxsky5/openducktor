import {
  TEST_RUNNER_ID,
  testRunnersList,
} from "@openducktor/frontend-core/test-support/runner-fixture";
import { runnerQueryKeys } from "@openducktor/frontend-core/queries/runners";
import { expect, mock } from "bun:test";
import {
  type AgentRuntimes,
  ANTIGRAVITY_RUNTIME_DESCRIPTOR,
  CLAUDE_RUNTIME_DESCRIPTOR,
  CODEX_RUNTIME_DESCRIPTOR,
  OPENCODE_RUNTIME_DESCRIPTOR,
  type RuntimeExecutableCheck,
} from "@openducktor/contracts";
import type { HostClient } from "@openducktor/host-client";
import type { QueryClient } from "@tanstack/react-query";
import { act, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { ThemeProvider } from "@/components/layout/theme-provider";
import { ClientConnectionProvider } from "@openducktor/frontend-core/connection/client-connection-react";
import { createTestClientConnection } from "@openducktor/frontend-core/test-support/test-client-connection";
import { RuntimeDefinitionsContext } from "@openducktor/frontend-core/app-state/app-state-contexts";
import { WorkspaceStateContext } from "@/state/app-state-contexts";
import { HostRuntimeStatusContext } from "@openducktor/frontend-core/sessions/session-contexts";
import {
  NotificationContext,
  type NotificationContextValue,
} from "@/state/notifications/notification-context";
import { runtimeDefinitionsQueryOptions } from "@openducktor/frontend-core/queries/runtime";
import { settingsSnapshotQueryOptions } from "@openducktor/frontend-core/queries/workspace";
import {
  createHostRuntimeStatusContextValue,
  createSettingsSnapshotFixture,
} from "@/test-utils/shared-test-fixtures";
import type { WorkspaceStateContextValue } from "@/types/state-slices";
import { OnboardingPage } from "./onboarding-page";
import { savedSettingsResult } from "@/test-utils/settings-save-fixtures";

export const runtimeDefinitions = [
  OPENCODE_RUNTIME_DESCRIPTOR,
  CODEX_RUNTIME_DESCRIPTOR,
  CLAUDE_RUNTIME_DESCRIPTOR,
  ANTIGRAVITY_RUNTIME_DESCRIPTOR,
];

const notificationContextValue = {
  deliveryFailure: null,
  getCapability: async () => ({
    platform: "browser" as const,
    supported: true,
    permission: "prompt" as const,
    canGuaranteeSilent: true,
    canOpenSystemSettings: false,
  }),
  requestPermission: async () => {
    throw new Error("Unexpected notification permission request.");
  },
  openSystemSettings: async () => {},
  previewCue: async () => {},
  testInApp: async () => {},
  testOs: async () => ({ status: "shown" as const }),
  registerNavigator: () => () => {},
  sessionStartNotifications: {
    publishSessionStarted: () => {},
    publishSessionError: async () => true,
    markInAppFeedbackHandled: () => {},
    reportFailure: () => {},
  },
} satisfies NotificationContextValue;

export const createCheck = (
  runtimes: AgentRuntimes,
  opencodeOk = false,
): RuntimeExecutableCheck => ({
  runtimes: [
    {
      kind: "opencode",
      path: runtimes.opencode.executablePath,
      ok: opencodeOk,
      version: opencodeOk ? "1.0.0" : null,
      error: opencodeOk ? null : "OpenCode executable is invalid.",
    },
    {
      kind: "codex",
      path: runtimes.codex.executablePath,
      ok: false,
      version: null,
      error: "Codex executable is invalid.",
    },
    {
      kind: "claude",
      path: runtimes.claude.executablePath,
      ok: false,
      version: null,
      error: "Claude executable is invalid.",
    },
    {
      kind: "antigravity",
      path: runtimes.antigravity.executablePath,
      ok: false,
      version: null,
      error: "Antigravity executable is invalid.",
    },
  ],
});

export const createOnboardingTestHarness = () => {
  const mountedViews = new Set<ReturnType<typeof render>>();

  const cleanup = (): void => {
    for (const view of mountedViews) view.unmount();
    mountedViews.clear();
    document.documentElement.classList.remove("light", "dark");
  };

  const renderOnboarding = ({
    runtimes,
    client = {},
    saveSettingsSnapshot = mock(async () => savedSettingsResult()),
    runners = testRunnersList(),
    prefillSettings = true,
    prefillDefinitions = true,
  }: {
    runtimes: AgentRuntimes;
    /** Host commands that the onboarding page may call. */
    client?: Partial<HostClient>;
    saveSettingsSnapshot?: WorkspaceStateContextValue["saveSettingsSnapshot"];
    runners?: ReturnType<typeof testRunnersList>;
    prefillSettings?: boolean;
    prefillDefinitions?: boolean;
  }): QueryClient => {
    const connection = createTestClientConnection({ client });
    const queryClient = connection.queryClient;
    queryClient.setQueryData(runnerQueryKeys.list, runners);
    // ThemeProvider reads server preferences independently of the selected runner's profile settings.
    queryClient.setQueryData(
      settingsSnapshotQueryOptions().queryKey,
      createSettingsSnapshotFixture({ agentRuntimes: runtimes }),
    );
    if (prefillSettings) {
      queryClient.setQueryData(
        settingsSnapshotQueryOptions(TEST_RUNNER_ID).queryKey,
        createSettingsSnapshotFixture({ agentRuntimes: runtimes }),
      );
    }
    if (prefillDefinitions) {
      queryClient.setQueryData(runtimeDefinitionsQueryOptions().queryKey, runtimeDefinitions);
    }
    const workspaceState = {
      isSwitchingWorkspace: false,
      closedWorkspaces: [],
      incompleteRemovals: [],
      closeWorkspace: async () => {},
      removeWorkspace: async () => {},
      reopenWorkspace: async () => {},
      resolveWorkspacePath: async () => ({ kind: "new" }),
      isLoadingBranches: false,
      isSwitchingBranch: false,
      branchSyncDegraded: false,
      workspaces: [],
      activeWorkspace: null,
      branches: [],
      activeBranch: null,
      commitWorkspaceProviderSetup: async () => {
        throw new Error("Not used");
      },
      selectWorkspace: mock(async () => {}),
      reorderWorkspaces: mock(async () => {}),
      refreshBranches: mock(async () => {}),
      switchBranch: mock(async () => {}),
      loadRepoSettings: mock(async () => {
        throw new Error("Not used");
      }),
      detectGithubRepository: mock(async () => null),
      previewSettingsSnapshotRuntime: async () => ({ impact: null }),
      saveSettingsSnapshot,
      saveAgentModelFavorites: mock(async () => []),
    } satisfies WorkspaceStateContextValue;

    const runtimeContextValue = {
      runtimeDefinitions,
      availableRuntimeDefinitions: [],
      agentRuntimes: runtimes,
      isLoadingRuntimeDefinitions: false,
      runtimeDefinitionsError: null,
      refreshRuntimeDefinitions: async () => runtimeDefinitions,
      isLoadingRuntimeSettings: false,
      runtimeSettingsError: null,
      hasRuntimeSettingsSnapshot: true,
      refreshRuntimeSettings: async () => {},
      loadRepoRuntimeCatalog: async () => ({}),
      loadRepoRuntimeFileSearch: async () => [],
    };
    const view = render(
      <ClientConnectionProvider connection={connection}>
        <ThemeProvider>
          <RuntimeDefinitionsContext.Provider value={runtimeContextValue}>
            <HostRuntimeStatusContext value={createHostRuntimeStatusContextValue()}>
              <WorkspaceStateContext value={workspaceState}>
                <NotificationContext.Provider value={notificationContextValue}>
                  <OnboardingPage onComplete={() => {}} />
                </NotificationContext.Provider>
              </WorkspaceStateContext>
            </HostRuntimeStatusContext>
          </RuntimeDefinitionsContext.Provider>
        </ThemeProvider>
      </ClientConnectionProvider>,
    );
    mountedViews.add(view);
    return queryClient;
  };

  return { cleanup, renderOnboarding };
};

export const enterRuntimeStage = async (): Promise<void> => {
  await act(async () => {
    fireEvent.click(screen.getByRole("button", { name: "Configure coding agents" }));
    await Promise.resolve();
    await Promise.resolve();
  });
  await screen.findByRole("heading", { name: "Configure coding agents" });
  await waitFor(() =>
    expect(screen.getByRole<HTMLButtonElement>("button", { name: /Continue/ }).disabled).toBe(
      false,
    ),
  );
};

export const continueFromNotificationsToWorkspace = async (): Promise<void> => {
  await screen.findByRole("heading", {
    name: "Configure notifications",
  });
  fireEvent.click(screen.getByRole("button", { name: "Continue to workspace" }));
  await screen.findByRole("heading", { name: "Open your first workspace" });
};

export const runtimeSection = (label: string): HTMLElement => {
  const section = screen.getByRole("heading", { name: label }).closest("section");
  if (!section) throw new Error(`${label} section is missing`);
  return section;
};

export const opencodeSection = (): HTMLElement => {
  const section = screen.getByRole("heading", { name: "OpenCode" }).closest("section");
  if (!section) throw new Error("OpenCode section is missing");
  return section;
};
