import "@openducktor/frontend-core/test-support/dom-environment";
import { UNUSED_NO_PROJECT_WORKSPACE } from "@openducktor/frontend-core/workspaces/workspace-functions";
import { ActiveWorkspaceContext } from "@openducktor/frontend-core/app-state/app-state-contexts";
import { ClientConnectionProvider } from "@openducktor/frontend-core/connection/client-connection-react";
import {
  settingsSnapshotQueryOptions,
  workspaceListQueryOptions,
} from "@openducktor/frontend-core/queries/workspace";
import { SessionReadStateProvider } from "@openducktor/frontend-core/sessions/navigation/session-read-state";
import { VisibleSessionTargetProvider } from "@openducktor/frontend-core/sessions/navigation/visible-session-target";
import { agentSessionRecordFixture } from "@openducktor/frontend-core/test-support/agent-session-record-fixture";
import { createAppVisibilityFake } from "@openducktor/frontend-core/test-support/app-visibility-fake";
import {
  createSettingsSnapshotFixture,
  createWireTaskCardFixture,
  createWorkspaceActivityObserverStub,
  createWorkspaceRecordFixture,
} from "@openducktor/frontend-core/test-support/shared-test-fixtures";
import { createTestClientConnection } from "@openducktor/frontend-core/test-support/test-client-connection";
import { WorkspaceActivityContext } from "@openducktor/frontend-core/workspace-activity/workspace-activity-context";
import { act, renderHook, waitFor } from "@testing-library/react";
import { expect, test } from "bun:test";
import { type PropsWithChildren, useLayoutEffect } from "react";
import { WorkspaceSelectionProvider } from "@/composition/workspace-selection";
import { NeedsYouCountProvider } from "./needs-you-count";
import {
  SessionNavigationProvider,
  useAllSessionNavigation,
  useSessionListGrouping,
} from "./session-navigation-provider";

const navigationWrapper = (
  connection: ReturnType<typeof createTestClientConnection>,
  observer: ReturnType<typeof createWorkspaceActivityObserverStub>,
) => {
  const visibility = createAppVisibilityFake();
  return ({ children }: PropsWithChildren) => (
    <ClientConnectionProvider connection={connection}>
      <ActiveWorkspaceContext value={{ activeWorkspace: null, setActiveWorkspace: () => {} }}>
        <WorkspaceSelectionProvider>
          <WorkspaceActivityContext value={observer}>
            <VisibleSessionTargetProvider>
              <SessionReadStateProvider visibility={visibility}>
                <NeedsYouCountProvider>
                  <SessionNavigationProvider>{children}</SessionNavigationProvider>
                </NeedsYouCountProvider>
              </SessionReadStateProvider>
            </VisibleSessionTargetProvider>
          </WorkspaceActivityContext>
        </WorkspaceSelectionProvider>
      </ActiveWorkspaceContext>
    </ClientConnectionProvider>
  );
};

test("a host without a workspace lists the draft of an unused No project", async () => {
  const connection = createTestClientConnection();
  connection.queryClient.setQueryData(workspaceListQueryOptions().queryKey, []);
  connection.queryClient.setQueryData(
    settingsSnapshotQueryOptions().queryKey,
    createSettingsSnapshotFixture(),
  );
  const { result, unmount } = renderHook(useAllSessionNavigation, {
    wrapper: navigationWrapper(connection, createWorkspaceActivityObserverStub({}, {})),
  });
  try {
    await waitFor(() => expect(result.current.loaded).toBe(true));
    expect(result.current.model.entryCount).toBe(0);
    const drafts = connection.drafts.newWorkspaceSessions;
    act(() => {
      const draft = drafts.createDraft(UNUSED_NO_PROJECT_WORKSPACE.workspaceId);
      drafts.updateOptions(draft.id, { customAgentRoleId: "reviewer" });
    });
    await waitFor(() => expect(result.current.model.entryCount).toBe(1));
  } finally {
    unmount();
    await connection.dispose();
  }
});

test("the list keeps its grouping until the regrouped rows arrive", async () => {
  const workspace = createWorkspaceRecordFixture({ workspaceId: "alpha" });
  const connection = createTestClientConnection({
    client: {
      workspaceUpdateSidebarSessionGrouping: async (value) => value,
      tasksList: async () => [createWireTaskCardFixture({ id: "task", status: "in_progress" })],
      agentSessionsListForTasks: async () => [
        {
          taskId: "task",
          agentSessions: [agentSessionRecordFixture("first"), agentSessionRecordFixture("second")],
        },
      ],
      workspaceSessionListActive: async () => [],
    },
  });
  connection.queryClient.setQueryData(workspaceListQueryOptions().queryKey, [workspace]);
  connection.queryClient.setQueryData(
    settingsSnapshotQueryOptions().queryKey,
    createSettingsSnapshotFixture({ appearance: { sidebarSessionGrouping: "task" } }),
  );
  const observer = createWorkspaceActivityObserverStub(
    {},
    {
      alpha: { kind: "ready", sessions: new Map(), faults: new Map() },
    },
  );
  const wrapper = navigationWrapper(connection, observer);
  const commits: string[] = [];
  const { result, unmount } = renderHook(
    () => {
      const { model, listGrouping, loaded } = useAllSessionNavigation();
      const grouping = useSessionListGrouping();
      useLayoutEffect(() => {
        if (loaded) commits.push(`${listGrouping} ${model.entryCount}`);
      });
      return { grouping, model };
    },
    { wrapper },
  );
  try {
    await waitFor(() => expect(result.current.model.entryCount).toBe(1));
    act(() => result.current.grouping.changeGrouping("none"));
    await waitFor(() => expect(result.current.model.entryCount).toBe(2));
    expect([...new Set(commits)]).toEqual(["task 1", "none 2"]);
  } finally {
    unmount();
    await connection.dispose();
  }
});
