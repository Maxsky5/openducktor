import "../../test-support/dom-environment";
import { describe, expect, mock, test } from "bun:test";
import type { GitLocalChanges } from "@openducktor/contracts";
import type { HostClient } from "@openducktor/host-client";
import { QueryObserver, useQueryClient } from "@tanstack/react-query";
import { localChangesQueryOptions } from "../../queries/git";
import { testWorkspaceCheckout } from "../../test-support/runner-fixture";
import { waitForExpectation } from "../../test-support/wait-for-expectation";
import { taskStopImpactQueryOptions } from "../../queries/task-stop-impact";
import { ClientConnectionProvider } from "../../connection/client-connection-react";
import { createFeedbackFake } from "../../test-support/feedback-fake";
import { createTestClientConnection } from "../../test-support/test-client-connection";
import { createHookHarness } from "../../test-support/react-hook-harness";
import { createTaskCardFixture } from "../../test-support/shared-test-fixtures";
import type { AgentSessionReadPort } from "../../queries/agent-sessions";
import type { UseTaskOperationsResult } from "./task-operations-types";
import { useTaskResetOperations } from "./use-task-reset-operations";

const createHarness = ({
  agentSessionsListForTasks,
  refreshTaskData,
  taskResetImplementationError,
  client = {},
}: {
  agentSessionsListForTasks: AgentSessionReadPort["agentSessionsListForTasks"];
  refreshTaskData: UseTaskOperationsResult["refreshTaskData"];
  taskResetImplementationError?: Error;
  client?: Partial<HostClient>;
}) => {
  const taskReset = mock(async () => createTaskCardFixture({ id: "A", status: "open" }));
  const taskApplyEvent = mock(async () => {
    if (taskResetImplementationError) {
      throw taskResetImplementationError;
    }
    return createTaskCardFixture({ id: "A", status: "ready_for_dev" });
  });
  const feedback = createFeedbackFake();
  const connection = createTestClientConnection({
    client: { agentSessionsListForTasks, taskReset, taskApplyEvent, ...client },
    feedback,
  });
  const harness = createHookHarness(
    () => {
      const queryClient = useQueryClient();
      const operations = useTaskResetOperations({
        activeWorkspaceId: "workspace-1",
        refreshTaskData,
      });
      return { operations, queryClient };
    },
    undefined,
    {
      wrapper: ({ children }) => (
        <ClientConnectionProvider connection={connection}>{children}</ClientConnectionProvider>
      ),
    },
  );

  return {
    connection,
    feedback,
    harness,
    taskReset,
    taskApplyEvent,
  };
};

describe("useTaskResetOperations", () => {
  test("refreshes the task after a reset and reports no notice", async () => {
    const refreshTaskData = mock<UseTaskOperationsResult["refreshTaskData"]>(async () => {});
    const setup = createHarness({
      agentSessionsListForTasks: async (_workspace, taskIds) =>
        taskIds.map((taskId) => ({ taskId, agentSessions: [] })),
      refreshTaskData,
    });

    try {
      await setup.harness.mount();
      await setup.harness.run(async ({ operations }) => {
        await operations.resetTaskImplementation("A", "reset-implementation");
        await operations.resetTask("B");
      });

      expect(refreshTaskData.mock.calls).toEqual([
        [{ workspaceId: "workspace-1" }, "A"],
        [{ workspaceId: "workspace-1" }, "B"],
      ]);
      expect(setup.feedback.shown).toEqual([]);
      expect(setup.connection.backgroundOperations.getSnapshot()).toMatchObject([
        { action: "Reset implementation", phase: "succeeded" },
        { action: "Reset task", phase: "succeeded" },
      ]);
    } finally {
      await setup.harness.unmount();
    }
  });

  test("records an unconfirmed reset result without a refresh or a notice", async () => {
    const resetFailure = new Error("reset failed");
    const refreshTaskData = mock(async () => undefined);
    const setup = createHarness({
      agentSessionsListForTasks: async () => [],
      refreshTaskData,
      taskResetImplementationError: resetFailure,
      client: {
        taskReset: async () => {
          throw resetFailure;
        },
      },
    });

    try {
      await setup.harness.mount();
      await setup.harness.run(async ({ operations }) => {
        await expect(operations.resetTaskImplementation("A", "reset-implementation")).rejects.toBe(
          resetFailure,
        );
        await expect(operations.resetTask("B")).rejects.toBe(resetFailure);
      });

      expect(refreshTaskData).not.toHaveBeenCalled();
      expect(setup.feedback.shownOf("error")).toEqual([]);
      expect(setup.connection.backgroundOperations.getSnapshot()).toMatchObject([
        { action: "Reset implementation", phase: "unconfirmed" },
        { action: "Reset task", phase: "unconfirmed" },
      ]);
    } finally {
      await setup.harness.unmount();
    }
  });

  test("reports a session refresh failure without rejecting a successful reset", async () => {
    const metadataError = new Error("metadata unavailable");
    const setup = createHarness({
      agentSessionsListForTasks: async () => {
        throw metadataError;
      },
      refreshTaskData: async () => undefined,
    });

    try {
      await setup.harness.mount();
      await setup.harness.run(async ({ operations }) => {
        await operations.resetTaskImplementation("A", "reset-implementation");
      });

      expect(setup.taskApplyEvent).toHaveBeenCalledWith(
        { workspaceId: "workspace-1" },
        "A",
        "reset-implementation",
        { operationId: expect.any(String) },
      );
      expect(setup.feedback.shownOf("error")).toEqual([
        {
          kind: "error",
          message: "Could not refresh task",
          options: { description: "The reset worked. workspace-1 · A: metadata unavailable" },
        },
      ]);
    } finally {
      await setup.harness.unmount();
    }
  });

  test("reports both refresh failures without rejecting a successful task reset", async () => {
    const setup = createHarness({
      agentSessionsListForTasks: async () => {
        throw new Error("metadata unavailable");
      },
      refreshTaskData: async () => {
        throw new Error("task state unavailable");
      },
    });

    try {
      await setup.harness.mount();
      await setup.harness.run(async ({ operations }) => {
        await operations.resetTask("A");
      });

      expect(setup.taskReset).toHaveBeenCalledWith({ workspaceId: "workspace-1" }, "A", {
        operationId: expect.any(String),
      });
      expect(setup.feedback.shownOf("error")).toEqual([
        {
          kind: "error",
          message: "Could not refresh task",
          options: {
            description:
              "The reset worked. workspace-1 · A: Post-reset metadata refreshes failed: metadata unavailable; task state unavailable",
          },
        },
      ]);
    } finally {
      await setup.harness.unmount();
    }
  });

  test("reads the shown Git changes of the workspace again after Reset Implementation", async () => {
    const worktree = "/repo/.worktrees/A";
    let fileName = "before-reset.ts";
    const gitGetLocalChanges = mock(async () => localChanges(worktree, fileName));
    const setup = createHarness({
      agentSessionsListForTasks: async () => [],
      refreshTaskData: async () => undefined,
      client: { gitGetLocalChanges },
    });
    const { queryClient } = setup.connection;
    // The session Git panel keeps its reads until a refresh or a Git change.
    const panelRead = (workspaceId: string) =>
      new QueryObserver(queryClient, {
        ...localChangesQueryOptions(
          testWorkspaceCheckout("/repo", workspaceId),
          worktree,
          "branch:odt/A",
        ),
        staleTime: Number.POSITIVE_INFINITY,
      });
    const taskPanel = panelRead("workspace-1");
    const otherPanel = panelRead("workspace-2");
    const stopTaskPanel = taskPanel.subscribe(() => {});
    const stopOtherPanel = otherPanel.subscribe(() => {});
    try {
      await setup.harness.mount();
      const shownFile = (panel: typeof taskPanel) =>
        panel.getCurrentResult().data?.fileStatuses[0]?.path;
      await waitForExpectation(() => {
        expect(shownFile(taskPanel)).toBe("before-reset.ts");
        expect(shownFile(otherPanel)).toBe("before-reset.ts");
      });
      fileName = "after-reset.ts";

      await setup.harness.run(async ({ operations }) => {
        await operations.resetTaskImplementation("A", "reset-implementation");
      });

      await waitForExpectation(() => expect(shownFile(taskPanel)).toBe("after-reset.ts"));
      expect(shownFile(otherPanel)).toBe("before-reset.ts");
      expect(gitGetLocalChanges).toHaveBeenCalledTimes(3);
    } finally {
      stopTaskPanel();
      stopOtherPanel();
      await setup.harness.unmount();
      queryClient.clear();
    }
  });

  test("invalidates stop impact after a failed reset attempt", async () => {
    const setup = createHarness({
      agentSessionsListForTasks: async () => [],
      refreshTaskData: async () => undefined,
      taskResetImplementationError: new Error("reset failed"),
    });
    const queryKey = taskStopImpactQueryOptions({
      workspaceId: "workspace-1",
      taskIds: ["A"],
      preview: { operation: "reset_implementation", eventId: "reset-implementation" },
    }).queryKey;

    try {
      await setup.harness.mount();
      await setup.harness.run(({ queryClient }) => {
        queryClient.setQueryData(queryKey, { stoppableSessionCount: 1 });
      });
      await expect(
        setup.harness.run(async ({ operations }) => {
          await operations.resetTaskImplementation("A", "reset-implementation");
        }),
      ).rejects.toThrow("reset failed");
      let isInvalidated: boolean | undefined;
      await setup.harness.run(({ queryClient }) => {
        isInvalidated = queryClient.getQueryState(queryKey)?.isInvalidated;
      });
      expect(isInvalidated).toBe(true);
    } finally {
      await setup.harness.unmount();
    }
  });
});

/** Local changes of one modified file. */
const localChanges = (workingDir: string, path: string): GitLocalChanges => {
  const fileStatuses = [{ path, status: "modified", staged: false }];
  const snapshot = { hashVersion: 2, statusHash: "0123456789abcdef", diffHash: "fedcba9876543210" };
  return {
    currentBranch: { name: "odt/A", detached: false },
    fileStatuses,
    unstaged: { fileStatuses, fileDiffs: [], snapshot },
    staged: { fileStatuses: [], fileDiffs: [], snapshot },
    conflicted: { fileStatuses: [], fileDiffs: [] },
    upstreamAheadBehind: { outcome: "untracked", ahead: 0 },
    snapshot: {
      effectiveWorkingDir: workingDir,
      targetBranch: "origin/main",
      diffScope: "uncommitted",
      observedAtMs: 1,
      ...snapshot,
    },
  };
};
