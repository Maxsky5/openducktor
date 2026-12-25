import "../../test-support/dom-environment";
import { afterEach, describe, expect, jest, mock, test } from "bun:test";
import type { TaskWorktreeCleanupImpact, WorkspaceRef } from "@openducktor/contracts";
import { act, waitFor } from "@testing-library/react";
import { DIALOG_READ_FRESH_MS } from "../../queries/early-dialog-read";
import {
  createActiveWorkspaceWrapper,
  TEST_ACTIVE_WORKSPACE,
} from "../../test-support/active-workspace-wrapper";
import { enableReactActEnvironment } from "../../test-support/react-act-environment";
import { createHookHarness } from "../../test-support/react-hook-harness";
import {
  createTaskCardFixture,
  createWireTaskCardFixture,
} from "../../test-support/shared-test-fixtures";
import { createTestClientConnection } from "../../test-support/test-client-connection";
import { setupTestingLibraryFakeTimers } from "../../test-support/testing-library-fake-timers";
import { noTaskWorktreeOwners } from "../../test-support/worktree-owners-read";
import { useTaskCloseConfirmDialog } from "../details/use-task-close-confirm-dialog";
import { useTaskConfirmDialog } from "../details/use-task-confirm-dialog";
import { CLOSE_TASK_ACTION } from "./core-task-actions";
import type { TaskConfirmAction } from "./task-confirm-actions";
import { startTaskDialogReads, type TaskActionTarget } from "./task-dialog-reads";

enableReactActEnvironment();
setupTestingLibraryFakeTimers();

const task = createTaskCardFixture({
  id: "TASK-1",
  title: "Add login",
  status: "human_review",
  removeWorktreeOnClose: true,
});
const CLOSE: TaskActionTarget = { kind: "core", action: CLOSE_TASK_ACTION };

const cleanupImpact = (uncommittedFileCount: number): TaskWorktreeCleanupImpact => ({
  worktreePaths: ["/worktrees/TASK-1"],
  branchNames: ["odt/TASK-1"],
  uncommittedFileCount,
  mergeCandidate: false,
  branchOid: null,
});

const setup = () => {
  const host = {
    taskWorktreeCleanupImpactGet: mock(async () => cleanupImpact(1)),
    terminalList: mock(async () => ({ hostInstanceId: "host", revision: 1, terminals: [] })),
    taskStopImpactGet: mock(async () => ({ stoppableSessionCount: 2 })),
    taskWorktreeOwnersGet: mock(async () => noTaskWorktreeOwners),
    taskApprovalContextGet: mock(async () => ({
      outcome: "missing_worktree" as const,
      taskId: "TASK-1",
      taskStatus: "human_review",
    })),
    taskWorktreeGet: mock(async () => null),
    agentSessionsListForTasks: mock(async (_workspace: WorkspaceRef, taskIds: string[]) =>
      taskIds.map((taskId) => ({ taskId, agentSessions: [] })),
    ),
  };
  const feedback = mock(() => {});
  const connection = createTestClientConnection({
    client: {
      ...host,
      taskMergeStatusGet: async (scope: WorkspaceRef) => ({
        ...scope,
        tasks: [],
        autoCloseFailures: [],
      }),
    },
    feedback: { show: feedback, dismiss: () => {} },
  });
  const wrapper = createActiveWorkspaceWrapper(connection);
  const signal = async (target: TaskActionTarget): Promise<void> => {
    await act(async () =>
      startTaskDialogReads(connection.queryClient, TEST_ACTIVE_WORKSPACE, task, target),
    );
  };
  const settle = async (): Promise<void> => {
    await act(async () => new Promise<void>((done) => setImmediate(done)));
  };
  return { host, feedback, wrapper, signal, settle };
};

const mountCloseDialog = (wrapper: ReturnType<typeof setup>["wrapper"]) =>
  createHookHarness(
    useTaskCloseConfirmDialog,
    {
      task,
      enabled: true,
      initiallyOpen: true,
      run: async (taskId: string) => createWireTaskCardFixture({ id: taskId, status: "closed" }),
      onSucceeded: () => {},
    },
    { wrapper },
  );

const pass = async (ms: number): Promise<void> => {
  await act(async () => jest.advanceTimersByTime(ms));
};

afterEach(async () => {
  await pass(DIALOG_READ_FRESH_MS);
});

describe("startTaskDialogReads", () => {
  test("lets the close confirmation open with its content and without another read", async () => {
    const { host, wrapper, signal, settle } = setup();
    await signal(CLOSE);
    await settle();

    const renders: boolean[] = [];
    const harness = createHookHarness(
      () => {
        const { dialog } = useTaskCloseConfirmDialog({
          task,
          enabled: true,
          initiallyOpen: true,
          run: undefined,
          onSucceeded: () => {},
        });
        renders.push(dialog.isPreparing);
        return dialog;
      },
      undefined,
      { wrapper },
    );
    await harness.mount();

    expect(renders).not.toContain(true);
    expect(harness.getLatest().confirmDisabled).toBe(false);
    expect(harness.getLatest().impact.uncommittedFileCount).toBe(1);
    expect(harness.getLatest().impact.activeSessionCount).toBe(2);
    expect(host.taskWorktreeCleanupImpactGet).toHaveBeenCalledTimes(1);
    expect(host.taskStopImpactGet).toHaveBeenCalledTimes(1);
    expect(host.taskWorktreeOwnersGet).toHaveBeenCalledTimes(1);
    expect(host.terminalList).toHaveBeenCalledTimes(1);
    await harness.unmount();
  });

  test.each(["delete", "reset_task"] satisfies TaskConfirmAction[])(
    "lets the %s confirmation open with its content",
    async (action) => {
      const { host, wrapper, signal, settle } = setup();
      await signal(
        action === "delete"
          ? { kind: "delete" }
          : { kind: "core", action: { confirmation: "reset_task" } },
      );
      await settle();

      const renders: boolean[] = [];
      const harness = createHookHarness(
        () => {
          const { dialog } = useTaskConfirmDialog({
            action,
            task,
            enabled: true,
            initiallyOpen: true,
            run: async () => {},
            onSucceeded: () => {},
          });
          renders.push(dialog.impact.isLoading);
          return dialog;
        },
        undefined,
        { wrapper },
      );
      await harness.mount();

      expect(renders).not.toContain(true);
      expect(harness.getLatest().impact.activeSessionCount).toBe(2);
      expect(host.taskStopImpactGet).toHaveBeenCalledTimes(1);
      expect(host.taskWorktreeOwnersGet).toHaveBeenCalledTimes(1);
      expect(host.taskWorktreeGet).toHaveBeenCalledTimes(1);
      await harness.unmount();
    },
  );

  test("blocks Confirm until an older early read runs again and shows the new files", async () => {
    const { host, wrapper, signal, settle } = setup();
    await signal(CLOSE);
    await settle();
    await pass(DIALOG_READ_FRESH_MS);
    await pass(1);
    const current = Promise.withResolvers<TaskWorktreeCleanupImpact>();
    host.taskWorktreeCleanupImpactGet.mockImplementation(() => current.promise);

    const harness = mountCloseDialog(wrapper);
    await harness.mount();
    expect(harness.getLatest().dialog.isPreparing).toBe(true);
    expect(harness.getLatest().dialog.confirmDisabled).toBe(true);
    expect(harness.getLatest().dialog.impact.uncommittedFileCount).toBe(0);

    await harness.run(() => current.resolve(cleanupImpact(3)));
    await waitFor(() => expect(harness.getLatest().dialog.confirmDisabled).toBe(false));
    expect(harness.getLatest().dialog.impact.uncommittedFileCount).toBe(3);
    await harness.unmount();
  });

  test("reads again when the dialog opens a second time", async () => {
    const { host, wrapper, signal, settle } = setup();
    await signal(CLOSE);
    await settle();
    const first = mountCloseDialog(wrapper);
    await first.mount();
    await first.unmount();
    host.taskWorktreeCleanupImpactGet.mockImplementation(async () => cleanupImpact(4));
    host.taskStopImpactGet.mockImplementation(async () => ({ stoppableSessionCount: 0 }));

    const second = mountCloseDialog(wrapper);
    await second.mount();
    await waitFor(() => expect(second.getLatest().dialog.confirmDisabled).toBe(false));
    expect(second.getLatest().dialog.impact.uncommittedFileCount).toBe(4);
    expect(second.getLatest().dialog.impact.activeSessionCount).toBe(0);
    expect(host.taskWorktreeCleanupImpactGet).toHaveBeenCalledTimes(2);
    await second.unmount();
  });

  test("shows a failed early read only in the dialog, where Retry works", async () => {
    const { host, feedback, wrapper, signal, settle } = setup();
    host.taskWorktreeCleanupImpactGet.mockImplementation(async () => {
      throw new Error("Git is locked");
    });
    await signal(CLOSE);
    await settle();
    expect(feedback).not.toHaveBeenCalled();

    const harness = mountCloseDialog(wrapper);
    await harness.mount();
    await waitFor(() => expect(harness.getLatest().dialog.impact.error).toContain("Git is locked"));
    expect(harness.getLatest().dialog.confirmDisabled).toBe(true);
    expect(feedback).not.toHaveBeenCalled();

    host.taskWorktreeCleanupImpactGet.mockImplementation(async () => cleanupImpact(2));
    await harness.run(({ dialog }) => dialog.impact.retry());
    await waitFor(() => expect(harness.getLatest().dialog.impact.error).toBeNull());
    expect(harness.getLatest().dialog.impact.uncommittedFileCount).toBe(2);
    await harness.unmount();
  });

  test("starts each read once for many signs, and none for an action without a dialog", async () => {
    const { host, signal, settle } = setup();
    for (let index = 0; index < 10; index += 1) await signal(CLOSE);
    await settle();
    for (let index = 0; index < 10; index += 1) await signal(CLOSE);
    expect(host.taskWorktreeCleanupImpactGet).toHaveBeenCalledTimes(1);
    expect(host.taskStopImpactGet).toHaveBeenCalledTimes(1);
    expect(host.taskApprovalContextGet).not.toHaveBeenCalled();

    const other = setup();
    await other.signal({ kind: "workflow", action: "open_builder" });
    for (const read of Object.values(other.host)) expect(read).not.toHaveBeenCalled();
  });

  test("starts the reads of the approval and of a worktree reset", async () => {
    const approval = setup();
    await approval.signal({ kind: "workflow", action: "human_approve" });
    expect(approval.host.taskApprovalContextGet).toHaveBeenCalledTimes(1);
    expect(approval.host.taskWorktreeCleanupImpactGet).toHaveBeenCalledTimes(1);

    const reset = setup();
    await reset.signal({ kind: "workflow", action: "reset_implementation" });
    expect(reset.host.taskApprovalContextGet).not.toHaveBeenCalled();
    expect(reset.host.taskStopImpactGet).toHaveBeenCalledWith(
      { workspaceId: TEST_ACTIVE_WORKSPACE.workspaceId },
      ["TASK-1"],
      expect.objectContaining({ operation: "reset_implementation" }),
    );
  });
});
