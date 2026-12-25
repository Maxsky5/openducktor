import "../../test-support/dom-environment";
import { afterEach, describe, expect, jest, mock, test } from "bun:test";
import type {
  RepositoryGitProviderContext,
  TaskWorktreeCleanupImpact,
  WorkspaceRef,
} from "@openducktor/contracts";
import { act, waitFor } from "@testing-library/react";
import { EARLY_DIALOG_READ_MS } from "../../queries/early-dialog-read";
import { repositoryGitProviderContextQueryOptions } from "../../queries/git-provider-context";
import {
  createActiveWorkspaceWrapper,
  TEST_ACTIVE_WORKSPACE,
} from "../../test-support/active-workspace-wrapper";
import { enableReactActEnvironment } from "../../test-support/react-act-environment";
import { createHookHarness } from "../../test-support/react-hook-harness";
import {
  createGitProviderContextFixture,
  createTaskCardFixture,
  createWireTaskCardFixture,
} from "../../test-support/shared-test-fixtures";
import { createTestClientConnection } from "../../test-support/test-client-connection";
import { setupTestingLibraryFakeTimers } from "../../test-support/testing-library-fake-timers";
import { noTaskWorktreeOwners } from "../../test-support/worktree-owners-read";
import { confirmButtonState } from "../details/task-cleanup-impact-model";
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

const setup = ({ provider }: { provider?: RepositoryGitProviderContext | undefined } = {}) => {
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
    workspaceGetGitProviderContext: mock(async () => null),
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
  if (provider !== undefined)
    connection.queryClient.setQueryData(
      repositoryGitProviderContextQueryOptions(TEST_ACTIVE_WORKSPACE).queryKey,
      provider,
    );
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

const closeDialogProps = {
  task,
  enabled: true,
  initiallyOpen: true,
  run: async (taskId: string) => createWireTaskCardFixture({ id: taskId, status: "closed" }),
  onSucceeded: () => {},
};

const mountCloseDialog = (wrapper: ReturnType<typeof setup>["wrapper"]) =>
  createHookHarness(useTaskCloseConfirmDialog, closeDialogProps, { wrapper });

const pass = async (ms: number): Promise<void> => {
  await act(async () => jest.advanceTimersByTime(ms));
};

afterEach(async () => {
  await pass(EARLY_DIALOG_READ_MS);
});

describe("startTaskDialogReads", () => {
  test("shows the early result at once, and Confirm waits for the read of the opening", async () => {
    const { host, wrapper, signal, settle } = setup();
    await signal(CLOSE);
    await settle();
    const current = Promise.withResolvers<TaskWorktreeCleanupImpact>();
    host.taskWorktreeCleanupImpactGet.mockImplementation(() => current.promise);
    host.taskStopImpactGet.mockImplementation(async () => ({ stoppableSessionCount: 3 }));

    const preparing: boolean[] = [];
    const harness = createHookHarness(
      () => {
        const { dialog } = useTaskCloseConfirmDialog(closeDialogProps);
        preparing.push(dialog.isPreparing);
        return dialog;
      },
      undefined,
      { wrapper },
    );
    await harness.mount();
    await settle();

    expect(harness.getLatest().impact.uncommittedFileCount).toBe(1);
    await waitFor(() => expect(harness.getLatest().impact.activeSessionCount).toBe(3));
    expect(harness.getLatest().confirmDisabled).toBe(true);
    expect(harness.getLatest().isRefreshing).toBe(true);

    await harness.run(() => current.resolve(cleanupImpact(2)));
    await waitFor(() => expect(harness.getLatest().confirmDisabled).toBe(false));
    expect(harness.getLatest().impact.uncommittedFileCount).toBe(2);
    expect(harness.getLatest().isRefreshing).toBe(false);
    expect(preparing).not.toContain(true);
    expect(host.taskWorktreeCleanupImpactGet).toHaveBeenCalledTimes(2);
    expect(host.taskStopImpactGet).toHaveBeenCalledTimes(2);
    expect(host.taskWorktreeOwnersGet).toHaveBeenCalledTimes(2);
    expect(host.terminalList).toHaveBeenCalledTimes(2);
    await harness.unmount();
  });

  test.each(["delete", "reset_task"] satisfies TaskConfirmAction[])(
    "shows the early result of %s at once, and Confirm waits for the read of the opening",
    async (action) => {
      const { host, wrapper, signal, settle } = setup();
      await signal(
        action === "delete"
          ? { kind: "delete" }
          : { kind: "core", action: { confirmation: "reset_task" } },
      );
      await settle();
      const current = Promise.withResolvers<{ stoppableSessionCount: number }>();
      host.taskStopImpactGet.mockImplementation(() => current.promise);

      const busy: boolean[] = [];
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
          const labels = { idle: "Run", pending: "Running…", checking: "Checking…" };
          const confirm = confirmButtonState(dialog.impact, dialog.operation, labels);
          busy.push(confirm.isBusy);
          return { impact: dialog.impact, confirm };
        },
        undefined,
        { wrapper },
      );
      await harness.mount();
      await settle();

      expect(harness.getLatest().impact.activeSessionCount).toBe(2);
      expect(harness.getLatest().confirm).toEqual({
        isBusy: false,
        disabled: true,
        isRefreshing: true,
        label: "Run",
      });

      await harness.run(() => current.resolve({ stoppableSessionCount: 5 }));
      await waitFor(() => expect(harness.getLatest().confirm.disabled).toBe(false));
      expect(harness.getLatest().impact.activeSessionCount).toBe(5);
      expect(busy).not.toContain(true);
      expect(host.taskWorktreeGet).toHaveBeenCalledTimes(1);
      await harness.unmount();
    },
  );

  test("shares an early read that still runs when the dialog opens", async () => {
    const { host, wrapper, signal, settle } = setup();
    const running = Promise.withResolvers<TaskWorktreeCleanupImpact>();
    host.taskWorktreeCleanupImpactGet.mockImplementation(() => running.promise);
    await signal(CLOSE);
    await settle();
    const harness = mountCloseDialog(wrapper);
    await harness.mount();
    expect(harness.getLatest().dialog.isPreparing).toBe(true);
    expect(harness.getLatest().dialog.confirmDisabled).toBe(true);
    await harness.run(() => running.resolve(cleanupImpact(1)));
    await waitFor(() => expect(harness.getLatest().dialog.impact.isReady).toBe(true));
    expect(host.taskWorktreeCleanupImpactGet).toHaveBeenCalledTimes(1);
    await harness.unmount();
  });

  test("shows the loader when the early result is too old", async () => {
    const { wrapper, signal, settle } = setup();
    await signal(CLOSE);
    await settle();
    await pass(EARLY_DIALOG_READ_MS);
    await pass(1);
    const harness = mountCloseDialog(wrapper);
    await harness.mount();
    expect(harness.getLatest().dialog.isPreparing).toBe(true);
    expect(harness.getLatest().dialog.isRefreshing).toBe(false);
    await harness.unmount();
  });

  test("refuses Confirm and shows the error when the read of the opening fails", async () => {
    const { host, wrapper, signal, settle } = setup();
    await signal(CLOSE);
    await settle();
    host.taskWorktreeCleanupImpactGet.mockImplementation(async () => {
      throw new Error("Git is locked");
    });
    const harness = mountCloseDialog(wrapper);
    await harness.mount();
    await waitFor(() => expect(harness.getLatest().dialog.impact.error).toContain("Git is locked"));
    expect(harness.getLatest().dialog.confirmDisabled).toBe(true);
    expect(harness.getLatest().dialog.isRefreshing).toBe(false);

    host.taskWorktreeCleanupImpactGet.mockImplementation(async () => cleanupImpact(2));
    await harness.run(({ dialog }) => dialog.impact.retry());
    await waitFor(() => expect(harness.getLatest().dialog.confirmDisabled).toBe(false));
    expect(harness.getLatest().dialog.impact.uncommittedFileCount).toBe(2);
    await harness.unmount();
  });

  test("keeps a failed early read silent, and the dialog reads again", async () => {
    const { host, feedback, wrapper, signal, settle } = setup();
    host.taskWorktreeCleanupImpactGet.mockImplementationOnce(async () => {
      throw new Error("Git is locked");
    });
    await signal(CLOSE);
    await settle();
    const harness = mountCloseDialog(wrapper);
    await harness.mount();
    expect(harness.getLatest().dialog.isPreparing).toBe(true);
    await waitFor(() => expect(harness.getLatest().dialog.impact.isReady).toBe(true));
    expect(harness.getLatest().dialog.impact.error).toBeNull();
    expect(feedback).not.toHaveBeenCalled();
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

  test("starts the approval reads only without a configured Git provider", async () => {
    const approve: TaskActionTarget = { kind: "workflow", action: "human_approve" };
    const local = setup({ provider: null });
    await local.signal(approve);
    expect(local.host.taskApprovalContextGet).toHaveBeenCalledTimes(1);
    expect(local.host.taskWorktreeCleanupImpactGet).toHaveBeenCalledTimes(1);

    for (const provider of [createGitProviderContextFixture(), undefined]) {
      const other = setup({ provider });
      await other.signal(approve);
      for (const read of Object.values(other.host)) expect(read).not.toHaveBeenCalled();
    }
  });

  test("starts the reads of a worktree reset", async () => {
    const { host, signal } = setup();
    await signal({ kind: "workflow", action: "reset_implementation" });
    expect(host.taskApprovalContextGet).not.toHaveBeenCalled();
    expect(host.taskStopImpactGet).toHaveBeenCalledWith(
      { workspaceId: TEST_ACTIVE_WORKSPACE.workspaceId },
      ["TASK-1"],
      expect.objectContaining({ operation: "reset_implementation" }),
    );
  });
});
