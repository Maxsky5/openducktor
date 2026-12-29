import { expect, mock, test } from "bun:test";
import { testWorkspaceRecordCheckouts } from "@openducktor/frontend-core/test-support/runner-fixture";
import type { NotificationNavigationTarget, WorkspaceRecord } from "@openducktor/contracts";
import { ClientConnectionProvider } from "@openducktor/frontend-core/connection/client-connection-react";
import { createTestClientConnection } from "@openducktor/frontend-core/test-support/test-client-connection";
import { act, fireEvent, render, screen, waitFor } from "@testing-library/react";
import type { ReactElement, ReactNode } from "react";
import { MemoryRouter, useLocation } from "react-router";
import { SettingsModalProvider } from "@/components/features/settings/settings-modal";
import { WorkspacePreviewTransitionGuardProvider } from "@/components/layout/workspace-preview-transition-guard";
import { DirtyFileTabs } from "@/test-utils/dirty-file-tabs";
import { WorkspaceStateContext } from "@/state/app-state-contexts";
import {
  NotificationContext,
  type NotificationContextValue,
} from "@/state/notifications/notification-context";
import type { WorkspaceStateContextValue } from "@/types/state-slices";
import { createWireTaskCardFixture } from "@/test-utils/shared-test-fixtures";
import { NotificationNavigationRegistrar } from "./notification-navigation";
import {
  type WorkspaceDialogRequest,
  WorkspaceDialogsContext,
} from "@/components/layout/workspace-dialogs-context";

/** The registrar on the Sessions page of workspace `first`, with workspace `second` loaded. */
const renderRegistrar = (
  connection: ReturnType<typeof createTestClientConnection>,
  children: ReactNode,
) => {
  const selectWorkspace = mock(async (_workspaceId: string) => {});
  const openWorkspaceDialog = mock((_request: WorkspaceDialogRequest) => {});
  let navigateToNotification: ((target: NotificationNavigationTarget) => Promise<void>) | undefined;

  const workspace = {
    workspaceId: "second",
    workspaceName: "Second",
    abbreviation: null,
    tileColor: null,
    iconDataUrl: undefined,
    isActive: false,
    checkouts: testWorkspaceRecordCheckouts("/second"),
  } satisfies WorkspaceRecord;
  const workspaceState = {
    activeWorkspace: null,
    workspaces: [workspace],
    branches: [],
    activeBranch: null,
    isSwitchingWorkspace: false,
    closedWorkspaces: [],
    incompleteRemovals: [],
    closeWorkspace: async () => {},
    removeWorkspace: async () => {},
    reopenWorkspace: async () => {},
    resolveWorkspacePath: async () => ({ kind: "new" as const }),
    isLoadingBranches: false,
    isSwitchingBranch: false,
    branchSyncDegraded: false,
    commitWorkspaceProviderSetup: async () => {
      throw new Error("Not used");
    },
    selectWorkspace,
    reorderWorkspaces: async () => {},
    refreshBranches: async () => {},
    switchBranch: async () => {},
    loadRepoSettings: async () => {
      throw new Error("Not used in this test");
    },
    detectGithubRepository: async () => null,
    previewSettingsSnapshotRuntime: async () => ({ impact: null }),
    saveSettingsSnapshot: async () => ({
      type: "saved" as const,
      shared: "saved" as const,
      preferences: "saved" as const,
      workspaces: [],
      runtimeApplications: [],
      refreshError: null,
    }),
    saveAgentModelFavorites: async () => {
      throw new Error("Not used in this test");
    },
  } satisfies WorkspaceStateContextValue;
  const notificationContext = {
    deliveryFailure: null,
    getCapability: async () => ({
      platform: "unavailable" as const,
      supported: false,
      permission: "not_applicable" as const,
      canGuaranteeSilent: false,
      canOpenSystemSettings: false,
    }),
    requestPermission: async () => {
      throw new Error("Unexpected notification permission request.");
    },
    openSystemSettings: async () => {},
    previewCue: async () => {},
    testInApp: async () => {},
    testOs: async () => ({ status: "shown" as const }),
    registerNavigator: (navigator: NonNullable<typeof navigateToNotification>) => {
      navigateToNotification = navigator;
      return () => (navigateToNotification = undefined);
    },
    sessionStartNotifications: {
      publishSessionStarted: () => {},
      publishSessionError: async () => true,
      markInAppFeedbackHandled: () => {},
      reportFailure: () => {},
    },
  } satisfies NotificationContextValue;

  const view = render(
    <MemoryRouter initialEntries={["/sessions?workspace=first&kind=workspace&session=first"]}>
      <ClientConnectionProvider connection={connection}>
        <WorkspaceStateContext.Provider value={workspaceState}>
          <NotificationContext.Provider value={notificationContext}>
            <SettingsModalProvider>
              <WorkspacePreviewTransitionGuardProvider>
                <WorkspaceDialogsContext value={{ openWorkspaceDialog }}>
                  {children}
                  <NotificationNavigationRegistrar />
                </WorkspaceDialogsContext>
              </WorkspacePreviewTransitionGuardProvider>
            </SettingsModalProvider>
          </NotificationContext.Provider>
        </WorkspaceStateContext.Provider>
      </ClientConnectionProvider>
    </MemoryRouter>,
  );

  return {
    view,
    selectWorkspace,
    openWorkspaceDialog,
    navigate: (target: NotificationNavigationTarget) => {
      if (!navigateToNotification) throw new Error("The registrar did not register.");
      return navigateToNotification(target);
    },
    registered: () => navigateToNotification !== undefined,
  };
};

test("notification workspace selection keeps the draft on cancel and failure", async () => {
  const connection = createTestClientConnection({
    client: { tasksListAll: async () => [createWireTaskCardFixture({ id: "task-1" })] },
  });
  const { view, selectWorkspace, navigate, registered } = renderRegistrar(
    connection,
    <DirtyFileTabs rootPath="/first" />,
  );
  try {
    await waitFor(() => expect(registered()).toBe(true));
    fireEvent.click(screen.getByRole("button", { name: "Edit draft" }));
    let navigation: Promise<void> | undefined;
    await act(async () => {
      navigation = navigate({
        type: "kanban_task",
        workspaceId: "second",
        taskId: "task-1",
      });
      await Promise.resolve();
    });
    await waitFor(() => expect(screen.getByTestId("pending-discard").textContent).toBe("true"));
    expect(selectWorkspace).not.toHaveBeenCalled();

    await act(async () => {
      fireEvent.click(screen.getByRole("button", { name: "Keep editing" }));
      await navigation;
    });
    expect(selectWorkspace).not.toHaveBeenCalled();
    expect(screen.getByTestId("draft").textContent).toBe("draft.ts");

    selectWorkspace.mockImplementationOnce(async () => {
      throw new Error("Selection failed");
    });
    await act(async () => {
      navigation = navigate({
        type: "kanban_task",
        workspaceId: "second",
        taskId: "task-1",
      });
      await Promise.resolve();
    });
    await waitFor(() => expect(screen.getByTestId("pending-discard").textContent).toBe("true"));
    fireEvent.click(screen.getByRole("button", { name: "Discard draft" }));
    await act(async () => {
      await navigation;
    });
    expect(selectWorkspace).toHaveBeenCalledWith("second");
    expect(screen.getByTestId("draft").textContent).toBe("draft.ts");
  } finally {
    view.unmount();
    await connection.dispose();
  }
});

/** Shows the location with its key, which changes at each navigation. */
function LocationProbe(): ReactElement {
  const location = useLocation();
  return (
    <output data-testid="location">{`${location.key} ${location.pathname}${location.search}`}</output>
  );
}

test("Session archived of another workspace opens its archived session and keeps the address", async () => {
  const connection = createTestClientConnection();
  const { view, selectWorkspace, openWorkspaceDialog, navigate, registered } = renderRegistrar(
    connection,
    <LocationProbe />,
  );
  try {
    await waitFor(() => expect(registered()).toBe(true));
    const before = screen.getByTestId("location").textContent;

    await act(async () => {
      await navigate({
        type: "archived_workspace_session",
        workspaceId: "second",
        sessionId: "chat-1",
      });
    });

    expect(selectWorkspace).toHaveBeenCalledWith("second");
    expect(openWorkspaceDialog.mock.calls[0]?.[0]).toMatchObject({
      kind: "archived_chats",
      workspace: { workspaceId: "second" },
      sessionId: "chat-1",
    });
    // A push of the old address would make the Sessions page select workspace `first` again.
    expect(screen.getByTestId("location").textContent).toBe(before);
  } finally {
    view.unmount();
    await connection.dispose();
  }
});
