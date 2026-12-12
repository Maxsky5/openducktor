import { createWireTaskCardFixture } from "@openducktor/frontend-core/test-support/shared-test-fixtures";
import { TEST_RUNNER_ID } from "@openducktor/frontend-core/test-support/runner-fixture";
import { describe, expect, mock, test } from "bun:test";
import {
  createTaskCardFixture,
  createTaskWorkflowActionsFixture,
  createWorkspaceRecordFixture,
} from "@/test-utils/shared-test-fixtures";
import {
  CLOSE_TASK_ACTION,
  RESET_TASK_ACTION,
} from "@openducktor/frontend-core/tasks/workflow/core-task-actions";
import { taskCommandIntent } from "./command-palette-task-commands";
import type { PaletteTaskCommand, PaletteTaskView } from "./command-palette-task-model";
import type { PaletteTask } from "./command-palette-types";

const workspace = createWorkspaceRecordFixture({ workspaceId: "w-1" });
const task: PaletteTask = {
  key: "task:w-1:odt-1",
  workspace,
  task: createTaskCardFixture({
    id: "odt-1",
    status: "ready_for_dev",
    availableActions: ["build_start"],
  }),
};
const builderIdentity = {
  runnerId: TEST_RUNNER_ID,
  externalSessionId: "build-1",
  runtimeKind: "opencode",
  workingDirectory: "/repo/worktree",
} as const;
const taskView: PaletteTaskView = {
  open: null,
  sessionsNote: null,
  nextStep: null,
  actions: [],
  sessionOptionsByRole: { build: { session: builderIdentity } },
};

/** Run the intent of a command as the runner does in the active workspace of the task. */
const runCommand = (command: Exclude<PaletteTaskCommand, { kind: "copy_id" }>) => {
  const navigate = mock((_href: string) => {});
  const onEdit = mock((_taskId: string) => {});
  const onLaunch = mock((_taskId: string, _launchActionId: string) => {});
  const onOpenSession = mock(() => {});
  const onResetTask = mock(async (taskId: string) => createWireTaskCardFixture({ id: taskId }));
  const onCloseTask = mock(async (taskId: string) =>
    createWireTaskCardFixture({ id: taskId, status: "closed" }),
  );
  const onConfirmTaskAction = mock((_taskId: string, _action: string) => {});
  const onOpenTaskDetails = mock((_taskId: string) => {});
  const intent = taskCommandIntent(task, command, taskView);
  intent.run({
    workflow: createTaskWorkflowActionsFixture({
      onEdit,
      onLaunch,
      onOpenSession,
      onResetTask,
      onCloseTask,
      onConfirmTaskAction,
      onOpenTaskDetails,
    }),
    refreshTasks: async () => {},
    navigate,
  });
  return {
    intent,
    navigate,
    onEdit,
    onLaunch,
    onOpenSession,
    onResetTask,
    onCloseTask,
    onConfirmTaskAction,
    onOpenTaskDetails,
  };
};

describe("taskCommandIntent", () => {
  test("runs in the workspace of the task and needs the task in its task list", () => {
    const { intent } = runCommand({ kind: "edit" });

    expect(intent.workspaceId).toBe("w-1");
    expect(intent.taskId).toBe("odt-1");
  });

  test("opens a session by link", () => {
    const session = runCommand({
      kind: "open_session",
      session: { role: "build", identity: builderIdentity },
    });
    expect(session.navigate.mock.calls[0]?.[0]).toContain("session=build-1");
  });

  test("opens the details on the current page", () => {
    const { navigate, onOpenTaskDetails } = runCommand({ kind: "details" });
    expect(onOpenTaskDetails).toHaveBeenCalledWith("odt-1");
    expect(navigate).not.toHaveBeenCalled();
  });

  test("opens the Delete confirmation on the current page", () => {
    const { navigate, onConfirmTaskAction } = runCommand({ kind: "delete" });
    expect(onConfirmTaskAction).toHaveBeenCalledWith("odt-1", "delete");
    expect(navigate).not.toHaveBeenCalled();
  });

  test("runs edit and workflow steps through the workflow handlers", () => {
    expect(runCommand({ kind: "edit" }).onEdit).toHaveBeenCalledWith("odt-1");
    expect(runCommand({ kind: "workflow", action: "build_start" }).onLaunch).toHaveBeenCalledWith(
      "odt-1",
      "build_implementation_start",
    );
    expect(
      runCommand({ kind: "workflow", action: "open_builder" }).onOpenSession,
    ).toHaveBeenCalledWith("odt-1", "build", { session: builderIdentity });
  });

  test("opens the confirmations of Reset Task and Close Task instead of running them", () => {
    for (const [action, confirmation] of [
      [RESET_TASK_ACTION, "reset_task"],
      [CLOSE_TASK_ACTION, "close"],
    ] as const) {
      const { onConfirmTaskAction, onResetTask, onCloseTask } = runCommand({
        kind: "core",
        action,
      });
      expect(onConfirmTaskAction).toHaveBeenCalledWith("odt-1", confirmation);
      expect(onResetTask).not.toHaveBeenCalled();
      expect(onCloseTask).not.toHaveBeenCalled();
    }
  });
});
