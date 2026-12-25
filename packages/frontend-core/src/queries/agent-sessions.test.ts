import type { WorkspaceRef } from "@openducktor/contracts";
import { workspaceRefFixture } from "../test-support/workspace-ref-fixture";
import { describe, expect, mock, spyOn, test } from "bun:test";
import type { AgentSessionRecord, TaskAgentSessions } from "@openducktor/contracts";
import { QueryClient, QueryObserver } from "@tanstack/react-query";
import {
  agentSessionListQueryOptions,
  agentSessionQueryKeys,
  createAgentSessionListLiveSync,
  loadAgentSessionListFromQuery,
  loadAgentSessionListsFromQuery,
  refreshAgentSessionLists,
  removeAgentSessionListQueries,
  retryAgentSessionListQueries,
  updateAgentSessionListQuery,
} from "./agent-sessions";
import { sessionDirectoryQueryKeys } from "./session-directory";
import { createLiveSnapshotEnvelope } from "../test-support/agent-session-live-fixture";
import { TEST_RUNNER_ID } from "../test-support/runner-fixture";

const sessionFixture: AgentSessionRecord = {
  runnerId: TEST_RUNNER_ID,
  externalSessionId: "external-1",
  role: "build",
  runtimeKind: "opencode",
  workingDirectory: "/tmp/repo/worktree",
  startedAt: "2026-03-22T12:00:00.000Z",
  selectedModel: null,
};

type BatchRead = (scope: WorkspaceRef, taskIds: string[]) => Promise<TaskAgentSessions[]>;

const emptyLists: BatchRead = async (_workspace, taskIds) =>
  taskIds.map((taskId) => ({ taskId, agentSessions: [] }));

const createReadPort = (read: BatchRead = emptyLists) => ({
  agentSessionsListForTasks: mock(read),
});

const createQueryClient = () => new QueryClient({ defaultOptions: { queries: { retry: false } } });

const listKey = (taskId: string, workspaceId = "workspace-1") =>
  agentSessionQueryKeys.list(workspaceRefFixture(workspaceId), taskId);

const waitForCondition = async (condition: () => boolean): Promise<void> => {
  for (let attempt = 0; attempt < 50; attempt += 1) {
    if (condition()) return;
    await new Promise((resolve) => setTimeout(resolve, 0));
  }
  throw new Error("Expected the condition to become true.");
};

describe("agent session list reads", () => {
  test("reads that start together share one request for each workspace", async () => {
    const queryClient = createQueryClient();
    const readPort = createReadPort();

    await Promise.all([
      loadAgentSessionListsFromQuery(
        queryClient,
        workspaceRefFixture(),
        [" task-2 ", "task-1", "", "task-2"],
        {
          readPort,
        },
      ),
      loadAgentSessionListFromQuery(queryClient, workspaceRefFixture(), "task-3", {
        readPort,
      }),
      loadAgentSessionListFromQuery(queryClient, workspaceRefFixture("other-workspace"), "task-1", {
        readPort,
      }),
    ]);

    expect(readPort.agentSessionsListForTasks.mock.calls).toEqual([
      [workspaceRefFixture(), ["task-1", "task-2", "task-3"]],
      [workspaceRefFixture("other-workspace"), ["task-1"]],
    ]);
  });

  test("a workspace has one request in progress, and later reads share the next request", async () => {
    const queryClient = createQueryClient();
    const firstRead = Promise.withResolvers<TaskAgentSessions[]>();
    const readPort = createReadPort(async (workspace, taskIds) =>
      readPort.agentSessionsListForTasks.mock.calls.length === 1
        ? firstRead.promise
        : emptyLists(workspace, taskIds),
    );

    const first = loadAgentSessionListFromQuery(queryClient, workspaceRefFixture(), "task-1", {
      readPort,
    });
    await waitForCondition(() => readPort.agentSessionsListForTasks.mock.calls.length === 1);
    const later = [
      loadAgentSessionListFromQuery(queryClient, workspaceRefFixture(), "task-2", {
        readPort,
      }),
      loadAgentSessionListFromQuery(queryClient, workspaceRefFixture(), "task-3", {
        readPort,
      }),
    ];
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(readPort.agentSessionsListForTasks).toHaveBeenCalledTimes(1);

    firstRead.resolve([{ taskId: "task-1", agentSessions: [sessionFixture] }]);
    expect(await first).toEqual([sessionFixture]);
    await Promise.all(later);

    expect(readPort.agentSessionsListForTasks.mock.calls).toEqual([
      [workspaceRefFixture(), ["task-1"]],
      [workspaceRefFixture(), ["task-2", "task-3"]],
    ]);
  });

  const invalidResponses: [string, TaskAgentSessions[], string][] = [
    ["omits a requested task", [], 'Batch session response omitted task "task-1".'],
    [
      "returns a task more than once",
      [
        { taskId: "task-1", agentSessions: [] },
        { taskId: "task-1", agentSessions: [] },
      ],
      'Batch session response included task "task-1" more than once.',
    ],
    [
      "returns an unexpected task",
      [
        { taskId: "task-1", agentSessions: [] },
        { taskId: "task-2", agentSessions: [] },
      ],
      'Batch session response included unexpected task "task-2".',
    ],
  ];
  test.each(invalidResponses)(
    "a batch response that %s fails the list reads",
    async (_case, response, message) => {
      const queryClient = createQueryClient();
      queryClient.setQueryData(listKey("task-1"), [sessionFixture]);
      const readPort = createReadPort(async () => response);

      await expect(
        loadAgentSessionListFromQuery(queryClient, workspaceRefFixture(), "task-1", {
          forceFresh: true,
          readPort,
        }),
      ).rejects.toThrow(message);

      const state = queryClient.getQueryState(listKey("task-1"));
      expect(state?.status).toBe("error");
      expect(state?.data).toEqual([sessionFixture]);
    },
  );

  test("a host failure fails every list read of the request with its cause", async () => {
    const queryClient = createQueryClient();
    const readPort = createReadPort(async () => {
      throw new Error("Task store is unavailable.");
    });

    const results = await Promise.allSettled(
      ["task-1", "task-2"].map((taskId) =>
        loadAgentSessionListFromQuery(queryClient, workspaceRefFixture(), taskId, {
          readPort,
        }),
      ),
    );

    expect(results.map((result) => result.status)).toEqual(["rejected", "rejected"]);
    expect(readPort.agentSessionsListForTasks).toHaveBeenCalledTimes(1);
    for (const taskId of ["task-1", "task-2"]) {
      expect(queryClient.getQueryState(listKey(taskId))?.error?.message).toBe(
        "Task store is unavailable.",
      );
    }
  });

  test("loads read only missing and invalidated lists", async () => {
    const queryClient = createQueryClient();
    queryClient.setQueryData(listKey("cached"), [sessionFixture]);
    queryClient.setQueryData(listKey("invalidated"), []);
    await queryClient.invalidateQueries({ queryKey: listKey("invalidated"), refetchType: "none" });
    const readPort = createReadPort();

    const lists = await loadAgentSessionListsFromQuery(
      queryClient,
      workspaceRefFixture(),
      ["cached", "invalidated", "missing"],
      { readPort },
    );

    expect(lists).toEqual({ cached: [sessionFixture], invalidated: [], missing: [] });
    expect(readPort.agentSessionsListForTasks.mock.calls).toEqual([
      [workspaceRefFixture(), ["invalidated", "missing"]],
    ]);
    expect(
      await loadAgentSessionListsFromQuery(queryClient, workspaceRefFixture(), [" "], {
        readPort,
      }),
    ).toEqual({});
    expect(readPort.agentSessionsListForTasks).toHaveBeenCalledTimes(1);
  });

  test("a forced load joins the read already in progress", async () => {
    const queryClient = createQueryClient();
    const readPort = createReadPort();

    await Promise.all([
      queryClient.fetchQuery(
        agentSessionListQueryOptions(workspaceRefFixture(), "task-1", readPort),
      ),
      loadAgentSessionListsFromQuery(queryClient, workspaceRefFixture(), ["task-1"], {
        forceFresh: true,
        readPort,
      }),
    ]);

    expect(readPort.agentSessionsListForTasks).toHaveBeenCalledTimes(1);
  });

  test("explicit retry reads only failed, invalidated, and missing lists", async () => {
    const queryClient = createQueryClient();
    queryClient.setQueryData(listKey("cached"), [sessionFixture]);
    queryClient.setQueryData(listKey("invalidated"), []);
    await queryClient.invalidateQueries({ queryKey: listKey("invalidated"), refetchType: "none" });
    await loadAgentSessionListFromQuery(queryClient, workspaceRefFixture(), "failed", {
      readPort: createReadPort(async () => {
        throw new Error("read failed");
      }),
    }).catch(() => undefined);
    const readPort = createReadPort();

    await retryAgentSessionListQueries(
      queryClient,
      workspaceRefFixture(),
      ["cached", "failed", "invalidated", "missing"],
      readPort,
    );

    expect(readPort.agentSessionsListForTasks.mock.calls).toEqual([
      [workspaceRefFixture(), ["failed", "invalidated", "missing"]],
    ]);
    expect(queryClient.getQueryState(listKey("failed"))?.status).toBe("success");
  });

  test("a committed list completes a read in progress without another request", async () => {
    const queryClient = createQueryClient();
    const older = Promise.withResolvers<TaskAgentSessions[]>();
    const readPort = createReadPort(() => older.promise);
    const loading = loadAgentSessionListsFromQuery(queryClient, workspaceRefFixture(), ["task-1"], {
      readPort,
    });
    await waitForCondition(() => readPort.agentSessionsListForTasks.mock.calls.length === 1);
    const updated = { ...sessionFixture, lastActivityAt: Date.parse("2026-10-04T10:00:00Z") };

    updateAgentSessionListQuery(queryClient, workspaceRefFixture(), {
      taskId: "task-1",
      agentSessions: [updated],
    });
    older.resolve([{ taskId: "task-1", agentSessions: [sessionFixture] }]);

    expect(await loading).toEqual({ "task-1": [updated] });
    expect(queryClient.getQueryData<AgentSessionRecord[]>(listKey("task-1"))).toEqual([updated]);
    expect(readPort.agentSessionsListForTasks).toHaveBeenCalledTimes(1);
  });

  test("consecutive committed updates during a read keep the newest list", async () => {
    const queryClient = createQueryClient();
    const older = Promise.withResolvers<TaskAgentSessions[]>();
    const readPort = createReadPort(() => older.promise);
    const loading = loadAgentSessionListFromQuery(queryClient, workspaceRefFixture(), "task-1", {
      readPort,
    });
    await waitForCondition(() => readPort.agentSessionsListForTasks.mock.calls.length === 1);
    const first = { ...sessionFixture, externalSessionId: "update-1" };
    const second = { ...sessionFixture, externalSessionId: "update-2" };

    updateAgentSessionListQuery(queryClient, workspaceRefFixture(), {
      taskId: "task-1",
      agentSessions: [first],
    });
    updateAgentSessionListQuery(queryClient, workspaceRefFixture(), {
      taskId: "task-1",
      agentSessions: [second],
    });
    older.resolve([{ taskId: "task-1", agentSessions: [sessionFixture] }]);

    expect(await loading).toEqual([second]);
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(queryClient.getQueryData<AgentSessionRecord[]>(listKey("task-1"))).toEqual([second]);
    expect(readPort.agentSessionsListForTasks).toHaveBeenCalledTimes(1);
  });

  test("a task change waits for the current read of a pending imperative load", async () => {
    const queryClient = createQueryClient();
    const older = Promise.withResolvers<TaskAgentSessions[]>();
    const current = { ...sessionFixture, externalSessionId: "current" };
    const readPort = createReadPort(async (_workspace, taskIds) =>
      readPort.agentSessionsListForTasks.mock.calls.length === 1
        ? older.promise
        : taskIds.map((taskId) => ({ taskId, agentSessions: [current] })),
    );
    const loading = loadAgentSessionListFromQuery(queryClient, workspaceRefFixture(), "task-1", {
      readPort,
    });
    await waitForCondition(() => readPort.agentSessionsListForTasks.mock.calls.length === 1);

    let refreshed = false;
    const refreshing = refreshAgentSessionLists(queryClient, workspaceRefFixture(), [
      "task-1",
    ]).then((ownershipChanged) => {
      refreshed = true;
      return ownershipChanged;
    });
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(refreshed).toBe(false);

    older.resolve([{ taskId: "task-1", agentSessions: [sessionFixture] }]);

    expect(await refreshing).toEqual(["task-1"]);
    expect(await loading).toEqual([current]);
    expect(readPort.agentSessionsListForTasks).toHaveBeenCalledTimes(2);
    expect(queryClient.getQueryState(listKey("task-1"))?.fetchStatus).toBe("idle");
  });

  // Query stores a read result some microtasks after the host response. Each offset places the
  // newer work at another point in that interval.
  for (let microtasks = 0; microtasks <= 6; microtasks += 1) {
    test(`a change ${microtasks} microtasks after the response reads current records`, async () => {
      const queryClient = createQueryClient();
      const older = Promise.withResolvers<TaskAgentSessions[]>();
      const current = { ...sessionFixture, externalSessionId: "current" };
      const readPort = createReadPort(async (_workspace, taskIds) =>
        readPort.agentSessionsListForTasks.mock.calls.length === 1
          ? older.promise
          : taskIds.map((taskId) => ({ taskId, agentSessions: [current] })),
      );
      const stopObserving = new QueryObserver(
        queryClient,
        agentSessionListQueryOptions(workspaceRefFixture(), "task-1", readPort),
      ).subscribe(() => {});
      try {
        await waitForCondition(() => readPort.agentSessionsListForTasks.mock.calls.length === 1);
        older.resolve([{ taskId: "task-1", agentSessions: [sessionFixture] }]);
        for (let tick = 0; tick < microtasks; tick += 1) await Promise.resolve();

        await refreshAgentSessionLists(queryClient, workspaceRefFixture(), ["task-1"]);

        expect(queryClient.getQueryData<AgentSessionRecord[]>(listKey("task-1"))).toEqual([
          current,
        ]);
        expect(queryClient.getQueryState(listKey("task-1"))?.isInvalidated).toBe(false);
        expect(readPort.agentSessionsListForTasks).toHaveBeenCalledTimes(2);
      } finally {
        stopObserving();
      }
    });

    test(`a committed update ${microtasks} microtasks after the response stays stored`, async () => {
      const queryClient = createQueryClient();
      const older = Promise.withResolvers<TaskAgentSessions[]>();
      const committed = { ...sessionFixture, externalSessionId: "committed" };
      const readPort = createReadPort(() => older.promise);
      const loading = loadAgentSessionListFromQuery(queryClient, workspaceRefFixture(), "task-1", {
        readPort,
      });
      await waitForCondition(() => readPort.agentSessionsListForTasks.mock.calls.length === 1);
      older.resolve([{ taskId: "task-1", agentSessions: [sessionFixture] }]);
      for (let tick = 0; tick < microtasks; tick += 1) await Promise.resolve();

      updateAgentSessionListQuery(queryClient, workspaceRefFixture(), {
        taskId: "task-1",
        agentSessions: [committed],
      });

      // A load that completed before the update keeps the list it read.
      expect([[sessionFixture], [committed]]).toContainEqual(await loading);
      await new Promise((resolve) => setTimeout(resolve, 0));
      expect(queryClient.getQueryData<AgentSessionRecord[]>(listKey("task-1"))).toEqual([
        committed,
      ]);
      expect(readPort.agentSessionsListForTasks).toHaveBeenCalledTimes(1);
    });
  }

  for (let microtasks = 0; microtasks <= 6; microtasks += 1) {
    test(`a change ${microtasks} microtasks after the response of an unobserved load reads again`, async () => {
      const queryClient = createQueryClient();
      const older = Promise.withResolvers<TaskAgentSessions[]>();
      const current = { ...sessionFixture, externalSessionId: "current" };
      const readPort = createReadPort(async (_workspace, taskIds) =>
        readPort.agentSessionsListForTasks.mock.calls.length === 1
          ? older.promise
          : taskIds.map((taskId) => ({ taskId, agentSessions: [current] })),
      );
      const loading = loadAgentSessionListFromQuery(queryClient, workspaceRefFixture(), "task-1", {
        readPort,
      });
      await waitForCondition(() => readPort.agentSessionsListForTasks.mock.calls.length === 1);
      older.resolve([{ taskId: "task-1", agentSessions: [sessionFixture] }]);
      for (let tick = 0; tick < microtasks; tick += 1) await Promise.resolve();
      const pendingAtChange =
        queryClient.getQueryState(listKey("task-1"))?.fetchStatus === "fetching";

      await refreshAgentSessionLists(queryClient, workspaceRefFixture(), ["task-1"]);
      const loaded = await loading;

      const state = queryClient.getQueryState<AgentSessionRecord[]>(listKey("task-1"));
      const reads = readPort.agentSessionsListForTasks.mock.calls.length;
      // A read in progress at the change keeps its need for current records.
      if (pendingAtChange) expect(reads).toBe(2);
      if (reads === 2) {
        expect(loaded).toEqual([current]);
        expect(state?.data).toEqual([current]);
        expect(state?.isInvalidated).toBe(false);
      } else {
        // The load completed first. Its list stays stale until a view needs it.
        expect(reads).toBe(1);
        expect(state?.isInvalidated).toBe(true);
      }
    });
  }

  test("a deleted observed list stays empty without a read on live reconnection", async () => {
    const queryClient = createQueryClient();
    const readPort = createReadPort(async (_workspace, taskIds) => {
      if (taskIds.includes("deleted")) throw new Error("Task not found: deleted");
      return emptyLists(workspaceRefFixture(), taskIds);
    });
    queryClient.setQueryData(listKey("deleted"), [sessionFixture]);
    queryClient.setQueryData(listKey("surviving"), []);
    const stops = ["deleted", "surviving"].map((taskId) =>
      new QueryObserver(
        queryClient,
        agentSessionListQueryOptions(workspaceRefFixture(), taskId, readPort),
      ).subscribe(() => {}),
    );
    const syncLists = createAgentSessionListLiveSync(queryClient);
    const connectionSnapshot = createLiveSnapshotEnvelope({
      sessions: [],
      sequence: 0,
      isConnectionSnapshot: true,
    });
    try {
      await removeAgentSessionListQueries(queryClient, workspaceRefFixture(), ["deleted"]);
      syncLists(connectionSnapshot);
      syncLists(connectionSnapshot);
      await waitForCondition(() => readPort.agentSessionsListForTasks.mock.calls.length === 1);
      await new Promise((resolve) => setTimeout(resolve, 0));

      expect(readPort.agentSessionsListForTasks.mock.calls).toEqual([
        [workspaceRefFixture(), ["surviving"]],
      ]);
      expect(queryClient.getQueryState(listKey("deleted"))?.status).toBe("success");
      expect(queryClient.getQueryData<AgentSessionRecord[]>(listKey("deleted"))).toEqual([]);
      expect(queryClient.getQueryState(listKey("surviving"))?.status).toBe("success");
    } finally {
      for (const stop of stops) stop();
    }
  });

  test("removing a task keeps an observed list empty after its older read returns", async () => {
    const queryClient = createQueryClient();
    const older = Promise.withResolvers<TaskAgentSessions[]>();
    const readPort = createReadPort(() => older.promise);
    const stopObserving = new QueryObserver(
      queryClient,
      agentSessionListQueryOptions(workspaceRefFixture(), "task-1", readPort),
    ).subscribe(() => {});
    try {
      await waitForCondition(() => readPort.agentSessionsListForTasks.mock.calls.length === 1);

      await removeAgentSessionListQueries(queryClient, workspaceRefFixture(), ["task-1"]);
      older.resolve([{ taskId: "task-1", agentSessions: [sessionFixture] }]);
      await new Promise((resolve) => setTimeout(resolve, 0));

      expect(queryClient.getQueryData<AgentSessionRecord[]>(listKey("task-1"))).toEqual([]);
      expect(queryClient.getQueryState(listKey("task-1"))?.fetchStatus).toBe("idle");
      expect(readPort.agentSessionsListForTasks).toHaveBeenCalledTimes(1);
    } finally {
      stopObserving();
    }
  });

  test("a later live connection snapshot rereads the cached lists of its repository", async () => {
    const queryClient = createQueryClient();
    const refreshed = { ...sessionFixture, externalSessionId: "external-2" };
    const readPort = createReadPort(async (_workspace, taskIds) =>
      taskIds.map((taskId) => ({
        taskId,
        agentSessions:
          readPort.agentSessionsListForTasks.mock.calls.length === 1
            ? [sessionFixture]
            : [refreshed],
      })),
    );
    const stopObserving = new QueryObserver(
      queryClient,
      agentSessionListQueryOptions(workspaceRefFixture(), "task-1", readPort),
    ).subscribe(() => {});
    const syncLists = createAgentSessionListLiveSync(queryClient);
    const connectionSnapshot = createLiveSnapshotEnvelope({
      sessions: [],
      sequence: 0,
      isConnectionSnapshot: true,
    });
    try {
      await waitForCondition(() => queryClient.getQueryData(listKey("task-1")) !== undefined);
      syncLists(connectionSnapshot);
      syncLists(createLiveSnapshotEnvelope({ sessions: [], sequence: 1 }));
      expect(readPort.agentSessionsListForTasks).toHaveBeenCalledTimes(1);

      syncLists(connectionSnapshot);
      await waitForCondition(
        () =>
          queryClient.getQueryData<AgentSessionRecord[]>(listKey("task-1"))?.[0]
            ?.externalSessionId === "external-2",
      );
      expect(readPort.agentSessionsListForTasks).toHaveBeenCalledTimes(2);
    } finally {
      stopObserving();
    }
  });

  test("a refresh reads observed and fetching lists, and leaves the other lists stale", async () => {
    const queryClient = createQueryClient();
    const held = Promise.withResolvers<void>();
    let failing = true;
    const readPort = createReadPort(async (workspace, taskIds) => {
      if (failing) throw new Error("Host failed");
      await held.promise;
      return emptyLists(workspace, taskIds);
    });
    const options = (taskId: string, workspaceId?: string) =>
      agentSessionListQueryOptions(workspaceRefFixture(workspaceId), taskId, readPort);
    await queryClient.prefetchQuery(options("failed"));
    await queryClient.prefetchQuery(options("failed-observed"));
    failing = false;
    queryClient.setQueryData(listKey("observed"), [sessionFixture]);
    queryClient.setQueryData(listKey("unobserved"), [sessionFixture]);
    queryClient.setQueryData(listKey("observed", "other-workspace"), [sessionFixture]);
    const stops = [
      options("failed-observed"),
      options("observed"),
      options("observed", "other-workspace"),
    ].map((query) => new QueryObserver(queryClient, query).subscribe(() => {}));
    readPort.agentSessionsListForTasks.mockClear();
    const reading = queryClient.fetchQuery(options("fetching"));
    try {
      const refresh = refreshAgentSessionLists(queryClient, workspaceRefFixture(), [
        "failed",
        "failed-observed",
        "fetching",
        "missing",
        "observed",
        "unobserved",
      ]);
      held.resolve();
      expect(await refresh).toEqual(["observed"]);
      expect(await reading).toEqual([]);

      expect(readPort.agentSessionsListForTasks.mock.calls).toEqual([
        [workspaceRefFixture(), ["failed-observed", "fetching", "observed"]],
      ]);
      const stateOf = (taskId: string, workspaceId?: string) => {
        const state = queryClient.getQueryState(listKey(taskId, workspaceId));
        return state && [state.status, state.isInvalidated, state.data];
      };
      expect(stateOf("failed")).toEqual(["error", true, undefined]);
      expect(stateOf("failed-observed")).toEqual(["success", false, []]);
      expect(stateOf("fetching")).toEqual(["success", false, []]);
      expect(stateOf("missing")).toBeUndefined();
      expect(stateOf("observed")).toEqual(["success", false, []]);
      expect(stateOf("unobserved")).toEqual(["success", true, [sessionFixture]]);
      expect(stateOf("observed", "other-workspace")).toEqual(["success", false, [sessionFixture]]);
    } finally {
      for (const stop of stops) stop();
    }
  });

  test("a refresh of many lists does not visit the whole cache for each list", async () => {
    const visitsOfRefresh = async (listCount: number): Promise<number> => {
      const queryClient = createQueryClient();
      const readPort = createReadPort();
      const taskIds = Array.from({ length: listCount }, (_, index) => `task-${index}`);
      const stops = taskIds.map((taskId) => {
        queryClient.setQueryData(listKey(taskId), []);
        return new QueryObserver(
          queryClient,
          agentSessionListQueryOptions(workspaceRefFixture(), taskId, readPort),
        ).subscribe(() => {});
      });
      const cacheVisits = spyOn(queryClient.getQueryCache(), "getAll");
      try {
        await refreshAgentSessionLists(queryClient, workspaceRefFixture(), taskIds);
        expect(readPort.agentSessionsListForTasks).toHaveBeenCalledTimes(1);
        return cacheVisits.mock.calls.length;
      } finally {
        for (const stop of stops) stop();
      }
    };

    expect(await visitsOfRefresh(20)).toBe(await visitsOfRefresh(1));
  });

  test("invalidates task session directory entries on structural changes and uncached first updates, but skips activity-only updates", () => {
    const workspace = workspaceRefFixture();
    const queryClient = createQueryClient();
    const searchKey = sessionDirectoryQueryKeys.search(workspace.workspaceId, "fix");
    const entryKey = sessionDirectoryQueryKeys.entry(
      workspace.workspaceId,
      `task:task-1:${sessionFixture.externalSessionId}`,
    );
    const otherTaskEntryKey = sessionDirectoryQueryKeys.entry(
      workspace.workspaceId,
      "task:task-2:external-other",
    );

    const seedDirectory = () => {
      queryClient.setQueryData(searchKey, []);
      queryClient.setQueryData(entryKey, null);
      queryClient.setQueryData(otherTaskEntryKey, null);
    };

    // First-seen uncached task list invalidates once.
    seedDirectory();
    updateAgentSessionListQuery(queryClient, workspace, {
      taskId: "task-1",
      agentSessions: [sessionFixture],
    });
    expect(queryClient.getQueryState(searchKey)?.isInvalidated).toBe(true);
    expect(queryClient.getQueryState(entryKey)?.isInvalidated).toBe(true);
    expect(queryClient.getQueryState(otherTaskEntryKey)?.isInvalidated).toBe(false);

    // Activity-only change does not invalidate directory searches or entries.
    seedDirectory();
    updateAgentSessionListQuery(queryClient, workspace, {
      taskId: "task-1",
      agentSessions: [{ ...sessionFixture, lastActivityAt: Date.parse("2026-12-02T00:00:00Z") }],
    });
    expect(queryClient.getQueryState(searchKey)?.isInvalidated).toBe(false);
    expect(queryClient.getQueryState(entryKey)?.isInvalidated).toBe(false);

    // Structural change (handoff / new externalSessionId) invalidates directory searches and task entries.
    seedDirectory();
    updateAgentSessionListQuery(queryClient, workspace, {
      taskId: "task-1",
      agentSessions: [
        sessionFixture,
        { ...sessionFixture, externalSessionId: "external-handed-off" },
      ],
    });
    expect(queryClient.getQueryState(searchKey)?.isInvalidated).toBe(true);
    expect(queryClient.getQueryState(entryKey)?.isInvalidated).toBe(true);
    expect(queryClient.getQueryState(otherTaskEntryKey)?.isInvalidated).toBe(false);
  });
});
