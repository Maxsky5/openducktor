import { describe, expect, mock, test } from "bun:test";
import type { PropsWithChildren, ReactElement } from "react";
import {
  type TaskWorkflowActions,
  TaskWorkflowActionsContext,
} from "@openducktor/frontend-core/tasks/workflow/task-workflow-actions-context";
import { createHookHarness as createSharedHookHarness } from "@openducktor/frontend-core/test-support/react-hook-harness";
import {
  createTaskCardFixture,
  createTaskWorkflowActionsFixture,
} from "@/test-utils/shared-test-fixtures";
import { useAgentStudioShellTaskActions } from "./use-agent-studio-shell-task-actions";

type HookArgs = Parameters<typeof useAgentStudioShellTaskActions>[0];

const createArgs = (overrides: Partial<HookArgs> = {}): HookArgs => ({
  selectedTask: createTaskCardFixture({ id: "task-1" }),
  linkingMergedPullRequestTaskId: null,
  pendingMergedPullRequest: {
    taskId: "task-1",
    taskTitle: "Original task",
    taskRunnerId: null,
    taskRemoveWorktreeOnClose: null,
    pullRequest: {
      providerId: "github",
      number: 268,
      url: "https://github.com/Maxsky5/openducktor/pull/268",
      state: "merged",
      createdAt: "2026-03-20T11:00:00Z",
      updatedAt: "2026-03-20T11:21:32Z",
      lastSyncedAt: "2026-03-20T11:21:32Z",
      mergedAt: "2026-03-20T11:21:32Z",
      closedAt: "2026-03-20T11:21:32Z",
    },
  },
  syncPullRequests: mock(async () => undefined),
  linkMergedPullRequest: mock(async () => undefined),
  cancelLinkMergedPullRequest: mock(() => undefined),
  ...overrides,
});

const createHookHarness = (initialProps: HookArgs, workflow: Partial<TaskWorkflowActions> = {}) =>
  createSharedHookHarness(useAgentStudioShellTaskActions, initialProps, {
    wrapper: ({ children }: PropsWithChildren): ReactElement => (
      <TaskWorkflowActionsContext.Provider value={createTaskWorkflowActionsFixture(workflow)}>
        {children}
      </TaskWorkflowActionsContext.Provider>
    ),
  });

describe("useAgentStudioShellTaskActions", () => {
  test("wires pull-request actions into the shell and merged PR models", async () => {
    const syncPullRequests = mock(async (_taskId: string) => undefined);
    const linkMergedPullRequest = mock(async () => undefined);
    const cancelLinkMergedPullRequest = mock(() => undefined);
    const args = createArgs({
      linkingMergedPullRequestTaskId: "task-1",
      syncPullRequests,
      linkMergedPullRequest,
      cancelLinkMergedPullRequest,
    });
    const harness = createHookHarness(args);

    try {
      await harness.mount();

      const state = harness.getLatest();
      state.onDetectPullRequest("task-1");
      state.mergedPullRequestModal?.onConfirm({ removeWorktree: true });
      state.mergedPullRequestModal?.onCancel();

      expect(state.mergedPullRequestModal?.isLinking).toBe(true);
      expect(syncPullRequests).toHaveBeenCalledWith("task-1");
      expect(linkMergedPullRequest).toHaveBeenCalled();
      expect(cancelLinkMergedPullRequest).toHaveBeenCalled();
    } finally {
      await harness.unmount();
    }
  });

  test.each<[string | null, [string][]]>([
    ["task-1", [["task-1"]]],
    [null, []],
  ])("opens the details of the selected task %s", async (selectedTaskId, calls) => {
    const onOpenTaskDetails = mock((_taskId: string) => {});
    const harness = createHookHarness(
      createArgs({
        selectedTask: selectedTaskId ? createTaskCardFixture({ id: selectedTaskId }) : null,
      }),
      { onOpenTaskDetails },
    );

    try {
      await harness.mount();
      harness.getLatest().openTaskDetails();

      expect(onOpenTaskDetails.mock.calls).toEqual(calls);
    } finally {
      await harness.unmount();
    }
  });

  test("omits the merged PR modal when no merged PR is pending", async () => {
    const harness = createHookHarness(createArgs({ pendingMergedPullRequest: null }));

    try {
      await harness.mount();

      expect(harness.getLatest().mergedPullRequestModal).toBeNull();
    } finally {
      await harness.unmount();
    }
  });
});
