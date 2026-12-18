import type { WorkspaceRecord } from "@openducktor/contracts";
import { ActiveWorkspaceContext } from "@openducktor/frontend-core/app-state/app-state-contexts";
import { TaskWorkflowActionsContext } from "@openducktor/frontend-core/tasks/workflow/task-workflow-actions-context";
import { fireEvent, render } from "@testing-library/react";
import { describe, expect, mock, test } from "bun:test";
import { SettingsModalContext } from "@/components/features/settings/settings-modal-context";
import type { SettingsModalOpenRequest } from "@/components/features/settings/use-settings-modal-requests";
import { ChecksStateContext } from "@/state/app-state-contexts";
import {
  createChecksStateFixture,
  createObservedCheckFixture,
  createTaskStoreCheckFixture,
  createTaskWorkflowActionsFixture,
  createWorkspaceRecordFixture,
} from "@/test-utils/shared-test-fixtures";
import type { ChecksStateContextValue } from "@/types/state-slices";
import { KanbanBoardEmptyState } from "./kanban-board-empty-state";

const activeWorkspaceFixture: WorkspaceRecord = createWorkspaceRecordFixture();

const renderEmptyState = ({
  activeWorkspace = activeWorkspaceFixture,
  taskStoreCheck = createObservedCheckFixture({
    data: createTaskStoreCheckFixture(),
  }),
}: {
  activeWorkspace?: WorkspaceRecord | null;
  taskStoreCheck?: ChecksStateContextValue["taskStoreCheck"];
} = {}) => {
  const onCreateTask = mock(() => {});
  const openSettings = mock((_request?: SettingsModalOpenRequest) => {});
  const actions = createTaskWorkflowActionsFixture({ onCreateTask });
  const view = render(
    <ActiveWorkspaceContext value={{ activeWorkspace, setActiveWorkspace: () => {} }}>
      <ChecksStateContext value={createChecksStateFixture({ taskStoreCheck })}>
        <TaskWorkflowActionsContext value={actions}>
          <SettingsModalContext value={{ openSettings }}>
            <KanbanBoardEmptyState />
          </SettingsModalContext>
        </TaskWorkflowActionsContext>
      </ChecksStateContext>
    </ActiveWorkspaceContext>,
  );
  return { view, onCreateTask, openSettings };
};

describe("KanbanBoardEmptyState", () => {
  test("creates a task without forwarding click arguments and opens Kanban settings", () => {
    const { view, onCreateTask, openSettings } = renderEmptyState();
    try {
      expect(view.getByRole("heading", { name: "No tasks to show" })).toBeDefined();
      const newTaskButton = view.getByRole("button", { name: "New task" });
      const settingsButton = view.getByRole("button", { name: "Kanban settings" });
      expect(newTaskButton.hasAttribute("disabled")).toBe(false);

      fireEvent.click(newTaskButton);
      fireEvent.click(settingsButton);

      expect(onCreateTask).toHaveBeenCalledTimes(1);
      expect(onCreateTask.mock.calls[0]).toEqual([]);
      expect(openSettings).toHaveBeenCalledTimes(1);
      expect(openSettings.mock.calls[0]).toEqual([
        { deepLink: { kind: "global", section: "kanban" } },
      ]);
    } finally {
      view.unmount();
    }
  });

  test("disables New task and explains why when the task store check is blocked", () => {
    const { view } = renderEmptyState({
      taskStoreCheck: createObservedCheckFixture({
        data: createTaskStoreCheckFixture({
          taskStoreOk: false,
          repoStoreHealth: {
            status: "blocking",
            isReady: false,
            category: "database_unavailable",
            detail: "SQLite task store database is locked.",
          },
        }),
      }),
    });
    try {
      const newTaskButton = view.getByRole("button", { name: "New task" });
      expect(newTaskButton.hasAttribute("disabled")).toBe(true);
      expect(newTaskButton.getAttribute("aria-description")).toBe(
        "Task store unavailable. SQLite task store database is locked.",
      );
      expect(
        view.getByText("Task store unavailable. SQLite task store database is locked."),
      ).toBeDefined();
      expect(view.getByRole("button", { name: "Kanban settings" }).hasAttribute("disabled")).toBe(
        false,
      );
    } finally {
      view.unmount();
    }
  });

  test("disables New task without a store error when no workspace is active", () => {
    const { view } = renderEmptyState({ activeWorkspace: null });
    try {
      const newTaskButton = view.getByRole("button", { name: "New task" });
      expect(newTaskButton.hasAttribute("disabled")).toBe(true);
      expect(newTaskButton.hasAttribute("aria-description")).toBe(false);
    } finally {
      view.unmount();
    }
  });
});
