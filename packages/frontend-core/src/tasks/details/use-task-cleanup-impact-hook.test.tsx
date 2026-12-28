import { TEST_RUNNER_ID } from "../../test-support/runner-fixture";
import type { WorkspaceRef } from "@openducktor/contracts";
import "../../test-support/dom-environment";
import { describe, expect, mock, test } from "bun:test";
import type { AgentSessionRecord } from "@openducktor/contracts";
import { useQueryClient } from "@tanstack/react-query";
import type { ClientConnection } from "../../connection/client-connection";
import { connectedHostConnectionState } from "../../connection/host-connection-state";
import { followHostConnection } from "../../connection/query-online-state";
import { agentSessionQueryKeys } from "../../queries/agent-sessions";
import { taskWorktreeQueryKeys } from "../../queries/build-runtime";
import {
  createActiveWorkspaceWrapper,
  TEST_ACTIVE_WORKSPACE,
} from "../../test-support/active-workspace-wrapper";
import { createHookHarness } from "../../test-support/react-hook-harness";
import { createTestClientConnection } from "../../test-support/test-client-connection";
import { useTaskCleanupImpact } from "./use-task-cleanup-impact";

const createSessionFixture = (): AgentSessionRecord => ({
  runnerId: TEST_RUNNER_ID,
  externalSessionId: "session-1",
  role: "build",
  runtimeKind: "opencode",
  workingDirectory: "/worktrees/task-1",
  startedAt: "2026-07-27T12:00:00.000Z",
  selectedModel: null,
});

const createHost = () => {
  const sessionFixture = createSessionFixture();
  const agentSessionsList = mock(async () => [sessionFixture]);
  const agentSessionsListForTasks = mock(async (_workspace: WorkspaceRef, taskIds: string[]) =>
    taskIds.map((taskId) => ({
      taskId,
      agentSessions: taskId === "task-1" ? [sessionFixture] : [],
    })),
  );
  const taskWorktreeGet = mock(async (_workspace: WorkspaceRef, taskId: string) => ({
    workingDirectory: `/worktrees/${taskId}`,
  }));
  const terminalList = mock(async (_input: { runnerId: string; filter: unknown }) => ({
    hostInstanceId: "host-1",
    revision: 1,
    terminals: [],
  }));

  return {
    calls: {
      agentSessionsList,
      agentSessionsListForTasks,
      taskWorktreeGet,
      terminalList,
    },
    connection: createTestClientConnection({
      client: { agentSessionsList, agentSessionsListForTasks, taskWorktreeGet, terminalList },
    }),
    sessionFixture,
  };
};

type HarnessProps = {
  enabled: boolean;
  tasks: Array<{ id: string; runnerId: string | null; pendingRunnerId?: string }>;
};

const createHarness = (initialProps: HarnessProps, connection: ClientConnection) =>
  createHookHarness(
    (props: HarnessProps) => {
      const queryClient = useQueryClient();
      const impact = useTaskCleanupImpact(props.tasks, props.enabled);
      return { impact, queryClient };
    },
    initialProps,
    { wrapper: createActiveWorkspaceWrapper(connection) },
  );

describe("useTaskCleanupImpact", () => {
  test("issues no cleanup commands while disabled", async () => {
    const { calls, connection } = createHost();
    const harness = createHarness(
      { enabled: false, tasks: [{ id: "task-1", runnerId: TEST_RUNNER_ID }] },
      connection,
    );

    try {
      await harness.mount();
      expect(harness.getLatest().impact).toMatchObject({
        impactError: null,
        isLoadingImpact: false,
        managedWorktreeCount: 0,
        terminalCount: 0,
      });
      expect(calls.agentSessionsListForTasks).not.toHaveBeenCalled();
      expect(calls.agentSessionsList).not.toHaveBeenCalled();
      expect(calls.taskWorktreeGet).not.toHaveBeenCalled();
      expect(calls.terminalList).not.toHaveBeenCalled();
    } finally {
      await harness.unmount();
    }
  });

  test.each(["online", "offline"])(
    "loads cold cleanup data once when the browser reports that it is %s",
    async (browserState) => {
      const { calls, connection } = createHost();
      // Only the host connection drives the online state of host reads.
      const stopOnlineState = followHostConnection(
        connection.queryClient,
        connectedHostConnectionState,
      );
      window.dispatchEvent(new Event(browserState));
      const harness = createHarness(
        {
          enabled: true,
          tasks: [
            { id: "task-2", runnerId: null, pendingRunnerId: TEST_RUNNER_ID },
            { id: "unassigned", runnerId: null },
            { id: "task-1", runnerId: TEST_RUNNER_ID },
          ],
        },
        connection,
      );

      try {
        await harness.mount();
        await harness.waitFor(({ impact }) => !impact.isLoadingImpact, 500);
        expect(calls.agentSessionsListForTasks).toHaveBeenCalledTimes(1);
        expect(calls.agentSessionsListForTasks).toHaveBeenCalledWith(
          {
            workspaceId: TEST_ACTIVE_WORKSPACE.workspaceId,
          },
          ["task-1", "task-2"],
        );
        expect(calls.agentSessionsList).not.toHaveBeenCalled();
        expect(calls.taskWorktreeGet).toHaveBeenCalledTimes(2);
        expect(calls.terminalList).toHaveBeenCalledTimes(2);
      } finally {
        try {
          await harness.unmount();
          await connection.dispose();
        } finally {
          stopOnlineState();
        }
      }
    },
  );

  test("reuses warm session and worktree cache entries", async () => {
    const { calls, connection, sessionFixture } = createHost();
    const initialProps = { enabled: false, tasks: [{ id: "task-1", runnerId: TEST_RUNNER_ID }] };
    const harness = createHarness(initialProps, connection);

    try {
      await harness.mount();
      const { queryClient } = harness.getLatest();
      queryClient.setQueryData(agentSessionQueryKeys.list(TEST_ACTIVE_WORKSPACE, "task-1"), [
        sessionFixture,
      ]);
      queryClient.setQueryData(
        taskWorktreeQueryKeys.taskWorktree({
          workspaceId: TEST_ACTIVE_WORKSPACE.workspaceId,
          taskId: "task-1",
        }),
        { workingDirectory: "/worktrees/task-1" },
      );

      await harness.update({ ...initialProps, enabled: true });
      await harness.waitFor(({ impact }) => !impact.isLoadingImpact);
      expect(calls.agentSessionsListForTasks).not.toHaveBeenCalled();
      expect(calls.agentSessionsList).not.toHaveBeenCalled();
      expect(calls.taskWorktreeGet).not.toHaveBeenCalled();
      expect(calls.terminalList).toHaveBeenCalledTimes(1);
    } finally {
      await harness.unmount();
    }
  });

  test("refreshes an invalidated session entry through its canonical per-task query", async () => {
    const { calls, connection, sessionFixture } = createHost();
    const refresh = Promise.withResolvers<AgentSessionRecord[]>();
    calls.agentSessionsListForTasks.mockImplementation(async (_repo, ids) =>
      Promise.all(ids.map(async (taskId) => ({ taskId, agentSessions: await refresh.promise }))),
    );
    const initialProps = { enabled: false, tasks: [{ id: "task-1", runnerId: TEST_RUNNER_ID }] };
    const harness = createHarness(initialProps, connection);

    try {
      await harness.mount();
      const { queryClient } = harness.getLatest();
      queryClient.setQueryData(agentSessionQueryKeys.list(TEST_ACTIVE_WORKSPACE, "task-1"), [
        sessionFixture,
      ]);
      await queryClient.invalidateQueries({
        queryKey: agentSessionQueryKeys.list(TEST_ACTIVE_WORKSPACE, "task-1"),
        exact: true,
        refetchType: "none",
      });

      await harness.update({ ...initialProps, enabled: true });
      await harness.waitFor(() => calls.agentSessionsListForTasks.mock.calls.length === 1);
      expect(harness.getLatest().impact.isLoadingImpact).toBe(true);
      await harness.run(() => refresh.resolve([sessionFixture]));
      await harness.waitFor(({ impact }) => !impact.isLoadingImpact);
      expect(calls.agentSessionsList).not.toHaveBeenCalled();
      expect(calls.agentSessionsListForTasks).toHaveBeenCalledTimes(1);
      expect(calls.agentSessionsListForTasks).toHaveBeenCalledWith(
        {
          workspaceId: TEST_ACTIVE_WORKSPACE.workspaceId,
        },
        ["task-1"],
      );
    } finally {
      await harness.unmount();
    }
  });

  test.each(["online", "offline"])(
    "shows a cleanup read failure when the browser reports that it is %s",
    async (browserState) => {
      const { calls, connection } = createHost();
      // Only the host connection drives the online state of host reads.
      const stopOnlineState = followHostConnection(
        connection.queryClient,
        connectedHostConnectionState,
      );
      window.dispatchEvent(new Event(browserState));
      calls.agentSessionsListForTasks.mockImplementation(async () => {
        throw new Error("batch session read failed");
      });
      const harness = createHarness(
        { enabled: true, tasks: [{ id: "task-1", runnerId: TEST_RUNNER_ID }] },
        connection,
      );

      try {
        await harness.mount();
        await harness.waitFor(
          ({ impact }) => impact.impactError !== null && !impact.isLoadingImpact,
          500,
        );
        expect(harness.getLatest().impact).toMatchObject({
          impactError: "Unable to load linked worktree cleanup impact.",
          isLoadingImpact: false,
        });
        expect(calls.agentSessionsListForTasks).toHaveBeenCalledTimes(1);
        expect(calls.agentSessionsList).not.toHaveBeenCalled();
      } finally {
        try {
          await harness.unmount();
          await connection.dispose();
        } finally {
          stopOnlineState();
        }
      }
    },
  );
});
