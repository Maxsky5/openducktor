import { createWireTaskCardFixture } from "../../test-support/shared-test-fixtures";
import type { WorkspaceRef } from "@openducktor/contracts";
import { noTaskWorktreeOwners } from "../../test-support/worktree-owners-read";
import "../../test-support/dom-environment";
import { describe, expect, jest, mock, test } from "bun:test";
import { waitFor } from "@testing-library/react";
import {
  createActiveWorkspaceWrapper,
  TEST_ACTIVE_WORKSPACE,
} from "../../test-support/active-workspace-wrapper";
import { enableReactActEnvironment } from "../../test-support/react-act-environment";
import { createHookHarness } from "../../test-support/react-hook-harness";
import {
  createSettingsSnapshotFixture,
  createTaskCardFixture,
} from "../../test-support/shared-test-fixtures";
import { createTestClientConnection } from "../../test-support/test-client-connection";
import { setupTestingLibraryFakeTimers } from "../../test-support/testing-library-fake-timers";
import { useTaskCloseConfirmDialog } from "./use-task-close-confirm-dialog";

enableReactActEnvironment();
setupTestingLibraryFakeTimers();

const task = createTaskCardFixture({ id: "TASK-1", title: "Add login", status: "human_review" });

/** A read that waits until the test releases it, so the test sees it in flight. */
type HeldRead = { read: Promise<void> | null; release: () => void };

describe("useTaskCloseConfirmDialog", () => {
  test.each([
    { choice: true, mergePending: false },
    { choice: false, mergePending: false },
    { choice: null, mergePending: false },
    { choice: false, mergePending: true },
  ])("only waits for required close data: %j", async ({ choice, mergePending }) => {
    const settings = Promise.withResolvers<ReturnType<typeof createSettingsSnapshotFixture>>();
    const mergeStatus = Promise.withResolvers<
      WorkspaceRef & { tasks: []; autoCloseFailures: [] }
    >();
    const terminalList = mock(async () => {
      throw new Error("Runner offline");
    });
    const connection = createTestClientConnection({
      client: {
        taskWorktreeCleanupImpactGet: async () => ({
          worktreePaths: [],
          branchNames: [],
          uncommittedFileCount: 0,
          mergeCandidate: false,
          branchOid: null,
        }),
        terminalList,
        taskStopImpactGet: async () => ({ stoppableSessionCount: 0 }),
        taskWorktreeOwnersGet: async () => noTaskWorktreeOwners,
        taskMergeStatusGet: async (scope: WorkspaceRef) =>
          mergePending ? mergeStatus.promise : { ...scope, tasks: [], autoCloseFailures: [] },
        workspaceGetSettingsSnapshot: () => settings.promise,
      },
    });
    const harness = createHookHarness(
      useTaskCloseConfirmDialog,
      {
        task: { ...task, runnerId: null, removeWorktreeOnClose: choice },
        enabled: true,
        initiallyOpen: true,
        run: mock(async (taskId: string) =>
          createWireTaskCardFixture({ id: taskId, status: "closed" }),
        ),
        onSucceeded: () => {},
      },
      { wrapper: createActiveWorkspaceWrapper(connection) },
    );
    try {
      await harness.mount();
      await waitFor(() => expect(harness.getLatest().dialog.impact.isReady).toBe(true));
      expect(terminalList).not.toHaveBeenCalled();
      if (choice === null) {
        expect(harness.getLatest().dialog.isPreparing).toBe(true);
        expect(harness.getLatest().dialog.confirmDisabled).toBe(true);
        await harness.run(() => settings.resolve(createSettingsSnapshotFixture()));
      }
      await waitFor(() => expect(harness.getLatest().dialog.confirmDisabled).toBe(false));
      if (choice !== null) expect(harness.getLatest().dialog.removeWorktree).toBe(choice);
    } finally {
      settings.resolve(createSettingsSnapshotFixture());
      mergeStatus.resolve({
        workspaceId: TEST_ACTIVE_WORKSPACE.workspaceId,
        tasks: [],
        autoCloseFailures: [],
      });
      await harness.unmount();
      await connection.dispose();
    }
  });

  test("shows its content only when the owner read has its first result", async () => {
    const owners = Promise.withResolvers<typeof noTaskWorktreeOwners>();
    const connection = createTestClientConnection({
      client: {
        taskWorktreeCleanupImpactGet: async () => ({
          worktreePaths: ["/worktrees/TASK-1"],
          branchNames: ["odt/TASK-1"],
          uncommittedFileCount: 0,
          mergeCandidate: false,
          branchOid: null,
        }),
        terminalList: async () => ({ hostInstanceId: "host", revision: 1, terminals: [] }),
        taskStopImpactGet: async () => ({ stoppableSessionCount: 0 }),
        taskWorktreeOwnersGet: () => owners.promise,
        taskMergeStatusGet: async (scope: WorkspaceRef) => ({
          ...scope,
          tasks: [],
          autoCloseFailures: [],
        }),
        workspaceGetSettingsSnapshot: async () => createSettingsSnapshotFixture(),
      },
    });
    const harness = createHookHarness(
      useTaskCloseConfirmDialog,
      {
        // The close keeps the worktree, so a later choice to remove it shows the owners at once.
        task: { ...task, removeWorktreeOnClose: false },
        enabled: true,
        initiallyOpen: true,
        run: mock(async (taskId: string) =>
          createWireTaskCardFixture({ id: taskId, status: "closed" }),
        ),
        onSucceeded: () => {},
      },
      { wrapper: createActiveWorkspaceWrapper(connection) },
    );
    try {
      await harness.mount();
      await waitFor(() =>
        expect(harness.getLatest().dialog.impact.worktreePaths).toEqual(["/worktrees/TASK-1"]),
      );
      expect(harness.getLatest().dialog.impact.isReady).toBe(false);
      expect(harness.getLatest().dialog.isPreparing).toBe(true);

      await harness.run(() => owners.resolve(noTaskWorktreeOwners));
      await waitFor(() => expect(harness.getLatest().dialog.isPreparing).toBe(false));
      expect(harness.getLatest().dialog.impact.worktreeOwners.owners).toEqual(
        noTaskWorktreeOwners.owners,
      );
    } finally {
      owners.resolve(noTaskWorktreeOwners);
      await harness.unmount();
      await connection.dispose();
    }
  });

  test("keeps the shown impact while it closes, and shows the loader again when it reopens", async () => {
    const held: HeldRead = { read: null, release: () => {} };
    const impactGet = mock(async () => {
      if (held.read) await held.read;
      return {
        worktreePaths: ["/worktrees/TASK-1"],
        branchNames: ["odt/TASK-1"],
        uncommittedFileCount: 0,
        mergeCandidate: false,
        branchOid: "tip",
      };
    });
    const connection = createTestClientConnection({
      client: {
        taskWorktreeCleanupImpactGet: impactGet,
        terminalList: async () => ({ hostInstanceId: "host", revision: 1, terminals: [] }),
        taskStopImpactGet: async () => ({ stoppableSessionCount: 1 }),
        taskMergeStatusGet: async (scope: WorkspaceRef) => ({
          ...scope,
          tasks: [],
          autoCloseFailures: [],
        }),
        workspaceGetSettingsSnapshot: async () => createSettingsSnapshotFixture(),
      },
    });
    const harness = createHookHarness(
      useTaskCloseConfirmDialog,
      {
        task,
        enabled: true,
        run: mock(async (taskId: string) =>
          createWireTaskCardFixture({ id: taskId, status: "closed" }),
        ),
        onSucceeded: () => {},
      },
      { wrapper: createActiveWorkspaceWrapper(connection) },
    );

    try {
      await harness.mount();
      await harness.run((state) => state.openDialog());
      expect(harness.getLatest().dialog.isPreparing).toBe(true);
      await waitFor(() => expect(harness.getLatest().dialog.impact.isReady).toBe(true));
      expect(harness.getLatest().dialog.impact.worktreePaths).toEqual(["/worktrees/TASK-1"]);
      // The loader stays at least 500 ms, and Confirm waits for it.
      expect(harness.getLatest().dialog.isPreparing).toBe(true);
      expect(harness.getLatest().dialog.confirmDisabled).toBe(true);

      // The exit animation still shows what the dialog showed.
      await harness.run((state) => state.dialog.onCancel());
      expect(harness.getLatest().dialog.open).toBe(false);
      expect(harness.getLatest().dialog.impact.worktreePaths).toEqual(["/worktrees/TASK-1"]);
      expect(harness.getLatest().dialog.impact.activeSessionCount).toBe(1);

      // The closed dialog drops its read one timer tick later. A new opening then shows the
      // loader until its own read ends.
      await harness.run(() => {
        jest.advanceTimersByTime(0);
      });
      held.read = new Promise<void>((resolve) => {
        held.release = resolve;
      });
      await harness.run((state) => state.openDialog());
      expect(harness.getLatest().dialog.isPreparing).toBe(true);
      await harness.run(() => held.release());
      await waitFor(() => expect(harness.getLatest().dialog.impact.isReady).toBe(true));
      expect(impactGet).toHaveBeenCalledTimes(2);
    } finally {
      await harness.unmount();
    }
  });
});
