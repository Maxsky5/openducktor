import { checkoutBinding } from "@openducktor/contracts";
import { expect, test } from "bun:test";
import { act, fireEvent, render, waitFor, within } from "@testing-library/react";
import { MemoryRouter } from "react-router";
import { type QueryClient, useQueryClient } from "@tanstack/react-query";
import { type ReactNode, useState } from "react";
import { QueryProvider } from "@/test-utils/query-provider";
import { createTaskCardFixture } from "@/pages/agents/agent-studio-test-utils";
import {
  ActiveWorkspaceContext,
  TaskSnapshotContext,
  type TaskSnapshotContextValue,
} from "@openducktor/frontend-core/app-state/app-state-contexts";
import { WorkspaceStateContext } from "@/state/app-state-contexts";
import { taskQueryKeys, type RepoTaskData } from "@openducktor/frontend-core/queries/tasks";
import { finishSheetExit, withSheetAnimations } from "@/test-utils/mock-sheet-animations";
import type { WorkspaceStateContextValue } from "@/types/state-slices";
import { AgentChatTaskTool } from "../agents/agent-chat/agent-chat-task-tool";
import { TaskDetailsSheetFrame } from "../task-details/task-details-sheet-frame";
import TaskDetailsSheetViewer from "./task-details-sheet-viewer";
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

const activeWorkspace = {
  workspaceId: "workspace-a",
  workspaceName: "Workspace A",
  abbreviation: null,
  tileColor: null,
  checkouts: [
    checkoutBinding({
      ...testWorkspaceRecordCheckout("/repo-a"),
      defaultWorktreeBasePath: "/tmp/worktrees",
      effectiveWorktreeBasePath: "/tmp/worktrees",
    }),
  ],
};
const createWorkspaceState = (): WorkspaceStateContextValue => ({
  activeWorkspace: {
    ...activeWorkspace,
    isActive: true,
  },
  isSwitchingWorkspace: false,
  isLoadingBranches: false,
  isSwitchingBranch: false,
  branchSyncDegraded: false,
  workspaces: [],
  closedWorkspaces: [],
  incompleteRemovals: [],
  branches: [],
  activeBranch: null,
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
    throw new Error("Unused");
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
    throw new Error("Unused");
  },
});

function createHarness(
  snapshot: TaskSnapshotContextValue,
  initialize?: (client: QueryClient) => void,
) {
  let queryClient: QueryClient;
  const closed: boolean[] = [];
  function Providers({ children }: { children: ReactNode }) {
    queryClient = useQueryClient();
    useState(() => {
      initialize?.(queryClient);
    });
    return (
      <ActiveWorkspaceContext value={{ activeWorkspace, setActiveWorkspace: () => {} }}>
        <WorkspaceStateContext value={createWorkspaceState()}>
          <TaskSnapshotContext value={snapshot}>{children}</TaskSnapshotContext>
        </WorkspaceStateContext>
      </ActiveWorkspaceContext>
    );
  }
  const onOpenChange = (open: boolean) => closed.push(open);
  const sheet = (open: boolean) => (
    <TaskDetailsSheetFrame open={open} onOpenChange={onOpenChange}>
      <TaskDetailsSheetViewer taskId="task-1" onOpenChange={onOpenChange} />
    </TaskDetailsSheetFrame>
  );
  // The sheet links to the workflow of the task, so the render has a router.
  const h = render(sheet(true), {
    wrapper: ({ children }) => (
      <MemoryRouter>
        <WorkspaceActivityContext.Provider value={createActivityStub()}>
          <QueryProvider>
            <Providers>{children}</Providers>
          </QueryProvider>
        </WorkspaceActivityContext.Provider>
      </MemoryRouter>
    ),
  });
  return {
    ...h,
    sheet,
    closed,
    queryClient: queryClient!,
    dispose: () => {
      h.unmount();
      queryClient.clear();
    },
  };
}

test("shows a closeable skeleton while context tasks load, then shows the task", async () => {
  const snapshot: TaskSnapshotContextValue = { tasks: [], isLoadingTasks: true };
  const h = createHarness(snapshot);
  try {
    const dialog = h.getByRole("dialog", { name: "Task Details" });
    expect(within(dialog).getByRole("status").getAttribute("aria-busy")).toBe("true");
    expect(dialog.querySelectorAll('[data-slot="skeleton"]').length).toBeGreaterThan(5);
    expect(h.container.textContent).not.toContain("Loading task details");
    expect(
      h.queryClient.isFetching({ queryKey: taskQueryKeys.repoDataPrefix(activeWorkspace) }),
    ).toBe(0);
    fireEvent.click(within(dialog).getByRole("button", { name: "Close" }));
    expect(h.closed).toEqual([false]);
    snapshot.tasks = [createTaskCardFixture({ id: "task-1", title: "Loaded task" })];
    snapshot.isLoadingTasks = false;
    h.rerender(h.sheet(true));
    await waitFor(() => expect(h.getByRole("dialog", { name: "Loaded task" })).toBe(dialog), {
      timeout: 700,
    });
    expect(
      h.queryClient.getQueryState(taskQueryKeys.unfilteredRepoData(activeWorkspace))?.fetchStatus,
    ).toBe("idle");
  } finally {
    h.dispose();
  }
});

test("uses a task already in context without a task-list request", () => {
  const h = createHarness({
    tasks: [createTaskCardFixture({ id: "task-1", title: "Cached task" })],
    isLoadingTasks: false,
  });
  try {
    expect(h.getByRole("dialog", { name: "Cached task" })).toBeTruthy();
    expect(h.queryByRole("status", { name: "Loading task details" })).toBeNull();
    expect(
      h.queryClient.isFetching({ queryKey: taskQueryKeys.repoDataPrefix(activeWorkspace) }),
    ).toBe(0);
  } finally {
    h.dispose();
  }
});

test("keeps the skeleton open until the shared task query resolves", async () => {
  const pending = Promise.withResolvers<RepoTaskData>();
  const h = createHarness({ tasks: [], isLoadingTasks: false }, (client) => {
    void client.fetchQuery({
      queryKey: taskQueryKeys.unfilteredRepoData(activeWorkspace),
      queryFn: () => pending.promise,
    });
  });
  try {
    expect(h.getByRole("dialog").querySelector('[data-slot="skeleton"]')).not.toBeNull();
    await act(async () => {
      pending.resolve({ tasks: [createTaskCardFixture({ id: "task-1", title: "Fetched task" })] });
    });
    await waitFor(() => expect(h.getByRole("dialog", { name: "Fetched task" })).toBeTruthy(), {
      timeout: 700,
    });
    expect(h.queryByRole("status", { name: "Loading task details" })).toBeNull();
  } finally {
    h.dispose();
  }
});

test.each(["failure", "missing"])(
  "shows %s inside the sheet instead of an endless skeleton",
  async (result) => {
    const pending = Promise.withResolvers<RepoTaskData>();
    const h = createHarness({ tasks: [], isLoadingTasks: false }, (client) => {
      void client
        .fetchQuery({
          queryKey: taskQueryKeys.unfilteredRepoData(activeWorkspace),
          queryFn: () => pending.promise,
        })
        .catch(() => {});
    });
    try {
      await act(async () => {
        if (result === "failure") pending.reject(new Error("Task store unavailable"));
        else pending.resolve({ tasks: [] });
      });
      await waitFor(
        () =>
          expect(h.getByRole("alert").textContent).toContain(
            result === "failure" ? "Task store unavailable" : "no longer exists",
          ),
        { timeout: 700 },
      );
      expect(h.getByRole("dialog").contains(h.getByRole("alert"))).toBe(true);
      expect(
        within(h.getByRole("alert")).getByRole("heading", { name: "Task details unavailable" }),
      ).toBeTruthy();
      expect(h.getByRole("dialog").textContent).not.toContain("your chat");
      expect(h.getByRole("alert").classList.contains("bg-destructive-surface")).toBe(true);
      expect(h.getByRole("alert").classList.contains("border-destructive-border")).toBe(true);
      expect(h.getByRole("alert").classList.contains("m-auto")).toBe(true);
      expect(h.queryByRole("status")).toBeNull();
      fireEvent.click(h.getByRole("button", { name: "Close" }));
      expect(h.closed).toEqual([false]);
    } finally {
      h.dispose();
    }
  },
);

function renderChatTaskTool(
  snapshot: TaskSnapshotContextValue = { tasks: [], isLoadingTasks: true },
) {
  const task = {
    id: "task-1",
    title: "Chat-created task",
    status: "open",
    priority: 2,
    issueType: "task",
    labels: [],
    createdAt: "2026-09-09T10:00:00.000Z",
    updatedAt: "2026-09-09T10:00:00.000Z",
    workflowArtifacts: {
      spec: { present: false },
      plan: { present: false },
      qaReport: { present: false },
    },
  };
  return render(
    <QueryProvider>
      <ActiveWorkspaceContext value={{ activeWorkspace, setActiveWorkspace: () => {} }}>
        <WorkspaceStateContext value={createWorkspaceState()}>
          <TaskSnapshotContext value={snapshot}>
            <AgentChatTaskTool
              messageId="message-1"
              tool="create_task"
              timeLabel="now"
              messageContent=""
              messageTimestamp="2026-09-09T10:00:00Z"
              meta={{
                kind: "tool",
                partId: "p1",
                callId: "c1",
                tool: "odt_create_task",
                toolType: "generic",
                status: "completed",
                output: JSON.stringify({ task }),
              }}
            />
          </TaskSnapshotContext>
        </WorkspaceStateContext>
      </ActiveWorkspaceContext>
    </QueryProvider>,
    { wrapper: RouterWithActivity },
  );
}

test("Open shows a sheet while the tasks load and closing it keeps it closed", async () => {
  const h = renderChatTaskTool();
  try {
    fireEvent.click(h.getByRole("button", { name: "Open task details" }));
    const dialog = h.getByRole("dialog", { name: "Task Details" });
    expect(within(dialog).getByRole("status", { name: "Loading task details" })).toBeTruthy();
    expect(h.container.textContent).not.toContain("Loading task details");
    fireEvent.click(within(dialog).getByRole("button", { name: "Close" }));
    await act(async () => {});
    expect(h.queryByRole("dialog")).toBeNull();
  } finally {
    h.unmount();
  }
});

test("closing the chat task sheet plays its exit before removal", async () => {
  await withSheetAnimations(async () => {
    const h = renderChatTaskTool();
    try {
      fireEvent.click(h.getByRole("button", { name: "Open task details" }));
      const dialog = h.getByRole("dialog", { name: "Task Details" });
      const overlay = h.getByLabelText("Close sheet overlay");

      fireEvent.click(within(dialog).getByRole("button", { name: "Close" }));
      await act(async () => {});
      expect(dialog.isConnected).toBe(true);
      expect(dialog.getAttribute("data-state")).toBe("closed");
      expect(overlay.isConnected).toBe(true);
      expect(overlay.getAttribute("data-state")).toBe("closed");

      finishSheetExit();
      expect(dialog.isConnected).toBe(false);
      expect(overlay.isConnected).toBe(false);

      fireEvent.click(h.getByRole("button", { name: "Open task details" }));
      expect(h.getByRole("dialog", { name: "Task Details" })).toBeTruthy();
    } finally {
      h.unmount();
    }
  });
});

test("keeps the closing sheet when the task arrives during the exit", async () => {
  await withSheetAnimations(async () => {
    const snapshot: TaskSnapshotContextValue = { tasks: [], isLoadingTasks: true };
    const h = createHarness(snapshot);
    try {
      const sheet = h.getByRole("dialog", { name: "Task Details" });
      const overlay = h.getByLabelText("Close sheet overlay");

      h.rerender(h.sheet(false));
      snapshot.tasks = [createTaskCardFixture({ id: "task-1", title: "Loaded task" })];
      snapshot.isLoadingTasks = false;
      h.rerender(h.sheet(false));
      expect(sheet.isConnected).toBe(true);
      expect(sheet.getAttribute("data-state")).toBe("closed");
      expect(overlay.isConnected).toBe(true);

      finishSheetExit();
      expect(sheet.isConnected).toBe(false);
      expect(overlay.isConnected).toBe(false);

      h.rerender(h.sheet(true));
      expect(h.getByRole("dialog", { name: "Loaded task" })).toBeTruthy();
    } finally {
      h.dispose();
    }
  });
});
