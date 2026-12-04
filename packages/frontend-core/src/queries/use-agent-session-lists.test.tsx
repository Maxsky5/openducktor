import type { WorkspaceRef } from "@openducktor/contracts";
import { workspaceRefFixture } from "../test-support/workspace-ref-fixture";
import "../test-support/dom-environment";
import { describe, expect, mock, test } from "bun:test";
import type { AgentSessionRecord } from "@openducktor/contracts";
import { type QueryClient, useQueryClient } from "@tanstack/react-query";
import { useLayoutEffect } from "react";
import { connectionHost } from "../connection/client-connection";
import { withAnimationFrameTestDriver } from "../test-support/animation-frame-test-driver";
import { IsolatedQueryWrapper } from "../test-support/isolated-query-wrapper";
import { createHookHarness } from "../test-support/react-hook-harness";
import { createTestClientConnection } from "../test-support/test-client-connection";
import {
  agentSessionQueryKeys,
  refreshAgentSessionListQuery,
  refreshAgentSessionLists,
  removeAgentSessionListQueries,
  updateAgentSessionListQuery,
} from "./agent-sessions";
import {
  type AgentSessionListRead,
  useAgentSessionListQueries,
  useAgentSessionLists,
} from "./use-agent-session-lists";

const sessionFixture: AgentSessionRecord = {
  externalSessionId: "external-1",
  role: "build",
  runtimeKind: "opencode",
  workingDirectory: "/tmp/repo/worktree",
  startedAt: "2026-03-22T12:00:00.000Z",
  selectedModel: null,
};

type HarnessProps = Omit<
  Parameters<typeof useAgentSessionLists>[0],
  "queryClient" | "workspaceId"
> & { workspaceId?: string };

const createHarness = (initialProps: HarnessProps) => {
  let queryClient: QueryClient | null = null;
  const harness = createHookHarness(
    (props: HarnessProps) => {
      queryClient = useQueryClient();
      return useAgentSessionLists({ workspaceId: "workspace-1", ...props, queryClient });
    },
    initialProps,
    { wrapper: IsolatedQueryWrapper },
  );

  return {
    ...harness,
    getQueryClient: (): QueryClient => {
      if (!queryClient) {
        throw new Error("Query client unavailable before harness mount");
      }
      return queryClient;
    },
  };
};

type BatchResult = { taskId: string; agentSessions: AgentSessionRecord[] }[];

const deferred = <Value,>() => {
  let resolve!: (value: Value) => void;
  const promise = new Promise<Value>((resolvePromise) => {
    resolve = resolvePromise;
  });
  return { promise, resolve };
};

test("deferred session lists show only the current host's records after a host switch", async () => {
  const firstHost = createTestClientConnection();
  const secondHost = createTestClientConnection();
  const scope = workspaceRefFixture("/repo");
  const targets = [{ ...scope, taskId: "task-1" }];
  const key = agentSessionQueryKeys.list(scope, "task-1");
  firstHost.queryClient.setQueryData(key, [{ ...sessionFixture, externalSessionId: "first" }]);
  secondHost.queryClient.setQueryData(key, [{ ...sessionFixture, externalSessionId: "second" }]);
  const committed: (string | undefined)[] = [];
  const combine = (reads: AgentSessionListRead[]) => reads[0]?.data?.[0]?.externalSessionId;
  const harness = createHookHarness((queryClient: QueryClient) => {
    const sessionId = useAgentSessionListQueries({
      targets,
      queryClient,
      readPort: connectionHost(queryClient),
      enabled: true,
      deferResults: true,
      combine,
    });
    useLayoutEffect(() => {
      if (queryClient === secondHost.queryClient) committed.push(sessionId);
    }, [queryClient, sessionId]);
    return sessionId;
  }, firstHost.queryClient);

  try {
    await harness.mount();
    expect(harness.getLatest()).toBe("first");
    await harness.update(secondHost.queryClient);
    expect(committed).toEqual(["second"]);
  } finally {
    await harness.unmount();
    await firstHost.dispose();
    await secondHost.dispose();
  }
});

test("keeps cached and unread session lists in order within their own workspaces", async () => {
  const warm = { workspaceId: "warm", repoPath: "/repo" };
  const cold = { workspaceId: "cold", repoPath: "/repo" };
  const read = deferred<BatchResult>();
  const batchList = mock((_scope: WorkspaceRef, _ids: string[]) => read.promise);
  const connection = createTestClientConnection({
    client: { agentSessionsListForTasks: batchList },
  });
  const { queryClient, host } = connection;
  queryClient.setQueryData(agentSessionQueryKeys.list(warm, "task-1"), [sessionFixture]);
  queryClient.setQueryData(agentSessionQueryKeys.list(warm, "task-2"), []);
  const targets = [
    { ...warm, taskId: "task-2" },
    { ...cold, taskId: "task-1" },
    { ...warm, taskId: " task-1 " },
    { ...warm, taskId: "task-1" },
  ];
  const harness = createHookHarness(
    () =>
      useAgentSessionListQueries({
        targets,
        queryClient,
        readPort: host.client,
        enabled: true,
        combine: (lists, orderedTargets) =>
          orderedTargets.map(({ workspaceId, taskId }, index) => ({
            workspaceId,
            taskId,
            status: lists[index]?.status,
            session: lists[index]?.data?.[0]?.externalSessionId,
          })),
      }),
    undefined,
  );

  try {
    await harness.mount();
    expect(harness.getLatest()).toEqual([
      { workspaceId: "warm", taskId: "task-1", status: "success", session: "external-1" },
      { workspaceId: "warm", taskId: "task-2", status: "success", session: undefined },
      { workspaceId: "cold", taskId: "task-1", status: "pending", session: undefined },
    ]);
    expect(batchList.mock.calls).toEqual([[cold, ["task-1"]]]);

    read.resolve([
      { taskId: "task-1", agentSessions: [{ ...sessionFixture, externalSessionId: "cold-1" }] },
    ]);
    await harness.waitFor((lists) => lists[2]?.session === "cold-1");
    expect(harness.getLatest()[0]?.session).toBe("external-1");
  } finally {
    await harness.unmount();
    await connection.dispose();
  }
});

describe("useAgentSessionLists", () => {
  test("prioritizes the visible session list and keeps its records current while observers mount", async () => {
    await withAnimationFrameTestDriver(async (frames) => {
      const taskIds = Array.from({ length: 150 }, (_, index) => `task-${index}`);
      const sorted = taskIds.toSorted();
      const scope = workspaceRefFixture("/repo");
      const targets = taskIds.map((taskId) => ({ ...scope, taskId }));
      const read = deferred<BatchResult>();
      const batchList = mock((_scope: WorkspaceRef, _ids: string[]) => read.promise);
      const connection = createTestClientConnection({
        client: { agentSessionsListForTasks: batchList },
      });
      const { queryClient, host } = connection;
      const combine = (reads: AgentSessionListRead[]) => reads;
      let focused = true;
      const prioritizeInitialRead = () => focused;
      const harness = createHookHarness(
        (currentTargets: typeof targets) =>
          useAgentSessionListQueries({
            targets: currentTargets,
            enabled: true,
            queryClient,
            readPort: host.client,
            combine,
            prioritizeInitialRead,
          }),
        targets,
      );

      try {
        await harness.mount();
        expect(batchList).not.toHaveBeenCalled();
        expect(harness.getLatest().every((result) => result.status === "pending")).toBe(true);

        await frames.flushFrame();
        expect(batchList.mock.calls).toEqual([[scope, sorted]]);

        read.resolve(taskIds.map((taskId) => ({ taskId, agentSessions: [] })));
        await harness.waitFor((reads) => reads.every((result) => result.status === "success"));

        const taskId = sorted.at(-1)!;
        await harness.run(() => {
          updateAgentSessionListQuery(queryClient, scope, {
            taskId,
            agentSessions: [sessionFixture],
          });
        });
        await harness.waitFor((reads) => reads.at(-1)?.data?.length === 1);

        await frames.flushFrames();
        expect(harness.getLatest().at(-1)?.data).toEqual([sessionFixture]);
        expect(batchList).toHaveBeenCalledTimes(1);

        batchList.mockClear();
        batchList.mockImplementation(async (_scope, ids) =>
          ids.map((id) => ({ taskId: id, agentSessions: [] })),
        );
        await harness.update(
          targets.map((target) => ({ ...target, taskId: `new-${target.taskId}` })),
        );
        focused = false;
        await frames.flushFrame();
        expect(batchList).toHaveBeenCalledTimes(1);
        expect(batchList.mock.calls[0]![1].length).toBeLessThan(targets.length);

        await harness.unmount();
        await frames.flushFrames();
        expect(batchList).toHaveBeenCalledTimes(1);
      } finally {
        await harness.unmount();
        await connection.dispose();
      }
    });
  });

  test("a change refreshes the remaining reader and stops fetching after it leaves", async () => {
    const scope = workspaceRefFixture("/repo");
    const taskId = "task-1";
    const refreshed = { ...sessionFixture, externalSessionId: "refreshed" };
    let records = [sessionFixture];
    const batchList = mock(async () => [{ taskId, agentSessions: records }]);
    const connection = createTestClientConnection({
      client: { agentSessionsListForTasks: batchList },
    });
    const { queryClient, host } = connection;
    const reader = () =>
      createHookHarness(
        () =>
          useAgentSessionLists({
            ...scope,
            taskIds: [taskId],
            enabled: true,
            queryClient,
            readPort: host.client,
          }),
        undefined,
      );
    const controller = reader();
    const screen = reader();

    try {
      await controller.mount();
      await controller.waitFor((state) => !state.isPending);
      await screen.mount();
      expect(screen.getLatest().data[taskId]).toEqual([sessionFixture]);

      await controller.unmount();
      records = [refreshed];
      await screen.run(async () => {
        await refreshAgentSessionLists(queryClient, scope, [taskId]);
      });
      await screen.waitFor((state) => state.data[taskId]?.[0]?.externalSessionId === "refreshed");
      expect(batchList).toHaveBeenCalledTimes(2);

      await screen.unmount();
      await refreshAgentSessionLists(queryClient, scope, [taskId]);
      expect(batchList).toHaveBeenCalledTimes(2);
    } finally {
      await screen.unmount();
      await controller.unmount();
      await connection.dispose();
    }
  });

  test("does not read a deleted task while its session list observer is still mounted", async () => {
    let deleted = false;
    const batchList = mock(async () => {
      if (deleted) throw new Error("Task not found: task-1");
      return [{ taskId: "task-1", agentSessions: [sessionFixture] }];
    });
    const props: HarnessProps = {
      workspaceId: "workspace-1",
      repoPath: "/repo",
      taskIds: ["task-1"],
      enabled: true,
      readPort: { agentSessionsListForTasks: batchList },
    };
    const harness = createHarness(props);

    try {
      await harness.mount();
      await harness.waitFor((state) => !state.isPending);
      expect(batchList).toHaveBeenCalledTimes(1);

      deleted = true;
      await harness.run(async () => {
        await removeAgentSessionListQueries(
          harness.getQueryClient(),
          workspaceRefFixture("/repo"),
          ["task-1"],
        );
      });
      await harness.update(props);

      expect(batchList).toHaveBeenCalledTimes(1);
      expect(harness.getLatest().error).toBeNull();
    } finally {
      await harness.unmount();
    }
  });

  test("reports the lists that were read when another list fails", async () => {
    const batchList = mock(
      async (_scope: WorkspaceRef, taskIds: string[]): Promise<BatchResult> => {
        if (taskIds.includes("task-2")) throw new Error("task 2 read failed");
        return [{ taskId: "task-1", agentSessions: [sessionFixture] }];
      },
    );
    const props: HarnessProps = {
      repoPath: "/repo",
      taskIds: ["task-1"],
      enabled: true,
      readPort: { agentSessionsListForTasks: batchList },
    };
    const harness = createHarness(props);

    try {
      await harness.mount();
      await harness.waitFor((state) => !state.isPending);
      expect(harness.getLatest().loadedTaskIds).toEqual(["task-1"]);

      await harness.update({ ...props, taskIds: ["task-1", "task-2"] });
      await harness.waitFor((state) => state.error !== null);
      expect(harness.getLatest()).toMatchObject({
        data: { "task-1": [sessionFixture], "task-2": [] },
        loadedTaskIds: ["task-1"],
        isPending: false,
      });
    } finally {
      await harness.unmount();
    }
  });

  test("stays pending without reading when disabled", async () => {
    const batchList = mock(async () => []);
    const harness = createHarness({
      repoPath: "/repo",
      taskIds: ["task-1"],
      enabled: false,
      readPort: { agentSessionsListForTasks: batchList },
    });

    try {
      await harness.mount();
      expect(harness.getLatest()).toEqual({
        data: { "task-1": [] },
        loadedTaskIds: [],
        error: null,
        isPending: true,
      });
      expect(batchList).not.toHaveBeenCalled();
    } finally {
      await harness.unmount();
    }
  });

  test("stays pending without reading when no repository is selected", async () => {
    const batchList = mock(async () => []);
    const harness = createHarness({
      repoPath: null,
      taskIds: ["task-1"],
      enabled: true,
      readPort: { agentSessionsListForTasks: batchList },
    });

    try {
      await harness.mount();
      expect(harness.getLatest()).toEqual({
        data: { "task-1": [] },
        loadedTaskIds: [],
        error: null,
        isPending: true,
      });
      expect(batchList).not.toHaveBeenCalled();
    } finally {
      await harness.unmount();
    }
  });

  test("reads the initial lists in one request and an exact refresh reads only its task", async () => {
    const refreshedSession = { ...sessionFixture, externalSessionId: "external-2" };
    const batchList = mock(
      async (_repoPath: WorkspaceRef, taskIds: string[]): Promise<BatchResult> =>
        batchList.mock.calls.length === 1
          ? [
              { taskId: "task-1", agentSessions: [sessionFixture] },
              { taskId: "task-2", agentSessions: [] },
            ]
          : taskIds.map((taskId) => ({ taskId, agentSessions: [refreshedSession] })),
    );
    const props: HarnessProps = {
      workspaceId: "workspace-1",
      repoPath: "/repo",
      taskIds: ["task-1", "task-2"],
      enabled: true,
      readPort: { agentSessionsListForTasks: batchList },
    };
    const harness = createHarness(props);

    try {
      await harness.mount();
      const queryClient = harness.getQueryClient();
      await harness.waitFor((state) => !state.isPending);
      expect(batchList.mock.calls).toEqual([[workspaceRefFixture("/repo"), ["task-1", "task-2"]]]);

      await harness.update({ ...props, taskIds: [] });
      await harness.update(props);
      await harness.waitFor((state) => !state.isPending);
      expect(batchList).toHaveBeenCalledTimes(1);

      await harness.run(async () => {
        await refreshAgentSessionListQuery(queryClient, workspaceRefFixture("/repo"), "task-1", {
          agentSessionsListForTasks: batchList,
        });
      });
      expect(batchList.mock.calls[1]).toEqual([workspaceRefFixture("/repo"), ["task-1"]]);
      expect(
        queryClient.getQueryData<AgentSessionRecord[]>(
          agentSessionQueryKeys.list(workspaceRefFixture("/repo"), "task-1"),
        ),
      ).toEqual([refreshedSession]);
    } finally {
      await harness.unmount();
    }
  });

  test("keeps the same result when a refresh reads equal lists", async () => {
    const batchList = mock(
      async (_repoPath: WorkspaceRef, taskIds: string[]): Promise<BatchResult> =>
        taskIds.map((taskId) => ({ taskId, agentSessions: [sessionFixture] })),
    );
    const harness = createHarness({
      repoPath: "/repo",
      taskIds: ["task-1"],
      enabled: true,
      readPort: { agentSessionsListForTasks: batchList },
    });

    try {
      await harness.mount();
      await harness.waitFor((state) => !state.isPending);
      const before = harness.getLatest();

      await harness.run(async () => {
        await refreshAgentSessionListQuery(
          harness.getQueryClient(),
          workspaceRefFixture("/repo"),
          "task-1",
          {
            agentSessionsListForTasks: batchList,
          },
        );
      });

      expect(batchList).toHaveBeenCalledTimes(2);
      expect(harness.getLatest()).toBe(before);
    } finally {
      await harness.unmount();
    }
  });

  test("reads a task again when it is refreshed during the initial read", async () => {
    const refreshedSession = { ...sessionFixture, externalSessionId: "external-2" };
    const initialRead = deferred<BatchResult>();
    const batchList = mock(
      async (_repoPath: WorkspaceRef, taskIds: string[]): Promise<BatchResult> =>
        batchList.mock.calls.length === 1
          ? initialRead.promise
          : taskIds.map((taskId) => ({ taskId, agentSessions: [refreshedSession] })),
    );
    const harness = createHarness({
      repoPath: "/repo",
      taskIds: ["task-1", "task-2"],
      enabled: true,
      readPort: { agentSessionsListForTasks: batchList },
    });

    try {
      await harness.mount();
      const queryClient = harness.getQueryClient();
      await harness.waitFor(() => batchList.mock.calls.length === 1);
      await harness.run(async () => {
        const refresh = refreshAgentSessionListQuery(
          queryClient,
          workspaceRefFixture("/repo"),
          "task-1",
          {
            agentSessionsListForTasks: batchList,
          },
        );
        initialRead.resolve([
          { taskId: "task-1", agentSessions: [sessionFixture] },
          { taskId: "task-2", agentSessions: [] },
        ]);
        await refresh;
      });
      await harness.waitFor((current) => !current.isPending);

      expect(batchList.mock.calls).toEqual([
        [workspaceRefFixture("/repo"), ["task-1", "task-2"]],
        [workspaceRefFixture("/repo"), ["task-1"]],
      ]);
      expect(harness.getLatest().data).toEqual({
        "task-1": [refreshedSession],
        "task-2": [],
      });
    } finally {
      await harness.unmount();
    }
  });

  test("does not retry a failed exact refresh after the initial read completes", async () => {
    const initialRead = deferred<BatchResult>();
    const batchList = mock(async (): Promise<BatchResult> => {
      if (batchList.mock.calls.length === 1) return initialRead.promise;
      throw new Error("exact refresh failed");
    });
    const harness = createHarness({
      repoPath: "/repo",
      taskIds: ["task-1"],
      enabled: true,
      readPort: { agentSessionsListForTasks: batchList },
    });

    try {
      await harness.mount();
      const queryClient = harness.getQueryClient();
      await harness.waitFor(() => batchList.mock.calls.length === 1);
      await harness.run(async () => {
        const refresh = refreshAgentSessionListQuery(
          queryClient,
          workspaceRefFixture("/repo"),
          "task-1",
          {
            agentSessionsListForTasks: batchList,
          },
        );
        initialRead.resolve([{ taskId: "task-1", agentSessions: [sessionFixture] }]);
        await expect(refresh).rejects.toThrow("exact refresh failed");
      });
      await harness.waitFor(
        (current) =>
          current.error instanceof Error && current.error.message === "exact refresh failed",
      );

      expect(batchList).toHaveBeenCalledTimes(2);
      expect(harness.getLatest().isPending).toBe(false);
    } finally {
      await harness.unmount();
    }
  });

  test("a mounted failed list reads again after a task change", async () => {
    const current = { ...sessionFixture, externalSessionId: "current" };
    let hostAvailable = true;
    const batchList = mock(
      async (_repoPath: WorkspaceRef, taskIds: string[]): Promise<BatchResult> => {
        if (!hostAvailable) throw new Error("exact refresh failed");
        return taskIds.map((taskId) => ({
          taskId,
          agentSessions: batchList.mock.calls.length === 1 ? [sessionFixture] : [current],
        }));
      },
    );
    const harness = createHarness({
      repoPath: "/repo",
      taskIds: ["task-1"],
      enabled: true,
      readPort: { agentSessionsListForTasks: batchList },
    });

    try {
      await harness.mount();
      const queryClient = harness.getQueryClient();
      await harness.waitFor((state) => !state.isPending);
      hostAvailable = false;
      await harness.run(async () => {
        await expect(
          refreshAgentSessionListQuery(queryClient, workspaceRefFixture("/repo"), "task-1", {
            agentSessionsListForTasks: batchList,
          }),
        ).rejects.toThrow("exact refresh failed");
      });
      await harness.waitFor((state) => state.error !== null);
      expect(harness.getLatest().data).toEqual({ "task-1": [sessionFixture] });

      hostAvailable = true;
      await harness.run(async () => {
        await refreshAgentSessionLists(queryClient, workspaceRefFixture("/repo"), ["task-1"]);
      });
      await harness.waitFor((state) => state.error === null);

      expect(batchList).toHaveBeenCalledTimes(3);
      expect(harness.getLatest().data).toEqual({ "task-1": [current] });
    } finally {
      await harness.unmount();
    }
  });

  test("surfaces an exact refresh error without reading the failed list on mount", async () => {
    const batchList = mock(async () => {
      throw new Error("exact refresh failed before mount");
    });
    const props: HarnessProps = {
      workspaceId: "workspace-1",
      repoPath: "/repo",
      taskIds: ["task-1"],
      enabled: false,
      readPort: { agentSessionsListForTasks: batchList },
    };
    const harness = createHarness(props);

    try {
      await harness.mount();
      const queryClient = harness.getQueryClient();
      await harness.run(async () => {
        await expect(
          refreshAgentSessionListQuery(queryClient, workspaceRefFixture("/repo"), "task-1", {
            agentSessionsListForTasks: batchList,
          }),
        ).rejects.toThrow("exact refresh failed before mount");
      });
      await harness.update({ ...props, enabled: true });
      await harness.waitFor(
        (current) =>
          current.error instanceof Error &&
          current.error.message === "exact refresh failed before mount",
      );

      expect(batchList).toHaveBeenCalledTimes(1);
      expect(harness.getLatest().isPending).toBe(false);
    } finally {
      await harness.unmount();
    }
  });
});
