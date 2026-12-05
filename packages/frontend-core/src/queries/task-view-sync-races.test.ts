import { specPlanBuildWorkflow } from "@openducktor/workflows";
import { workspaceRefFixture } from "../test-support/workspace-ref-fixture";
import { createTestClientConnection } from "@openducktor/frontend-core/test-support/test-client-connection";

import { describe, expect, mock, test } from "bun:test";
import { QueryClient, QueryObserver } from "@tanstack/react-query";
import { createTaskCardFixture, toWireTaskCard } from "../test-support/shared-test-fixtures";
import { builtinWorkflowCatalogFixture } from "../test-support/workflow-fixtures";
import { documentQueryKeys } from "./documents";
import { createTaskViewSync, type TaskViewSyncPorts } from "./task-view-sync";
import { boardEvent, eventCursor } from "./task-view-sync.test-support";
import { taskQueryKeys, type RepoTaskData } from "./tasks";
import { workflowCatalogQueryOptions } from "./workflows";
import type { ResolvedTaskCard as TaskCard } from "@openducktor/workflows";

const createPorts = (overrides: Partial<TaskViewSyncPorts> = {}): TaskViewSyncPorts => ({
  listTasks: async () => [createTaskCardFixture({ id: "task-1", status: "open" })],
  loadFreshDocument: async () => ({ markdown: "# Fresh", updatedAt: "2026-04-10T13:10:00.000Z" }),
  ...overrides,
});

const createSync = (ports: TaskViewSyncPorts) => {
  const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  createTestClientConnection({ queryClient });
  return { queryClient, sync: createTaskViewSync({ queryClient, ports }) };
};

describe("TaskViewSync races", () => {
  test("a fresh snapshot without open workspaces can finish while the workflow catalog is unavailable", async () => {
    const connection = createTestClientConnection({
      client: {
        workflowCatalogGet: async () => {
          throw new Error("The workflow catalog is unavailable.");
        },
      },
    });
    const sync = createTaskViewSync({ queryClient: connection.queryClient, ports: createPorts() });

    try {
      const snapshot = await sync.reconcileStreamSnapshot([]);

      expect(snapshot.taskIdsByRepo.size).toBe(0);
      expect(snapshot.failures.size).toBe(0);
    } finally {
      await connection.dispose();
    }
  });

  test("a snapshot without open workspaces refreshes an existing workflow catalog", async () => {
    let hostInstanceId = "first-host";
    const connection = createTestClientConnection({
      client: {
        workflowCatalogGet: async () => ({ ...builtinWorkflowCatalogFixture, hostInstanceId }),
      },
    });
    const { queryClient } = connection;
    const sync = createTaskViewSync({ queryClient, ports: createPorts() });
    const catalog = workflowCatalogQueryOptions();

    try {
      await queryClient.fetchQuery(catalog);
      hostInstanceId = "new-host";

      await sync.reconcileStreamSnapshot([]);

      expect(queryClient.getQueryData(catalog.queryKey)?.hostInstanceId).toBe("new-host");
    } finally {
      await connection.dispose();
    }
  });

  test.each(["removed", "failed"] as const)(
    "drops pending changes after a query is %s",
    async (change) => {
      const result = Promise.withResolvers<RepoTaskData>();
      const { queryClient, sync } = createSync(createPorts());
      const key = taskQueryKeys.repoData(workspaceRefFixture("/repo"));
      const read = queryClient.fetchQuery({ queryKey: key, queryFn: () => result.promise });
      void read.catch(() => {});
      await sync.reconcileExternalEvent(
        boardEvent(workspaceRefFixture("/repo"), [
          createTaskCardFixture({ id: "task-1", title: "Obsolete" }),
        ]),
        eventCursor(),
      );
      const replacement = createTaskCardFixture({ id: "task-1", title: "Replacement" });
      if (change === "removed") {
        queryClient.removeQueries({ queryKey: key, exact: true });
        queryClient.setQueryData(key, { tasks: [replacement] });
        result.resolve({ tasks: [] });
        await Promise.allSettled([read]);
      } else {
        result.reject(new Error("first read failed"));
        await Promise.allSettled([read]);
        await queryClient.fetchQuery({
          queryKey: key,
          queryFn: async () => ({ tasks: [replacement] }),
        });
      }
      expect(queryClient.getQueryData<RepoTaskData>(key)).toEqual({ tasks: [replacement] });
      queryClient.clear();
    },
  );

  test("applies a burst once after the original inactive board and ID reads complete", async () => {
    const result = Promise.withResolvers<RepoTaskData>();
    const ids = Promise.withResolvers<string[]>();
    const { queryClient, sync } = createSync(createPorts());
    const queryKey = taskQueryKeys.repoData(workspaceRefFixture("/inactive"));
    const idKey = taskQueryKeys.ids(workspaceRefFixture("/inactive"));
    const readBoard = mock(() => result.promise);
    const readIds = mock(() => ids.promise);
    const options = { queryKey, queryFn: readBoard, gcTime: 0 };
    const read = queryClient.fetchQuery(options);
    const idRead = queryClient.fetchQuery({ queryKey: idKey, queryFn: readIds });
    const observer = new QueryObserver(queryClient, options);
    const stopObserving = observer.subscribe(() => {});
    const writes: string[] = [];
    const stopRecording = queryClient.getQueryCache().subscribe((event) => {
      if (event.type === "updated" && event.action.type === "success" && event.action.manual) {
        writes.push(event.query.queryHash);
      }
    });
    let changed = createTaskCardFixture({ id: "task-1" });
    const other = createTaskCardFixture({ id: "task-2" });
    try {
      stopObserving();
      for (let index = 0; index < 50; index++) {
        changed = createTaskCardFixture({ id: "task-1", title: `Changed ${index}` });
        await sync.reconcileExternalEvent(
          boardEvent(workspaceRefFixture("/inactive"), [changed]),
          eventCursor(),
        );
      }
      expect(queryClient.getQueryData(queryKey)).toBeUndefined();
      expect(queryClient.getQueryData(idKey)).toBeUndefined();
      expect(writes).toEqual([]);
      result.resolve({ tasks: [createTaskCardFixture({ id: "task-1" }), other] });
      ids.resolve(["task-1", "task-2"]);
      await Promise.all([read, idRead]);
      expect(queryClient.getQueryData<RepoTaskData>(queryKey)?.tasks.map(toWireTaskCard)).toEqual(
        [changed, other].map(toWireTaskCard),
      );
      expect(queryClient.getQueryData<string[]>(idKey)).toEqual(["task-1", "task-2"]);
      expect(writes).toHaveLength(2);
      expect(new Set(writes).size).toBe(2);
      expect(readBoard).toHaveBeenCalledTimes(1);
      expect(readIds).toHaveBeenCalledTimes(1);
    } finally {
      result.resolve({ tasks: [] });
      ids.resolve([]);
      await Promise.all([read, idRead]);
      stopObserving();
      stopRecording();
      queryClient.clear();
    }
  });

  test.each(["cached", "pending"] as const)(
    "%s boards preserve deletion, recreation, and closed visibility in event order",
    async (baseline) => {
      const result = Promise.withResolvers<RepoTaskData>();
      const ids = Promise.withResolvers<string[]>();
      const { queryClient, sync } = createSync(createPorts());
      const queryKey = taskQueryKeys.repoData(workspaceRefFixture("/repo"));
      const idKey = taskQueryKeys.ids(workspaceRefFixture("/repo"));
      const early = createTaskCardFixture({ id: "early" });
      const item = createTaskCardFixture({ id: "item" });
      const other = createTaskCardFixture({ id: "other" });
      const hidden = createTaskCardFixture({
        id: "hidden",
        status: "closed",
        updatedAt: "2026-04-08T00:00:00.000Z",
      });
      const edge = createTaskCardFixture({
        id: "edge",
        status: "closed",
        updatedAt: "2026-04-09T13:10:00.000Z",
      });
      const old = createTaskCardFixture({ id: "old" });
      const moving = createTaskCardFixture({
        id: "moving",
        status: "closed",
        updatedAt: "2026-04-01T00:00:00.000Z",
      });
      const tasks = [early, item, other, hidden, edge, old, moving];
      const taskIds = tasks.map((card) => card.id);
      if (baseline === "cached") {
        queryClient.setQueryData(queryKey, { tasks });
        queryClient.setQueryData(idKey, taskIds);
      }
      const read =
        baseline === "pending"
          ? queryClient.fetchQuery({ queryKey, queryFn: () => result.promise })
          : Promise.resolve();
      const idRead =
        baseline === "pending"
          ? queryClient.fetchQuery({ queryKey: idKey, queryFn: () => ids.promise })
          : Promise.resolve();
      const earlyChanged = Object.freeze({ ...early, title: "Changed early" });
      const firstItem = Object.freeze({ ...item, title: "First item" });
      const moved = Object.freeze(createTaskCardFixture({ ...moving, status: "open" }));
      const marker = Object.freeze(createTaskCardFixture({ id: "marker" }));
      const lastItem = Object.freeze({ ...item, title: "Latest item" });
      const restored = Object.freeze({ ...old, title: "Recreated" });
      const reopened = Object.freeze(createTaskCardFixture({ ...edge, status: "open" }));
      try {
        await sync.reconcileExternalEvent(
          boardEvent(workspaceRefFixture("/repo"), [earlyChanged, firstItem, moved], {
            removedTaskIds: ["old"],
          }),
          eventCursor(),
        );
        await sync.reconcileExternalEvent(
          boardEvent(workspaceRefFixture("/repo"), [marker], { doneVisibleDays: 0 }),
          eventCursor(),
        );
        await sync.reconcileExternalEvent(
          boardEvent(workspaceRefFixture("/repo"), [lastItem, restored, reopened], {
            doneVisibleDays: 7,
          }),
          eventCursor(),
        );
        result.resolve({ tasks });
        ids.resolve(taskIds);
        await Promise.all([read, idRead]);
        expect(queryClient.getQueryData<RepoTaskData>(queryKey)?.tasks.map(toWireTaskCard)).toEqual(
          [earlyChanged, reopened, lastItem, marker, moved, restored, other].map(toWireTaskCard),
        );
        expect(queryClient.getQueryData<string[]>(idKey)).toEqual([
          "early",
          "item",
          "other",
          "hidden",
          "edge",
          "moving",
          "marker",
          "old",
        ]);
      } finally {
        result.resolve({ tasks: [] });
        ids.resolve([]);
        await Promise.all([read, idRead]);
        queryClient.clear();
      }
    },
  );

  test("a manual refresh supersedes card patches waiting for a cancelled cold read", async () => {
    const staleRead = Promise.withResolvers<RepoTaskData>();
    const latest = createTaskCardFixture({ id: "task-1", title: "Latest host snapshot" });
    const queued = createTaskCardFixture({ id: "task-1", title: "Earlier stream change" });
    const { queryClient, sync } = createSync(createPorts({ listTasks: async () => [latest] }));
    const key = taskQueryKeys.repoData(workspaceRefFixture("/repo"));
    const coldRead = queryClient.fetchQuery({ queryKey: key, queryFn: () => staleRead.promise });
    void coldRead.catch(() => {});
    await sync.reconcileExternalEvent(
      {
        kind: "tasks_updated",
        workspaceId: "workspace-1",
        eventId: "earlier-change",
        repoPath: "/repo",
        taskIds: [queued.id],
        removedTaskIds: [],
        taskSnapshots: [
          {
            workflow: specPlanBuildWorkflow.reference,
            id: queued.id,
            title: queued.title,
            status: queued.status,
          },
        ],
        statusChanges: [],
        boardChanges: {
          artifactChanges: [],
          cards: [toWireTaskCard(queued)],
          doneVisibleDays: 1,
        },
        emittedAt: "2026-04-10T13:10:00.000Z",
      },
      eventCursor(),
    );

    await sync.refreshManually(workspaceRefFixture("/repo"));
    expect(queryClient.getQueryData<RepoTaskData>(key)).toEqual({ tasks: [latest] });
    staleRead.resolve({ tasks: [createTaskCardFixture({ id: "task-1", title: "Old read" })] });
    await Promise.allSettled([coldRead]);
    expect(queryClient.getQueryData<RepoTaskData>(key)).toEqual({ tasks: [latest] });
    queryClient.clear();
  });

  test("uses the snapshot task read for a workspace load started at the same time", async () => {
    const taskList = Promise.withResolvers<TaskCard[]>();
    const taskListStarted = Promise.withResolvers<void>();
    const listTasks = mock(async () => {
      taskListStarted.resolve();
      return taskList.promise;
    });
    const { sync } = createSync(createPorts({ listTasks }));

    const snapshot = sync.reconcileStreamSnapshot([workspaceRefFixture("/repo")]);
    const workspaceLoad = sync.loadWorkspace(workspaceRefFixture("/repo"));
    void workspaceLoad.catch(() => {});

    try {
      await taskListStarted.promise;
      await new Promise<void>((resolve) => setTimeout(resolve, 0));

      expect(listTasks).toHaveBeenCalledTimes(1);

      taskList.resolve([createTaskCardFixture({ id: "task-1" })]);
      await expect(snapshot).resolves.toEqual({
        taskIdsByRepo: new Map([[workspaceRefFixture("/repo"), ["task-1"]]]),
        failures: new Map(),
      });
      await expect(workspaceLoad).resolves.toBeUndefined();
    } finally {
      taskList.resolve([createTaskCardFixture({ id: "task-1" })]);
      await Promise.allSettled([snapshot, workspaceLoad]);
    }
  });

  test("queues a task-retention refresh after a workspace load", async () => {
    const firstTaskList = Promise.withResolvers<TaskCard[]>();
    const firstTaskListStarted = Promise.withResolvers<void>();
    const tasks = [createTaskCardFixture({ id: "task-1" })];
    const listTasks = mock(async () => {
      if (listTasks.mock.calls.length === 1) {
        firstTaskListStarted.resolve();
        return firstTaskList.promise;
      }
      return tasks;
    });
    const { queryClient, sync } = createSync(createPorts({ listTasks }));

    const workspaceLoad = sync.loadWorkspace(workspaceRefFixture("/repo"), { forceFresh: true });
    await firstTaskListStarted.promise;
    const retentionRefresh = sync.refreshAfterTaskRetentionChange([workspaceRefFixture("/repo")]);
    await new Promise<void>((resolve) => setTimeout(resolve, 0));

    expect(listTasks).toHaveBeenCalledTimes(1);
    firstTaskList.resolve(tasks);
    await Promise.all([workspaceLoad, retentionRefresh]);
    expect(listTasks).toHaveBeenCalledTimes(2);
    expect(
      queryClient.getQueryData<RepoTaskData>(taskQueryKeys.repoData(workspaceRefFixture("/repo"))),
    ).toEqual({
      tasks,
    });
  });

  test("runs the next task view refresh after an earlier refresh fails", async () => {
    const firstFailure = new Error("task list unavailable");
    let reads = 0;
    const { queryClient, sync } = createSync(
      createPorts({
        listTasks: async () => {
          reads += 1;
          if (reads === 1) throw firstFailure;
          return [createTaskCardFixture({ id: "fresh" })];
        },
      }),
    );

    const first = sync.refreshManually(workspaceRefFixture("/repo"));
    const second = sync.refreshManually(workspaceRefFixture("/repo"));

    await expect(first).rejects.toBe(firstFailure);
    await expect(second).resolves.toBeUndefined();
    expect(
      queryClient.getQueryData<{ tasks: TaskCard[] }>(
        taskQueryKeys.repoData(workspaceRefFixture("/repo")),
      )?.tasks[0]?.id,
    ).toBe("fresh");
  });

  test("runs task view refreshes one at a time per repository", async () => {
    const firstCancelStarted = Promise.withResolvers<void>();
    const releaseFirstCancel = Promise.withResolvers<void>();
    let reads = 0;
    const { queryClient, sync } = createSync(
      createPorts({
        listTasks: async () => {
          reads += 1;
          return [createTaskCardFixture({ id: `task-${reads}` })];
        },
      }),
    );
    const cancelQueries = queryClient.cancelQueries.bind(queryClient);
    let cancellations = 0;
    queryClient.cancelQueries = async (...args) => {
      cancellations += 1;
      if (cancellations === 1) {
        firstCancelStarted.resolve();
        await releaseFirstCancel.promise;
      }
      return cancelQueries(...args);
    };

    const first = sync.refreshManually(workspaceRefFixture("/repo"));
    await firstCancelStarted.promise;
    const second = sync.refreshManually(workspaceRefFixture("/repo"));

    try {
      await new Promise<void>((resolve) => setTimeout(resolve, 0));
      expect(reads).toBe(0);

      releaseFirstCancel.resolve();
      await Promise.all([first, second]);

      expect(
        queryClient.getQueryData<{ tasks: TaskCard[] }>(
          taskQueryKeys.repoData(workspaceRefFixture("/repo")),
        )?.tasks[0]?.id,
      ).toBe("task-2");
    } finally {
      releaseFirstCancel.resolve();
      await Promise.allSettled([first, second]);
      queryClient.cancelQueries = cancelQueries;
    }
  });

  test("cancels a pre-snapshot document read before invalidation so it cannot restore stale data", async () => {
    const staleDocument = Promise.withResolvers<{ markdown: string; updatedAt: string | null }>();
    const staleDocumentStarted = Promise.withResolvers<void>();
    const { queryClient, sync } = createSync(
      createPorts({
        loadFreshDocument: async () => ({
          markdown: "# Fresh snapshot",
          updatedAt: "2026-04-10T13:11:00.000Z",
        }),
      }),
    );
    const documentKey = documentQueryKeys.document(workspaceRefFixture("/repo"), "task-1", "spec");
    queryClient.setQueryData(documentKey, { markdown: "# Stale", updatedAt: null });
    const observer = new QueryObserver(queryClient, {
      queryKey: documentKey,
      queryFn: async () => {
        staleDocumentStarted.resolve();
        return staleDocument.promise;
      },
      staleTime: 0,
    });
    const unsubscribe = observer.subscribe(() => {});
    const calls: string[] = [];
    const cancelQueries = mock(queryClient.cancelQueries.bind(queryClient));
    const invalidateQueries = mock(queryClient.invalidateQueries.bind(queryClient));
    queryClient.cancelQueries = async (...args) => {
      if (args[0]?.queryKey?.[0] === documentQueryKeys.all[0]) calls.push("cancel");
      return cancelQueries(...args);
    };
    queryClient.invalidateQueries = async (...args) => {
      if (args[0]?.queryKey?.[0] === documentQueryKeys.all[0]) calls.push("invalidate");
      return invalidateQueries(...args);
    };

    try {
      await staleDocumentStarted.promise;
      await sync.reconcileStreamSnapshot([workspaceRefFixture("/repo")]);

      expect(calls.indexOf("cancel")).toBeLessThan(calls.indexOf("invalidate"));
      expect(
        queryClient.getQueryData<{ markdown: string; updatedAt: string | null }>(documentKey),
      ).toEqual({
        markdown: "# Fresh snapshot",
        updatedAt: "2026-04-10T13:11:00.000Z",
      });

      staleDocument.resolve({ markdown: "# Restored stale", updatedAt: null });
      await Promise.resolve();
      await Promise.resolve();

      expect(
        queryClient.getQueryData<{ markdown: string; updatedAt: string | null }>(documentKey),
      ).toEqual({
        markdown: "# Fresh snapshot",
        updatedAt: "2026-04-10T13:11:00.000Z",
      });
      expect(queryClient.getQueryState(documentKey)?.isInvalidated).toBe(false);
    } finally {
      unsubscribe();
    }
  });

  test("cancels snapshot document reads per repo and refreshes only active documents", async () => {
    const activeStaleDocument = Promise.withResolvers<{
      markdown: string;
      updatedAt: string | null;
    }>();
    const inactiveStaleDocument = Promise.withResolvers<{
      markdown: string;
      updatedAt: string | null;
    }>();
    const activeStaleStarted = Promise.withResolvers<void>();
    const inactiveStaleStarted = Promise.withResolvers<void>();
    const loadFreshDocument = mock(async () => ({
      markdown: "# Fresh snapshot",
      updatedAt: "2026-04-10T13:11:00.000Z",
    }));
    const { queryClient, sync } = createSync(createPorts({ loadFreshDocument }));
    const activeDocumentKey = documentQueryKeys.document(
      workspaceRefFixture("/repo"),
      "task-1",
      "spec",
    );
    const inactiveDocumentKey = documentQueryKeys.document(
      workspaceRefFixture("/inactive"),
      "task-1",
      "spec",
    );
    queryClient.setQueryData(activeDocumentKey, { markdown: "# Active cached", updatedAt: null });
    queryClient.setQueryData(inactiveDocumentKey, {
      markdown: "# Inactive cached",
      updatedAt: null,
    });
    const activeObserver = new QueryObserver(queryClient, {
      queryKey: activeDocumentKey,
      queryFn: async () => {
        activeStaleStarted.resolve();
        return activeStaleDocument.promise;
      },
      staleTime: 0,
    });
    const inactiveObserver = new QueryObserver(queryClient, {
      queryKey: inactiveDocumentKey,
      queryFn: async () => {
        inactiveStaleStarted.resolve();
        return inactiveStaleDocument.promise;
      },
      staleTime: 0,
    });
    const unsubscribeActive = activeObserver.subscribe(() => {});
    const unsubscribeInactive = inactiveObserver.subscribe(() => {});

    try {
      await Promise.all([activeStaleStarted.promise, inactiveStaleStarted.promise]);
      await sync.reconcileStreamSnapshot([workspaceRefFixture("/repo")]);

      activeStaleDocument.resolve({ markdown: "# Late active", updatedAt: null });
      inactiveStaleDocument.resolve({ markdown: "# Late inactive", updatedAt: null });
      await Promise.resolve();
      await Promise.resolve();

      expect(loadFreshDocument).toHaveBeenCalledWith(
        workspaceRefFixture("/repo"),
        "task-1",
        "spec",
      );
      expect(loadFreshDocument).not.toHaveBeenCalledWith(
        workspaceRefFixture("/inactive"),
        "task-1",
        "spec",
      );
      expect(
        queryClient.getQueryData<{ markdown: string; updatedAt: string | null }>(activeDocumentKey),
      ).toEqual({
        markdown: "# Fresh snapshot",
        updatedAt: "2026-04-10T13:11:00.000Z",
      });
      expect(
        queryClient.getQueryData<{ markdown: string; updatedAt: string | null }>(
          inactiveDocumentKey,
        ),
      ).toEqual({
        markdown: "# Inactive cached",
        updatedAt: null,
      });
      expect(queryClient.getQueryState(inactiveDocumentKey)?.isInvalidated).toBe(true);
    } finally {
      activeStaleDocument.resolve({ markdown: "# Late active", updatedAt: null });
      inactiveStaleDocument.resolve({ markdown: "# Late inactive", updatedAt: null });
      unsubscribeActive();
      unsubscribeInactive();
    }
  });
});
