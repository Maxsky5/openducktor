import { savedSettingsResult } from "@/test-utils/settings-save-fixtures";
import { expect, test } from "bun:test";
import { fireEvent, render, waitFor } from "@testing-library/react";
import { MemoryRouter } from "react-router";
import type { ReactNode } from "react";
import { QueryProvider } from "@/test-utils/query-provider";
import { createTaskCardFixture } from "@/pages/agents/agent-studio-test-utils";
import {
  ActiveWorkspaceContext,
  TaskSnapshotContext,
} from "@openducktor/frontend-core/app-state/app-state-contexts";
import { WorkspaceStateContext } from "@/state/app-state-contexts";
import type { WorkspaceStateContextValue } from "@/types/state-slices";
import { createMessageCardElement } from "./agent-chat-message-card-test-harness";
import { WorkspaceActivityContext } from "@openducktor/frontend-core/workspace-activity/workspace-activity-context";
import { createWorkspaceActivityObserverStub as createActivityStub } from "@openducktor/frontend-core/test-support/shared-test-fixtures";
import { testWorkspaceRecordCheckout } from "@openducktor/frontend-core/test-support/runner-fixture";

/** The sheet links to the workflow of the task and shows its live role lane. */
const RouterWithActivity = ({ children }: { children: ReactNode }) => (
  <MemoryRouter>
    <WorkspaceActivityContext.Provider value={createActivityStub()}>
      {children}
    </WorkspaceActivityContext.Provider>
  </MemoryRouter>
);

const task = createTaskCardFixture({
  id: "created-task",
  title: "Created task detail",
  description: "The full task description.",
});

function renderTaskCard() {
  const workspace: WorkspaceStateContextValue = {
    isSwitchingWorkspace: false,
    isLoadingBranches: false,
    isSwitchingBranch: false,
    branchSyncDegraded: false,
    workspaces: [],
    closedWorkspaces: [],
    incompleteRemovals: [],
    branches: [],
    activeBranch: null,
    activeWorkspace: {
      workspaceId: "workspace-a",
      workspaceName: "Workspace A",
      abbreviation: null,
      tileColor: null,
      isActive: true,
      checkout: {
        ...testWorkspaceRecordCheckout("/repo-a"),
        defaultWorktreeBasePath: "/tmp/worktrees",
        effectiveWorktreeBasePath: "/tmp/worktrees",
      },
    },
    commitWorkspaceProviderSetup: async () => {
      throw new Error("Not used");
    },
    selectWorkspace: async () => {},
    closeWorkspace: async () => {},
    removeWorkspace: async () => {},
    reopenWorkspace: async () => {},
    resolveWorkspacePath: async () => {
      throw new Error("Unexpected path resolution");
    },
    reorderWorkspaces: async () => {},
    refreshBranches: async () => {},
    switchBranch: async () => {},
    loadRepoSettings: async () => {
      throw new Error("Unexpected settings read");
    },
    detectGithubRepository: async () => null,
    previewSettingsSnapshotRuntime: async () => ({ impact: null }),
    saveSettingsSnapshot: async () => savedSettingsResult(),
    saveAgentModelFavorites: async () => {
      throw new Error("Unexpected model mutation");
    },
  };
  // The detail sheet links to the workflow of the task, so the chat has a router.
  return render(
    <QueryProvider>
      <WorkspaceStateContext value={workspace}>
        <ActiveWorkspaceContext
          value={{ activeWorkspace: workspace.activeWorkspace, setActiveWorkspace: () => {} }}
        >
          <TaskSnapshotContext value={{ tasks: [task], isLoadingTasks: false }}>
            {createMessageCardElement({
              message: {
                id: "created-message",
                role: "tool",
                content: "",
                timestamp: "2026-09-08T10:00:00.000Z",
                meta: {
                  kind: "tool",
                  partId: "p1",
                  callId: "c1",
                  tool: "odt_create_task",
                  toolType: "generic",
                  status: "completed",
                  output: JSON.stringify({
                    task: {
                      id: task.id,
                      title: task.title,
                      description: task.description,
                      status: "open",
                      priority: 2,
                      issueType: "task",
                      labels: [],
                      createdAt: "2026-09-08T10:00:00.000Z",
                      updatedAt: "2026-09-08T10:00:00.000Z",
                      workflowArtifacts: {
                        spec: { present: false },
                        plan: { present: false },
                        qaReport: { present: false },
                      },
                    },
                  }),
                },
              },
            })}
          </TaskSnapshotContext>
        </ActiveWorkspaceContext>
      </WorkspaceStateContext>
    </QueryProvider>,
    { wrapper: RouterWithActivity },
  );
}

// The file load reads the module of the lazy sheet, so the test does not pay for that read.
await import("@/components/features/tasks/task-details-sheet-viewer");

test("the task card opens and closes the real detail sheet without leaving chat", async () => {
  const url = window.location.href;
  const view = renderTaskCard();
  try {
    fireEvent.click(view.getByRole("button", { name: "Open task details" }));
    await waitFor(() => {
      expect(view.getByRole("button", { name: "Close" })).toBeDefined();
      expect(view.getAllByRole("heading", { name: task.title, level: 2 }).length).toBeGreaterThan(
        0,
      );
    });
    expect(window.location.href).toBe(url);
    fireEvent.click(view.getByRole("button", { name: "Close" }));
    await waitFor(() => expect(view.queryByRole("button", { name: "Close" })).toBeNull());
    expect(view.getByRole("button", { name: "Open task details" })).toBeDefined();
    expect(window.location.href).toBe(url);
  } finally {
    view.unmount();
  }
});
