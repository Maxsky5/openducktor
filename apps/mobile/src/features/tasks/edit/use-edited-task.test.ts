import { type ResolvedTaskCard as TaskCard } from "@openducktor/workflows";
import "@openducktor/frontend-core/test-support/dom-environment";
import { describe, expect, test } from "bun:test";
import {
  ActiveWorkspaceContext,
  DocumentStateContext,
  TasksStateContext,
  WorkspaceScopeContext,
} from "@openducktor/frontend-core/app-state/app-state-contexts";
import { ClientConnectionProvider } from "@openducktor/frontend-core/connection/client-connection-react";
import { workflowQueryKeys } from "@openducktor/frontend-core/queries/workflows";
import { useTaskCreateModalController } from "@openducktor/frontend-core/tasks/create/use-task-create-modal-controller";
import {
  createTaskCardFixture,
  createWorkspaceRecordFixture,
} from "@openducktor/frontend-core/test-support/shared-test-fixtures";
import { createTestClientConnection } from "@openducktor/frontend-core/test-support/test-client-connection";
import {
  builtinCompiledCatalogFixture,
  builtinWorkspaceWorkflowsFixture,
} from "@openducktor/frontend-core/test-support/workflow-fixtures";
import { act, renderHook } from "@testing-library/react";
import { createElement, type ReactNode } from "react";
import { useEditedTask } from "./use-edited-task";

const render = (initial: TaskCard | null) =>
  renderHook(({ live }: { live: TaskCard | null }) => useEditedTask(live), {
    initialProps: { live: initial },
  });

const workspace = createWorkspaceRecordFixture({
  workspaceId: "workspace-1",
  workspaceName: "Alpha",
  repoPath: "/repo",
});

describe("useEditedTask", () => {
  test("keeps the last version when the task leaves the task list", () => {
    const first = createTaskCardFixture({ id: "TASK-1", title: "First" });
    const updated = createTaskCardFixture({ id: "TASK-1", title: "Updated" });
    const editor = render(first);

    editor.rerender({ live: updated });
    editor.rerender({ live: null });

    expect(editor.result.current).toBe(updated);
  });

  test("finds no task when the list never had it", () => {
    const editor = render(null);

    expect(editor.result.current).toBeNull();
  });

  test("disables issue type changes when a closed task leaves the board while retained", async () => {
    const updateCalls: Array<{ taskId: string; patch: unknown }> = [];
    const openTask = createTaskCardFixture({
      id: "TASK-1",
      status: "open",
      issueType: "task",
      title: "Original",
    });
    const connection = createTestClientConnection();
    connection.queryClient.setQueryData(workflowQueryKeys.catalog, builtinCompiledCatalogFixture);
    connection.queryClient.setQueryData(
      workflowQueryKeys.workspace(workspace),
      builtinWorkspaceWorkflowsFixture,
    );
    const noopAsync = async () => {
      throw new Error("Unused in test.");
    };
    const wrapper = ({ children }: { children: ReactNode }) =>
      createElement(
        ClientConnectionProvider,
        { connection },
        createElement(
          WorkspaceScopeContext.Provider,
          { value: { workspaces: [workspace], activeWorkspace: workspace } },
          createElement(
            ActiveWorkspaceContext.Provider,
            { value: { activeWorkspace: workspace, setActiveWorkspace: () => {} } },
            createElement(
              TasksStateContext.Provider,
              {
                value: {
                  tasksAreCurrent: true,
                  isForegroundLoadingTasks: false,
                  isRefreshingTasksInBackground: false,
                  isLoadingTasks: false,
                  detectingPullRequestTaskIds: new Set<string>(),
                  linkingMergedPullRequestTaskId: null,
                  unlinkingPullRequestTaskIds: new Set<string>(),
                  pendingMergedPullRequest: null,
                  tasks: [openTask],
                  refreshTasks: async () => {},
                  syncPullRequests: async () => {},
                  linkMergedPullRequest: async () => {},
                  cancelLinkMergedPullRequest: () => {},
                  unlinkPullRequest: async () => {},
                  createTask: async () => {},
                  updateTask: async (taskId, patch) => {
                    updateCalls.push({ taskId, patch });
                  },
                  setTaskTargetBranch: async () => {},
                  deleteTask: async () => {},
                  closeTask: noopAsync,
                  removeTaskWorktree: async () => {},
                  resetTaskImplementation: noopAsync,
                  resetTask: noopAsync,
                },
              },
              createElement(
                DocumentStateContext.Provider,
                {
                  value: {
                    loadDocument: async () => ({ markdown: "", updatedAt: null }),
                    saveDocument: async () => ({ updatedAt: "2026-07-25T10:00:00.000Z" }),
                  },
                },
                children,
              ),
            ),
          ),
        ),
      );

    const { result, rerender, unmount } = renderHook(
      ({ boardTasks }: { boardTasks: TaskCard[] }) => {
        const retained = useEditedTask(
          boardTasks.find((entry) => entry.id === openTask.id) ?? null,
        );
        return useTaskCreateModalController({
          open: true,
          onOpenChange: () => {},
          tasks: boardTasks,
          task: retained,
          readFileBase64: async () => "",
          createPreviewUrl: () => "preview:file",
          revokePreviewUrl: () => {},
          collectAssetIds: () => new Set(),
          removeAssetImages: (markdown) => markdown,
        });
      },
      { initialProps: { boardTasks: [openTask] }, wrapper },
    );

    try {
      expect(result.current.canChangeIssueType).toBe(true);
      act(() => result.current.updateState({ title: "Edited", issueType: "feature" }));
      expect(result.current.state.issueType).toBe("feature");

      // Another client closes the task and the zero-day Done board hides it.
      rerender({ boardTasks: [] });

      expect(result.current.taskId).toBe("TASK-1");
      expect(result.current.canChangeIssueType).toBe(false);
      expect(result.current.state.issueType).toBe("task");
      expect(result.current.state.title).toBe("Edited");

      await act(async () => {
        await result.current.submit();
      });
      expect(updateCalls).toEqual([{ taskId: "TASK-1", patch: { title: "Edited" } }]);
    } finally {
      unmount();
    }
  });
});
