import { TEST_RUNNER_ID } from "../test-support/runner-fixture";
import { specPlanBuildWorkflow } from "@openducktor/workflows";
import type { WorkspaceRef } from "@openducktor/contracts";
import { workspaceRefFixture } from "../test-support/workspace-ref-fixture";
import { createTestClientConnection } from "@openducktor/frontend-core/test-support/test-client-connection";

import { describe, expect, mock, test } from "bun:test";
import type {
  AgentSessionRecord,
  ExternalTaskSyncEvent,
  TaskAgentSessions,
  TaskEventCursor,
} from "@openducktor/contracts";
import { notifyManager, QueryClient, QueryObserver } from "@tanstack/react-query";
import type { TaskStreamFrame, TaskStreamSubscription } from "../connection/host-connection";
import {
  type AdmittedSessionChange,
  createAgentSessionViewSync,
  type AgentSessionViewReadPort,
  type AgentSessionViewSync,
} from "../queries/agent-session-view-sync";
import {
  agentSessionListQueryOptions,
  agentSessionQueryKeys,
  loadAgentSessionListFromQuery,
} from "../queries/agent-sessions";
import {
  createTaskViewSync,
  type TaskSnapshotResult,
  type TaskViewSync,
} from "../queries/task-view-sync";
import { taskQueryKeys } from "../queries/tasks";
import { createTaskCardFixture } from "../test-support/shared-test-fixtures";
import { createTaskStreamController } from "./task-stream-controller";
import type { ResolvedTaskCard as TaskCard } from "@openducktor/workflows";
import { agentSessionRecordFixture } from "../test-support/agent-session-record-fixture";

const epoch = "11111111-1111-4111-8111-111111111111";
const cursor = (sequence: number): TaskEventCursor => ({ epoch, sequence });
const event = (taskId: string, workspaceId = "workspace-1"): ExternalTaskSyncEvent => ({
  kind: "tasks_updated",
  workspaceId,
  boardChanges: null,
  eventId: `event-${taskId}`,
  taskIds: [taskId],
  removedTaskIds: [],
  statusChanges: [],
  taskSnapshots: [
    { workflow: specPlanBuildWorkflow.reference, id: taskId, title: taskId, status: "open" },
  ],
  emittedAt: "2026-04-10T13:10:00.000Z",
});

/** The task IDs that a snapshot read in the test workspace. */
const snapshotOf = (taskIds: string[]): TaskSnapshotResult => ({
  taskIdsByRepo: new Map([[workspaceRefFixture(), taskIds]]),
  failures: new Map(),
});

const deferred = <Value>() => {
  let resolve!: (value: Value) => void;
  let reject!: (cause: unknown) => void;
  const promise = new Promise<Value>((resolvePromise, rejectPromise) => {
    resolve = resolvePromise;
    reject = rejectPromise;
  });
  return { promise, reject, resolve };
};

const flush = async (): Promise<void> => {
  await Promise.resolve();
  await Promise.resolve();
  await new Promise<void>((resolve) => setTimeout(resolve, 0));
  await Promise.resolve();
};

type SubscriptionRecord = {
  acknowledge: ReturnType<typeof mock<(cursor: TaskEventCursor) => Promise<void>>>;
  input: { cursor: TaskEventCursor | null };
  listener: (frame: TaskStreamFrame) => void;
  onTerminalFailure: (cause: unknown) => void;
  unsubscribe: ReturnType<typeof mock<() => Promise<void>>>;
};

/** A session view sync for one open, active workspace. A test replaces what it checks. */
const createSessionSync = (
  queryClient: QueryClient,
  readPort: AgentSessionViewReadPort,
  overrides: Partial<Parameters<typeof createAgentSessionViewSync>[0]> = {},
): AgentSessionViewSync =>
  createAgentSessionViewSync({
    queryClient,
    readPort,
    listSessionTaskIds: () => [],
    removeTaskSessions: () => {},
    refreshLiveSessions: async () => {},
    isWorkspaceOpen: () => true,
    isWorkspaceActive: () => true,
    ...overrides,
  });

const createHarness = ({
  onSubscribe,
  onSnapshotStarted = mock((_workspace: WorkspaceRef) => {}),
  onSnapshotFinished = mock((_workspace: WorkspaceRef, _succeeded: boolean) => {}),
  onWorkspaceFailures = mock((_failures: ReadonlyMap<WorkspaceRef, unknown>) => {}),
  taskViewSync: taskViewSyncOverrides,
  agentSessionViewSync: agentSessionViewSyncOverride,
  getOpenWorkspaces = () => [workspaceRefFixture()],
}: {
  onSubscribe?: (record: SubscriptionRecord, index: number) => Promise<TaskStreamSubscription>;
  onSnapshotStarted?: ReturnType<typeof mock<(scope: WorkspaceRef) => void>>;
  onSnapshotFinished?: ReturnType<typeof mock<(scope: WorkspaceRef, succeeded: boolean) => void>>;
  onWorkspaceFailures?: ReturnType<
    typeof mock<(failures: ReadonlyMap<WorkspaceRef, unknown>) => void>
  >;
  taskViewSync?: Partial<TaskViewSync>;
  agentSessionViewSync?: AgentSessionViewSync;
  getOpenWorkspaces?: () => readonly WorkspaceRef[];
} = {}) => {
  const records: SubscriptionRecord[] = [];
  const taskViewSync: TaskViewSync = {
    loadWorkspace: async () => {},
    refreshManually: async () => {},
    refreshAfterTaskRetentionChange: async () => {},
    refreshDocumentsForTasks: async () => {},
    reconcileExternalEvent: mock(async () => {}),
    reconcileStreamSnapshot: mock(
      async (workspaces: readonly WorkspaceRef[]): Promise<TaskSnapshotResult> => ({
        taskIdsByRepo: new Map(workspaces.map((workspace) => [workspace, []])),
        failures: new Map(),
      }),
    ),
    releaseWorkspace: async () => {},
    ...taskViewSyncOverrides,
  };
  const agentSessionViewSync: AgentSessionViewSync = agentSessionViewSyncOverride ?? {
    admitExternalEvent: mock(async (sessionEvent: ExternalTaskSyncEvent) => ({
      workspace: { workspaceId: sessionEvent.workspaceId },
      changedTaskIds: [],
    })),
    completeExternalEvents: mock(async (changes: AdmittedSessionChange[]) => {
      await Promise.all(changes);
    }),
    cancelReads: mock(() => {}),
    reconcileStreamSnapshot: mock(async () => new Map<WorkspaceRef, unknown>()),
    releaseWorkspace: mock(async (_workspace: WorkspaceRef) => {}),
  };
  const transport = {
    subscribeNotificationStream: async () => () => {},
    subscribeTaskStream: mock(async (input, listener, onTerminalFailure) => {
      const record: SubscriptionRecord = {
        acknowledge: mock(async (_cursor: TaskEventCursor) => {}),
        input,
        listener,
        onTerminalFailure: onTerminalFailure ?? (() => {}),
        unsubscribe: mock(async () => {}),
      };
      records.push(record);
      if (onSubscribe) return onSubscribe(record, records.length - 1);
      return {
        subscriptionId: `subscription-${records.length}`,
        acknowledge: record.acknowledge,
        unsubscribe: record.unsubscribe,
      };
    }),
  };
  const onDegraded = mock((cause: unknown) => {
    void cause;
  });
  const controllerOptions: Parameters<typeof createTaskStreamController>[0] = {
    transport,
    taskViewSync,
    agentSessionViewSync,
    getOpenWorkspaces,
    onDegraded,
    onSnapshotStarted,
    onSnapshotFinished,
    onWorkspaceFailures,
  };
  const controller = createTaskStreamController(controllerOptions);

  return {
    controller,
    agentSessionViewSync,
    onDegraded,
    onSnapshotFinished,
    onSnapshotStarted,
    onWorkspaceFailures,
    records,
    taskViewSync,
    transport,
    emit: (index: number, frame: TaskStreamFrame) => records[index]?.listener(frame),
    failTerminally: (index: number, cause: unknown): void => {
      records[index]?.onTerminalFailure(cause);
    },
  };
};

describe("task stream controller recovery", () => {
  test("claims the open repositories before applying a snapshot", async () => {
    const snapshotRefresh = deferred<void>();
    const harness = createHarness({
      taskViewSync: {
        reconcileStreamSnapshot: async () => {
          await snapshotRefresh.promise;
          return snapshotOf([]);
        },
      },
    });

    await harness.controller.start();
    harness.emit(0, { type: "snapshot_required", cursor: cursor(7), reason: "buffer_gap" });
    await flush();

    expect(harness.onSnapshotStarted).toHaveBeenCalledWith(workspaceRefFixture());
    expect(harness.onSnapshotFinished).not.toHaveBeenCalled();
    snapshotRefresh.resolve();
    await flush();

    expect(harness.onSnapshotFinished).toHaveBeenCalledWith(workspaceRefFixture(), true);
  });

  test("reconciles every open repository and reports the failures of each", async () => {
    const taskIdsByRepo = new Map([
      [workspaceRefFixture("workspace-a"), ["task-a"]],
      [workspaceRefFixture("workspace-c"), ["task-c"]],
    ]);
    const harness = createHarness({
      getOpenWorkspaces: () => [
        workspaceRefFixture("workspace-a"),
        workspaceRefFixture("workspace-b"),
        workspaceRefFixture("workspace-c"),
      ],
      taskViewSync: {
        reconcileStreamSnapshot: mock(async () => ({
          taskIdsByRepo,
          failures: new Map([
            [workspaceRefFixture("workspace-a"), new Error("spec unavailable")],
            [workspaceRefFixture("workspace-b"), new Error("task store unavailable")],
          ]),
        })),
      },
    });
    harness.agentSessionViewSync.reconcileStreamSnapshot = mock(
      async () => new Map([[workspaceRefFixture("workspace-c"), new Error("live refresh failed")]]),
    );

    await harness.controller.start();
    harness.emit(0, { type: "snapshot_required", cursor: cursor(7), reason: "buffer_gap" });
    await flush();

    expect(harness.taskViewSync.reconcileStreamSnapshot).toHaveBeenCalledWith([
      workspaceRefFixture("workspace-a"),
      workspaceRefFixture("workspace-b"),
      workspaceRefFixture("workspace-c"),
    ]);
    expect(harness.agentSessionViewSync.reconcileStreamSnapshot).toHaveBeenCalledWith(
      taskIdsByRepo,
      expect.any(Function),
    );
    expect(harness.onSnapshotStarted.mock.calls).toEqual([
      [workspaceRefFixture("workspace-a")],
      [workspaceRefFixture("workspace-b")],
      [workspaceRefFixture("workspace-c")],
    ]);
    // The failed task list keeps its workspace owned, so no task load reads it again. A failed
    // document read does not, because the task list of its workspace is current.
    expect(harness.onSnapshotFinished.mock.calls).toEqual([
      [workspaceRefFixture("workspace-a"), true],
      [workspaceRefFixture("workspace-b"), false],
      [workspaceRefFixture("workspace-c"), true],
    ]);
    expect(harness.onWorkspaceFailures.mock.calls).toEqual([
      [
        new Map([
          [workspaceRefFixture("workspace-a"), new Error("spec unavailable")],
          [workspaceRefFixture("workspace-b"), new Error("task store unavailable")],
          [workspaceRefFixture("workspace-c"), new Error("live refresh failed")],
        ]),
      ],
    ]);
    // The stream itself is not degraded.
    expect(harness.onDegraded).not.toHaveBeenCalled();
    // The stream stays open for every workspace.
    expect(harness.records[0]?.acknowledge).toHaveBeenCalledWith(cursor(7));
    expect(harness.records).toHaveLength(1);
  });

  test("reports only the repositories that stay open during a snapshot", async () => {
    let openWorkspaces = [workspaceRefFixture("workspace-a"), workspaceRefFixture("workspace-b")];
    const harness = createHarness({
      getOpenWorkspaces: () => openWorkspaces,
      taskViewSync: {
        reconcileStreamSnapshot: mock(async () => {
          openWorkspaces = [workspaceRefFixture("workspace-a")];
          return {
            taskIdsByRepo: new Map([
              [workspaceRefFixture("workspace-a"), ["task-a"]],
              [workspaceRefFixture("workspace-b"), ["task-b"]],
            ]),
            failures: new Map(),
          };
        }),
      },
    });

    await harness.controller.start();
    harness.emit(0, { type: "snapshot_required", cursor: cursor(7), reason: "buffer_gap" });
    await flush();

    expect(harness.onSnapshotFinished.mock.calls).toEqual([
      [workspaceRefFixture("workspace-a"), true],
    ]);
    expect(harness.records[0]?.acknowledge).toHaveBeenCalledWith(cursor(7));
  });

  test("acknowledges a snapshot without waiting for the read of a workspace that closed", async () => {
    const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    createTestClientConnection({ queryClient });
    const pendingRead = deferred<TaskCard[]>();
    const readStarted = deferred<void>();
    const taskViewSync = createTaskViewSync({
      queryClient,
      ports: {
        listTasks: async (scope) => {
          if (scope.workspaceId === "workspace-a") return [createTaskCardFixture({ id: "task-a" })];
          readStarted.resolve();
          return pendingRead.promise;
        },
        loadFreshDocument: async () => ({ markdown: "", updatedAt: null }),
      },
    });
    let openWorkspaces = [workspaceRefFixture("workspace-a"), workspaceRefFixture("workspace-b")];
    const harness = createHarness({ getOpenWorkspaces: () => openWorkspaces, taskViewSync });

    try {
      await harness.controller.start();
      harness.emit(0, { type: "snapshot_required", cursor: cursor(7), reason: "buffer_gap" });
      await readStarted.promise;
      openWorkspaces = [workspaceRefFixture("workspace-a")];
      await harness.controller.releaseWorkspace(workspaceRefFixture("workspace-b"));
      await flush();

      expect(harness.records[0]?.acknowledge).toHaveBeenCalledWith(cursor(7));
      expect(harness.onDegraded).not.toHaveBeenCalled();
      expect(harness.onWorkspaceFailures).not.toHaveBeenCalled();
      expect(
        queryClient.getQueryState(taskQueryKeys.repoData(workspaceRefFixture("workspace-b"))),
      ).toBeUndefined();
    } finally {
      pendingRead.resolve([]);
      queryClient.clear();
    }
  });

  test("uses one task list read to reconcile task and session snapshots", async () => {
    const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    createTestClientConnection({ queryClient });
    const listTasks = mock(async () => [createTaskCardFixture({ id: "task-1" })]);
    const taskViewSync = createTaskViewSync({
      queryClient,
      ports: {
        listTasks,
        loadFreshDocument: async () => ({ markdown: "", updatedAt: null }),
      },
    });
    const loadSessionBatch = mock(async () => [{ taskId: "task-1", agentSessions: [] }]);
    const agentSessionViewSync = createSessionSync(queryClient, {
      agentSessionsListForTasks: loadSessionBatch,
      taskIdsList: async () => ["task-1"],
    });
    const harness = createHarness({ taskViewSync, agentSessionViewSync });

    await harness.controller.start();
    harness.emit(0, { type: "snapshot_required", cursor: cursor(7), reason: "buffer_gap" });
    await flush();

    expect(listTasks).toHaveBeenCalledTimes(1);
    expect(loadSessionBatch).toHaveBeenCalledWith(workspaceRefFixture(), ["task-1"]);
  });

  test("applies task and session views before acknowledging a change", async () => {
    const sessionRefresh = deferred<void>();
    const harness = createHarness();
    harness.agentSessionViewSync.completeExternalEvents = mock(async () => sessionRefresh.promise);

    await harness.controller.start();
    harness.emit(0, { type: "change", cursor: cursor(0), event: event("task-1") });
    await flush();

    expect(harness.taskViewSync.reconcileExternalEvent).toHaveBeenCalledTimes(1);
    expect(harness.records[0]?.acknowledge).not.toHaveBeenCalled();

    sessionRefresh.resolve();
    await flush();

    expect(harness.records[0]?.acknowledge).toHaveBeenCalledWith(cursor(0));
  });

  test("changes that arrive together share one session reconciliation", async () => {
    const harness = createHarness();

    await harness.controller.start();
    harness.emit(0, { type: "change", cursor: cursor(0), event: event("zero") });
    harness.emit(0, { type: "change", cursor: cursor(1), event: event("one") });
    await flush();

    expect(harness.agentSessionViewSync.admitExternalEvent).toHaveBeenCalledTimes(2);
    expect(harness.agentSessionViewSync.completeExternalEvents).toHaveBeenCalledTimes(1);
    expect(harness.records[0]?.acknowledge.mock.calls).toEqual([[cursor(1)]]);
  });

  test("a replacement snapshot cancels the record reads of the replaced stream", async () => {
    const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    createTestClientConnection({ queryClient });
    const listKey = agentSessionQueryKeys.list(workspaceRefFixture(), "task-1");
    const olderRead = deferred<TaskAgentSessions[]>();
    const snapshotPrepared = deferred<string[]>();
    const loadSessionBatch = mock(async (_workspace: WorkspaceRef, taskIds: string[]) =>
      loadSessionBatch.mock.calls.length === 1
        ? olderRead.promise
        : taskIds.map((taskId) => ({ taskId, agentSessions: [] })),
    );
    const refreshLiveSessions = mock(async (_workspace: WorkspaceRef) => {});
    const readPort = { agentSessionsListForTasks: loadSessionBatch, taskIdsList: async () => [] };
    const harness = createHarness({
      taskViewSync: { reconcileStreamSnapshot: () => snapshotPrepared.promise.then(snapshotOf) },
      agentSessionViewSync: createSessionSync(queryClient, readPort, { refreshLiveSessions }),
    });
    queryClient.setQueryData(listKey, []);
    const stopObserving = new QueryObserver(
      queryClient,
      agentSessionListQueryOptions(workspaceRefFixture(), "task-1", readPort),
    ).subscribe(() => {});
    try {
      await harness.controller.start();
      harness.emit(0, { type: "change", cursor: cursor(0), event: event("task-1") });
      await flush();
      expect(loadSessionBatch).toHaveBeenCalledTimes(1);

      harness.emit(0, { type: "snapshot_required", cursor: cursor(5), reason: "buffer_gap" });
      olderRead.resolve([
        {
          taskId: "task-1",
          agentSessions: [
            {
              runnerId: TEST_RUNNER_ID,
              externalSessionId: "superseded-old",
              role: "build",
              runtimeKind: "opencode",
              workingDirectory: "/repo",
              startedAt: "2026-04-10T13:10:00.000Z",
              selectedModel: null,
            },
          ],
        },
      ]);
      await flush();

      expect(queryClient.getQueryData<unknown[]>(listKey)).toEqual([]);
      expect(queryClient.getQueryState(listKey)?.isInvalidated).toBe(true);
      expect(refreshLiveSessions).not.toHaveBeenCalled();

      snapshotPrepared.resolve(["task-1"]);
      await flush();

      expect(loadSessionBatch.mock.calls[1]).toEqual([workspaceRefFixture(), ["task-1"]]);
      expect(refreshLiveSessions).toHaveBeenCalledTimes(1);
      expect(harness.records[0]?.acknowledge.mock.calls).toEqual([[cursor(5)]]);
    } finally {
      stopObserving();
      queryClient.clear();
    }
  });

  test("changes that arrive while a request is in progress share the next request", async () => {
    const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    createTestClientConnection({ queryClient });
    const busyRead = deferred<TaskAgentSessions[]>();
    const loadSessionBatch = mock(async (_workspace: WorkspaceRef, taskIds: string[]) =>
      taskIds.includes("busy")
        ? busyRead.promise
        : taskIds.map((taskId) => ({ taskId, agentSessions: [] })),
    );
    const readPort = { agentSessionsListForTasks: loadSessionBatch, taskIdsList: async () => [] };
    const harness = createHarness({
      agentSessionViewSync: createSessionSync(queryClient, readPort),
    });
    const stops = ["busy", "task-a", "task-b"].map((taskId) => {
      if (taskId !== "busy")
        queryClient.setQueryData(agentSessionQueryKeys.list(workspaceRefFixture(), taskId), []);
      return new QueryObserver(
        queryClient,
        agentSessionListQueryOptions(workspaceRefFixture(), taskId, readPort),
      ).subscribe(() => {});
    });
    try {
      await harness.controller.start();
      await flush();
      expect(loadSessionBatch.mock.calls).toEqual([[workspaceRefFixture(), ["busy"]]]);

      harness.emit(0, { type: "change", cursor: cursor(0), event: event("task-a") });
      await flush();
      harness.emit(0, { type: "change", cursor: cursor(1), event: event("task-b") });
      await flush();
      busyRead.resolve([{ taskId: "busy", agentSessions: [] }]);
      await flush();

      expect(loadSessionBatch.mock.calls).toEqual([
        [workspaceRefFixture(), ["busy"]],
        [workspaceRefFixture(), ["task-a", "task-b"]],
      ]);
      expect(harness.records[0]?.acknowledge.mock.calls).toEqual([[cursor(0)], [cursor(1)]]);
    } finally {
      for (const stop of stops) stop();
      queryClient.clear();
    }
  });

  test("a newer snapshot supersedes an older snapshot during task preparation", async () => {
    const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    createTestClientConnection({ queryClient });
    const olderPreparation = deferred<string[]>();
    const loadSessionBatch = mock(async (_workspace: WorkspaceRef, taskIds: string[]) =>
      taskIds.map((taskId) => ({ taskId, agentSessions: [] })),
    );
    const refreshLiveSessions = mock(async (_workspace: WorkspaceRef) => {});
    const prepareSnapshot = mock(async (_workspaces: readonly WorkspaceRef[]) =>
      snapshotOf(
        prepareSnapshot.mock.calls.length === 1 ? await olderPreparation.promise : ["newer"],
      ),
    );
    const harness = createHarness({
      taskViewSync: { reconcileStreamSnapshot: prepareSnapshot },
      agentSessionViewSync: createSessionSync(
        queryClient,
        { agentSessionsListForTasks: loadSessionBatch, taskIdsList: async () => [] },
        { refreshLiveSessions },
      ),
    });
    try {
      await harness.controller.start();
      harness.emit(0, { type: "snapshot_required", cursor: cursor(5), reason: "buffer_gap" });
      await flush();
      harness.emit(0, { type: "snapshot_required", cursor: cursor(9), reason: "buffer_gap" });
      olderPreparation.resolve(["older"]);
      await flush();

      expect(loadSessionBatch.mock.calls).toEqual([[workspaceRefFixture(), ["newer"]]]);
      expect(refreshLiveSessions).toHaveBeenCalledTimes(1);
      expect(harness.onSnapshotFinished.mock.calls).toEqual([[workspaceRefFixture(), true]]);
      expect(harness.records[0]?.acknowledge.mock.calls).toEqual([[cursor(9)]]);
    } finally {
      queryClient.clear();
    }
  });

  test("a change batch starts no live refresh for a workspace that closed while it waited", async () => {
    const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    createTestClientConnection({ queryClient });
    const pendingRead = deferred<TaskAgentSessions[]>();
    const readPort = {
      agentSessionsListForTasks: mock(async ({ workspaceId }: WorkspaceRef, taskIds: string[]) =>
        workspaceId === "workspace-a"
          ? pendingRead.promise
          : taskIds.map((taskId) => ({
              taskId,
              agentSessions: [agentSessionRecordFixture("b-new")],
            })),
      ),
      taskIdsList: async () => [],
    };
    const refreshLiveSessions = mock(async (_workspace: WorkspaceRef) => {});
    let openWorkspaces = [workspaceRefFixture("workspace-a"), workspaceRefFixture("workspace-b")];
    const harness = createHarness({
      getOpenWorkspaces: () => openWorkspaces,
      agentSessionViewSync: createSessionSync(queryClient, readPort, {
        refreshLiveSessions,
        isWorkspaceOpen: (workspace) =>
          openWorkspaces.some((scope) => scope.workspaceId === workspace.workspaceId),
      }),
    });
    const stopObserving = (
      [
        [workspaceRefFixture("workspace-a"), "task-a", "a-old"],
        [workspaceRefFixture("workspace-b"), "task-b", "b-old"],
      ] as const
    ).map(([workspace, taskId, record]) => {
      queryClient.setQueryData(agentSessionQueryKeys.list(workspace, taskId), [
        agentSessionRecordFixture(record),
      ]);
      return new QueryObserver(
        queryClient,
        agentSessionListQueryOptions(workspace, taskId, readPort),
      ).subscribe(() => {});
    });

    try {
      await harness.controller.start();
      harness.emit(0, { type: "change", cursor: cursor(0), event: event("task-a", "workspace-a") });
      harness.emit(0, { type: "change", cursor: cursor(1), event: event("task-b", "workspace-b") });
      await flush();
      openWorkspaces = [workspaceRefFixture("workspace-a")];
      await harness.controller.releaseWorkspace(workspaceRefFixture("workspace-b"));
      pendingRead.resolve([
        { taskId: "task-a", agentSessions: [agentSessionRecordFixture("a-new")] },
      ]);
      await flush();

      expect(refreshLiveSessions.mock.calls).toEqual([[workspaceRefFixture("workspace-a")]]);
      expect(harness.records[0]?.acknowledge).toHaveBeenCalledWith(cursor(1));
      expect(harness.onDegraded).not.toHaveBeenCalled();
    } finally {
      for (const stop of stopObserving) stop();
      pendingRead.resolve([]);
      queryClient.clear();
    }
  });

  for (let microtasks = 0; microtasks <= 6; microtasks += 1) {
    test(`a snapshot ${microtasks} microtasks after a cold read response keeps its records out`, async () => {
      const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
      createTestClientConnection({ queryClient });
      const listKey = agentSessionQueryKeys.list(workspaceRefFixture(), "task-1");
      const olderRead = deferred<TaskAgentSessions[]>();
      const snapshotPrepared = deferred<string[]>();
      const loadSessionBatch = mock(async (_workspace: WorkspaceRef, taskIds: string[]) =>
        loadSessionBatch.mock.calls.length === 1
          ? olderRead.promise
          : taskIds.map((taskId) => ({ taskId, agentSessions: [] })),
      );
      const readPort = { agentSessionsListForTasks: loadSessionBatch, taskIdsList: async () => [] };
      const harness = createHarness({
        taskViewSync: { reconcileStreamSnapshot: () => snapshotPrepared.promise.then(snapshotOf) },
        agentSessionViewSync: createSessionSync(queryClient, readPort),
      });
      const observer = new QueryObserver(
        queryClient,
        agentSessionListQueryOptions(workspaceRefFixture(), "task-1", readPort),
      );
      let snapshotArrived = false;
      const lateRecords: string[] = [];
      // A view reads observer results like useQuery does. None can carry the superseded records.
      const stopObserving = observer.subscribe(
        notifyManager.batchCalls(() => {
          const data = observer.getCurrentResult().data;
          if (snapshotArrived && data?.[0]) lateRecords.push(data[0].externalSessionId);
        }),
      );
      try {
        await harness.controller.start();
        await flush();
        expect(loadSessionBatch).toHaveBeenCalledTimes(1);
        olderRead.resolve([
          { taskId: "task-1", agentSessions: [agentSessionRecordFixture("superseded-old")] },
        ]);
        for (let tick = 0; tick < microtasks; tick += 1) await Promise.resolve();
        const coldAtArrival = queryClient.getQueryData(listKey) === undefined;
        snapshotArrived = true;
        harness.emit(0, { type: "snapshot_required", cursor: cursor(5), reason: "buffer_gap" });
        await flush();

        if (coldAtArrival) {
          expect(lateRecords).toEqual([]);
          expect(queryClient.getQueryData(listKey)).toBeUndefined();
        }

        snapshotPrepared.resolve(["task-1"]);
        await flush();

        expect(observer.getCurrentResult()).toMatchObject({ status: "success", data: [] });
        expect(harness.records[0]?.acknowledge.mock.calls).toEqual([[cursor(5)]]);
      } finally {
        stopObserving();
        queryClient.clear();
      }
    });
  }

  for (let microtasks = 0; microtasks <= 6; microtasks += 1) {
    test(`a change ${microtasks} microtasks after an unobserved response waits for current records`, async () => {
      const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
      createTestClientConnection({ queryClient });
      const olderRead = deferred<TaskAgentSessions[]>();
      const currentRead = deferred<TaskAgentSessions[]>();
      const loadSessionBatch = mock(async (_workspace: WorkspaceRef, _taskIds: string[]) =>
        loadSessionBatch.mock.calls.length === 1 ? olderRead.promise : currentRead.promise,
      );
      const readPort = { agentSessionsListForTasks: loadSessionBatch, taskIdsList: async () => [] };
      const harness = createHarness({
        agentSessionViewSync: createSessionSync(queryClient, readPort),
      });
      try {
        await harness.controller.start();
        const loading = loadAgentSessionListFromQuery(
          queryClient,
          workspaceRefFixture(),
          "task-1",
          { readPort },
        );
        await flush();
        olderRead.resolve([
          { taskId: "task-1", agentSessions: [agentSessionRecordFixture("old")] },
        ]);
        for (let tick = 0; tick < microtasks; tick += 1) await Promise.resolve();
        harness.emit(0, { type: "change", cursor: cursor(0), event: event("task-1") });
        await flush();

        // A second read means that a pending read needs current records. The change waits too.
        if (loadSessionBatch.mock.calls.length === 2) {
          expect(harness.records[0]?.acknowledge).not.toHaveBeenCalled();
          currentRead.resolve([
            { taskId: "task-1", agentSessions: [agentSessionRecordFixture("current")] },
          ]);
          expect(await loading).toEqual([agentSessionRecordFixture("current")]);
          await flush();
        }
        expect(harness.records[0]?.acknowledge.mock.calls).toEqual([[cursor(0)]]);
        expect(harness.onDegraded).not.toHaveBeenCalled();
      } finally {
        queryClient.clear();
      }
    });
  }

  test("a confirmed deletion completes a pending unobserved load and its change", async () => {
    const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    createTestClientConnection({ queryClient });
    const heldRead = deferred<TaskAgentSessions[]>();
    const loadSessionBatch = mock(async () => heldRead.promise);
    const readPort = { agentSessionsListForTasks: loadSessionBatch, taskIdsList: async () => [] };
    const harness = createHarness({
      agentSessionViewSync: createSessionSync(queryClient, readPort),
    });
    try {
      await harness.controller.start();
      const loading = loadAgentSessionListFromQuery(queryClient, workspaceRefFixture(), "task-1", {
        readPort,
      });
      await flush();
      harness.emit(0, { type: "change", cursor: cursor(0), event: event("task-1") });
      harness.emit(0, {
        type: "change",
        cursor: cursor(1),
        event: {
          kind: "tasks_updated",
          workspaceId: "workspace-1",
          boardChanges: null,
          eventId: "event-delete",
          taskIds: ["task-1"],
          removedTaskIds: ["task-1"],
          statusChanges: [],
          taskSnapshots: [],
          emittedAt: "2026-04-10T13:11:00.000Z",
        },
      });
      await flush();
      heldRead.resolve([
        { taskId: "task-1", agentSessions: [agentSessionRecordFixture("deleted")] },
      ]);
      await flush();

      expect(await loading).toEqual([]);
      expect(harness.onDegraded).not.toHaveBeenCalled();
      expect(harness.records[0]?.acknowledge.mock.calls).toEqual([[cursor(1)]]);
      expect(loadSessionBatch).toHaveBeenCalledTimes(1);
    } finally {
      queryClient.clear();
    }
  });

  test("changes whose records share a request share one live refresh across drains", async () => {
    const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    createTestClientConnection({ queryClient });
    const busyRead = deferred<TaskAgentSessions[]>();
    const loadSessionBatch = mock(async (_workspace: WorkspaceRef, taskIds: string[]) =>
      taskIds.includes("unrelated")
        ? busyRead.promise
        : taskIds.map((taskId) => ({ taskId, agentSessions: [agentSessionRecordFixture(taskId)] })),
    );
    const refreshLiveSessions = mock(async (_workspace: WorkspaceRef) => {});
    const readPort = { agentSessionsListForTasks: loadSessionBatch, taskIdsList: async () => [] };
    const harness = createHarness({
      agentSessionViewSync: createSessionSync(queryClient, readPort, { refreshLiveSessions }),
    });
    const stops = ["unrelated", "task-a", "task-b"].map((taskId) => {
      if (taskId !== "unrelated") {
        queryClient.setQueryData(agentSessionQueryKeys.list(workspaceRefFixture(), taskId), []);
      }
      return new QueryObserver(
        queryClient,
        agentSessionListQueryOptions(workspaceRefFixture(), taskId, readPort),
      ).subscribe(() => {});
    });
    try {
      await harness.controller.start();
      await flush();
      harness.emit(0, { type: "change", cursor: cursor(0), event: event("task-a") });
      await flush();
      harness.emit(0, { type: "change", cursor: cursor(1), event: event("task-b") });
      await flush();
      busyRead.resolve([{ taskId: "unrelated", agentSessions: [] }]);
      await flush();

      expect(loadSessionBatch.mock.calls).toEqual([
        [workspaceRefFixture(), ["unrelated"]],
        [workspaceRefFixture(), ["task-a", "task-b"]],
      ]);
      expect(refreshLiveSessions.mock.calls).toEqual([[workspaceRefFixture()]]);
      expect(harness.records[0]?.acknowledge.mock.calls).toEqual([[cursor(0)], [cursor(1)]]);
    } finally {
      for (const stop of stops) stop();
      queryClient.clear();
    }
  });

  test("a stop reports no failure when the closing connection rejects the unsubscribe", async () => {
    const harness = createHarness({
      onSubscribe: async (record) => ({
        subscriptionId: "subscription-1",
        acknowledge: record.acknowledge,
        unsubscribe: async () => {
          throw new Error("signal is aborted without reason");
        },
      }),
    });
    await harness.controller.start();

    await harness.controller.stop();

    expect(harness.onDegraded).not.toHaveBeenCalled();
  });

  test("a stopped stream starts no live refresh for its snapshot", async () => {
    const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    createTestClientConnection({ queryClient });
    const heldRead = deferred<TaskAgentSessions[]>();
    const loadSessionBatch = mock(async () => heldRead.promise);
    const refreshLiveSessions = mock(async (_workspace: WorkspaceRef) => {});
    const harness = createHarness({
      taskViewSync: { reconcileStreamSnapshot: async () => snapshotOf(["task-1"]) },
      agentSessionViewSync: createSessionSync(
        queryClient,
        { agentSessionsListForTasks: loadSessionBatch, taskIdsList: async () => [] },
        { refreshLiveSessions },
      ),
    });
    try {
      await harness.controller.start();
      harness.emit(0, { type: "snapshot_required", cursor: cursor(5), reason: "buffer_gap" });
      await flush();
      expect(loadSessionBatch).toHaveBeenCalledTimes(1);

      await harness.controller.stop();
      heldRead.resolve([
        { taskId: "task-1", agentSessions: [agentSessionRecordFixture("current")] },
      ]);
      await flush();

      expect(refreshLiveSessions).not.toHaveBeenCalled();
      expect(harness.onSnapshotFinished).not.toHaveBeenCalled();
      expect(harness.records[0]?.acknowledge).not.toHaveBeenCalled();
    } finally {
      queryClient.clear();
    }
  });

  for (let microtasks = 0; microtasks <= 6; microtasks += 1) {
    test(`a snapshot ${microtasks} microtasks after a record response keeps a list from a read`, async () => {
      const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
      createTestClientConnection({ queryClient });
      const listKey = agentSessionQueryKeys.list(workspaceRefFixture(), "task-1");
      const olderRead = deferred<TaskAgentSessions[]>();
      const snapshotPrepared = deferred<string[]>();
      const loadSessionBatch = mock(async (_workspace: WorkspaceRef, taskIds: string[]) =>
        loadSessionBatch.mock.calls.length === 2
          ? olderRead.promise
          : taskIds.map((taskId) => ({
              taskId,
              agentSessions: [agentSessionRecordFixture("loaded")],
            })),
      );
      const readPort = { agentSessionsListForTasks: loadSessionBatch, taskIdsList: async () => [] };
      const harness = createHarness({
        taskViewSync: { reconcileStreamSnapshot: () => snapshotPrepared.promise.then(snapshotOf) },
        agentSessionViewSync: createSessionSync(queryClient, readPort),
      });
      const observer = new QueryObserver(
        queryClient,
        agentSessionListQueryOptions(workspaceRefFixture(), "task-1", readPort),
      );
      const stopObserving = observer.subscribe(() => {});
      try {
        await harness.controller.start();
        await flush();
        expect(observer.getCurrentResult().data).toEqual([agentSessionRecordFixture("loaded")]);
        harness.emit(0, { type: "change", cursor: cursor(0), event: event("task-1") });
        await flush();
        expect(loadSessionBatch).toHaveBeenCalledTimes(2);
        olderRead.resolve([
          { taskId: "task-1", agentSessions: [agentSessionRecordFixture("superseded-old")] },
        ]);
        for (let tick = 0; tick < microtasks; tick += 1) await Promise.resolve();
        harness.emit(0, { type: "snapshot_required", cursor: cursor(5), reason: "buffer_gap" });
        await flush();

        // The list that the earlier read loaded stays, unless the newer read stored before.
        expect(queryClient.getQueryState(listKey)?.status).toBe("success");
        expect(queryClient.getQueryData(listKey)).toBeDefined();

        snapshotPrepared.resolve(["task-1"]);
        await flush();

        expect(observer.getCurrentResult()).toMatchObject({
          status: "success",
          data: [agentSessionRecordFixture("loaded")],
        });
      } finally {
        stopObserving();
        queryClient.clear();
      }
    });
  }

  test("a stopped stream starts no live refresh for its pending changes", async () => {
    const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    createTestClientConnection({ queryClient });
    const listKey = agentSessionQueryKeys.list(workspaceRefFixture(), "task-1");
    const heldRead = deferred<TaskAgentSessions[]>();
    const loadSessionBatch = mock(async () => heldRead.promise);
    const refreshLiveSessions = mock(async (_workspace: WorkspaceRef) => {});
    const readPort = { agentSessionsListForTasks: loadSessionBatch, taskIdsList: async () => [] };
    const harness = createHarness({
      agentSessionViewSync: createSessionSync(queryClient, readPort, { refreshLiveSessions }),
    });
    queryClient.setQueryData(listKey, []);
    const stopObserving = new QueryObserver(
      queryClient,
      agentSessionListQueryOptions(workspaceRefFixture(), "task-1", readPort),
    ).subscribe(() => {});
    try {
      await harness.controller.start();
      harness.emit(0, { type: "change", cursor: cursor(0), event: event("task-1") });
      await flush();
      expect(loadSessionBatch).toHaveBeenCalledTimes(1);

      await harness.controller.stop();
      heldRead.resolve([
        { taskId: "task-1", agentSessions: [agentSessionRecordFixture("new-session")] },
      ]);
      await flush();

      // The shared record read still serves its view. The stopped stream does no more work.
      expect(queryClient.getQueryData<AgentSessionRecord[]>(listKey)).toEqual([
        agentSessionRecordFixture("new-session"),
      ]);
      expect(refreshLiveSessions).not.toHaveBeenCalled();
      expect(harness.records[0]?.acknowledge).not.toHaveBeenCalled();
    } finally {
      stopObserving();
      queryClient.clear();
    }
  });

  for (let microtasks = 0; microtasks <= 6; microtasks += 1) {
    test(`a snapshot ${microtasks} microtasks after a record response stops the older change`, async () => {
      const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
      createTestClientConnection({ queryClient });
      const listKey = agentSessionQueryKeys.list(workspaceRefFixture(), "task-1");
      const olderRead = deferred<TaskAgentSessions[]>();
      const snapshotPrepared = deferred<string[]>();
      const loadSessionBatch = mock(async (_workspace: WorkspaceRef, taskIds: string[]) =>
        loadSessionBatch.mock.calls.length === 1
          ? olderRead.promise
          : taskIds.map((taskId) => ({ taskId, agentSessions: [] })),
      );
      let snapshotArrived = false;
      const lateWork: string[] = [];
      const refreshLiveSessions = mock(async (_workspace: WorkspaceRef) => {
        if (snapshotArrived) lateWork.push("live refresh");
      });
      const readPort = { agentSessionsListForTasks: loadSessionBatch, taskIdsList: async () => [] };
      const harness = createHarness({
        taskViewSync: { reconcileStreamSnapshot: () => snapshotPrepared.promise.then(snapshotOf) },
        agentSessionViewSync: createSessionSync(queryClient, readPort, { refreshLiveSessions }),
      });
      queryClient.setQueryData(listKey, []);
      const stopObserving = new QueryObserver(
        queryClient,
        agentSessionListQueryOptions(workspaceRefFixture(), "task-1", readPort),
      ).subscribe(() => {});
      const stopWatching = queryClient.getQueryCache().subscribe(() => {
        const data = queryClient.getQueryData<AgentSessionRecord[]>(listKey);
        if (snapshotArrived && data?.[0]?.externalSessionId === "superseded-old") {
          lateWork.push("older records");
        }
      });
      try {
        await harness.controller.start();
        harness.emit(0, { type: "change", cursor: cursor(0), event: event("task-1") });
        await flush();
        olderRead.resolve([
          {
            taskId: "task-1",
            agentSessions: [
              {
                runnerId: TEST_RUNNER_ID,
                externalSessionId: "superseded-old",
                role: "build",
                runtimeKind: "opencode",
                workingDirectory: "/repo",
                startedAt: "2026-04-10T13:10:00.000Z",
                selectedModel: null,
              },
            ],
          },
        ]);
        for (let tick = 0; tick < microtasks; tick += 1) await Promise.resolve();
        snapshotArrived = true;
        harness.emit(0, { type: "snapshot_required", cursor: cursor(5), reason: "buffer_gap" });
        await flush();

        expect(lateWork).toEqual([]);

        snapshotPrepared.resolve(["task-1"]);
        await flush();

        expect(refreshLiveSessions).toHaveBeenCalled();
        expect(harness.records[0]?.acknowledge.mock.calls.at(-1)).toEqual([cursor(5)]);
      } finally {
        stopWatching();
        stopObserving();
        queryClient.clear();
      }
    });
  }

  test("changes received during a reconciliation share one session reconciliation", async () => {
    const firstRefresh = deferred<void>();
    const harness = createHarness();
    const completeSessions = mock(async (changes: AdmittedSessionChange[]) => {
      await Promise.all(changes);
      if (completeSessions.mock.calls.length === 1) await firstRefresh.promise;
    });
    harness.agentSessionViewSync.completeExternalEvents = completeSessions;

    await harness.controller.start();
    harness.emit(0, { type: "change", cursor: cursor(0), event: event("zero") });
    await flush();
    for (const [sequence, taskId] of [
      [1, "one"],
      [2, "two"],
      [3, "three"],
    ] as const) {
      harness.emit(0, { type: "change", cursor: cursor(sequence), event: event(taskId) });
    }
    await flush();
    expect(harness.records[0]?.acknowledge).not.toHaveBeenCalled();

    firstRefresh.resolve();
    await flush();

    expect(completeSessions.mock.calls.map(([changes]) => changes.length)).toEqual([1, 3]);
    expect(harness.agentSessionViewSync.admitExternalEvent).toHaveBeenCalledTimes(4);
    expect(harness.taskViewSync.reconcileExternalEvent).toHaveBeenCalledTimes(4);
    expect(harness.records[0]?.acknowledge.mock.calls).toEqual([[cursor(0)], [cursor(3)]]);
  });

  test("an acknowledgement failure inside a run recovers without reapplying the run", async () => {
    const firstRefresh = deferred<void>();
    const harness = createHarness({
      onSubscribe: async (record, index) => {
        if (index === 0) {
          record.acknowledge.mockImplementation(async (nextCursor) => {
            if (nextCursor.sequence === 2) throw new Error("ack unavailable");
          });
        }
        return {
          subscriptionId: `subscription-${index}`,
          acknowledge: record.acknowledge,
          unsubscribe: record.unsubscribe,
        };
      },
    });
    const completeSessions = mock(async (changes: AdmittedSessionChange[]) => {
      await Promise.all(changes);
      if (completeSessions.mock.calls.length === 1) await firstRefresh.promise;
    });
    harness.agentSessionViewSync.completeExternalEvents = completeSessions;

    await harness.controller.start();
    harness.emit(0, { type: "change", cursor: cursor(0), event: event("zero") });
    await flush();
    harness.emit(0, { type: "change", cursor: cursor(1), event: event("one") });
    harness.emit(0, { type: "change", cursor: cursor(2), event: event("two") });
    firstRefresh.resolve();
    await flush();

    expect(harness.records).toHaveLength(2);
    expect(harness.records[1]?.input).toEqual({ cursor: cursor(0) });

    harness.emit(1, { type: "change", cursor: cursor(1), event: event("one") });
    harness.emit(1, { type: "change", cursor: cursor(2), event: event("two") });
    await flush();

    expect(completeSessions).toHaveBeenCalledTimes(2);
    expect(harness.agentSessionViewSync.admitExternalEvent).toHaveBeenCalledTimes(3);
    expect(harness.taskViewSync.reconcileExternalEvent).toHaveBeenCalledTimes(3);
    expect(harness.records[1]?.acknowledge.mock.calls).toEqual([[cursor(2)]]);
  });

  test("applies a burst while one acknowledgement is held and coalesces its progress", async () => {
    const heldAck = deferred<void>();
    const harness = createHarness({
      onSubscribe: async (record, index) => {
        record.acknowledge.mockImplementation(async (next) => {
          if (next.sequence === 0) await heldAck.promise;
        });
        return {
          subscriptionId: `subscription-${index}`,
          acknowledge: record.acknowledge,
          unsubscribe: record.unsubscribe,
        };
      },
    });
    await harness.controller.start();
    harness.emit(0, { type: "change", cursor: cursor(0), event: event("zero") });
    await flush();
    for (let sequence = 1; sequence <= 20; sequence++) {
      harness.emit(0, { type: "change", cursor: cursor(sequence), event: event(String(sequence)) });
    }
    await flush();
    expect(harness.taskViewSync.reconcileExternalEvent).toHaveBeenCalledTimes(21);
    expect(harness.records[0]?.acknowledge.mock.calls).toEqual([[cursor(0)]]);
    heldAck.resolve();
    await flush();
    expect(harness.records[0]?.acknowledge.mock.calls).toEqual([[cursor(0)], [cursor(20)]]);
    expect(harness.onDegraded).not.toHaveBeenCalled();
    await harness.controller.stop();
  });

  test("application failure closes the subscription, recovers from a snapshot, and resumes", async () => {
    const applicationFailure = new Error("upper failed");
    let applications = 0;
    const harness = createHarness({
      taskViewSync: {
        reconcileExternalEvent: mock(async () => {
          applications += 1;
          if (applications === 1) throw applicationFailure;
        }),
      },
    });

    await harness.controller.start();
    harness.emit(0, { type: "change", cursor: cursor(0), event: event("failed") });
    await flush();

    expect(harness.records).toHaveLength(2);
    expect(harness.records[0]?.unsubscribe).toHaveBeenCalledTimes(1);
    expect(harness.records[1]?.input).toEqual({ cursor: null });
    expect(harness.onDegraded).toHaveBeenCalledWith(applicationFailure);

    harness.emit(1, { type: "snapshot_required", cursor: cursor(7), reason: "buffer_gap" });
    await flush();
    harness.emit(1, { type: "change", cursor: cursor(8), event: event("resumed") });
    await flush();

    expect(harness.taskViewSync.reconcileStreamSnapshot).toHaveBeenCalledWith([
      workspaceRefFixture(),
    ]);
    expect(harness.agentSessionViewSync.reconcileStreamSnapshot).toHaveBeenCalledWith(
      new Map([[workspaceRefFixture(), []]]),
      expect.any(Function),
    );
    expect(harness.records[1]?.acknowledge.mock.calls).toEqual([[cursor(7)], [cursor(8)]]);
    expect(applications).toBe(2);
  });

  test("ambiguous ACK failure recovers from the last acknowledged cursor without reapplying", async () => {
    const harness = createHarness({
      onSubscribe: async (record, index) => {
        if (index === 0) {
          record.acknowledge.mockImplementation(async (nextCursor) => {
            if (nextCursor.sequence === 1) throw new Error("ack unavailable");
          });
        }
        return {
          subscriptionId: `subscription-${index}`,
          acknowledge: record.acknowledge,
          unsubscribe: record.unsubscribe,
        };
      },
    });

    await harness.controller.start();
    harness.emit(0, { type: "change", cursor: cursor(0), event: event("zero") });
    await flush();
    harness.emit(0, { type: "change", cursor: cursor(1), event: event("one") });
    await flush();

    expect(harness.records).toHaveLength(2);
    expect(harness.records[0]?.unsubscribe).toHaveBeenCalledTimes(1);
    expect(harness.records[1]?.input).toEqual({ cursor: cursor(0) });
    expect(harness.records[1]?.acknowledge).not.toHaveBeenCalled();

    harness.emit(1, { type: "change", cursor: cursor(1), event: event("one") });
    await flush();
    harness.emit(1, { type: "change", cursor: cursor(2), event: event("two") });
    await flush();

    expect(harness.taskViewSync.reconcileExternalEvent).toHaveBeenCalledTimes(3);
    expect(harness.records[1]?.acknowledge.mock.calls).toEqual([[cursor(1)], [cursor(2)]]);
  });

  test("a recovery subscription failure remains degraded without a second attempt", async () => {
    const recoveryFailure = new Error("recovery unavailable");
    const applicationFailure = new Error("application failed");
    const harness = createHarness({
      onSubscribe: async (record, index) => {
        if (index === 1) throw recoveryFailure;
        return {
          subscriptionId: "initial",
          acknowledge: record.acknowledge,
          unsubscribe: record.unsubscribe,
        };
      },
      taskViewSync: {
        reconcileExternalEvent: async () => {
          throw applicationFailure;
        },
      },
    });

    await harness.controller.start();
    harness.emit(0, { type: "change", cursor: cursor(0), event: event("failed") });
    await flush();
    await flush();

    expect(harness.transport.subscribeTaskStream).toHaveBeenCalledTimes(2);
    expect(harness.records[0]?.unsubscribe).toHaveBeenCalledTimes(1);
    expect(harness.onDegraded).toHaveBeenCalledTimes(1);
    expect(harness.onDegraded).toHaveBeenCalledWith(applicationFailure);
  });

  test("rejects an initial subscription failure and lets stop complete", async () => {
    const subscribeFailure = new Error("stream unavailable");
    const harness = createHarness({
      onSubscribe: async () => {
        throw subscribeFailure;
      },
    });

    const firstStart = harness.controller.start();
    const secondStart = harness.controller.start();

    expect(secondStart).toBe(firstStart);
    await expect(firstStart).rejects.toBe(subscribeFailure);
    await expect(harness.controller.start()).rejects.toBe(subscribeFailure);
    await expect(harness.controller.stop()).resolves.toBeUndefined();
  });

  test("recovers one terminal stream failure from the last acknowledged cursor", async () => {
    const terminalFailure = new Error("stream ended");
    const secondTerminalFailure = new Error("stream ended again");
    const harness = createHarness();

    await harness.controller.start();
    harness.emit(0, { type: "change", cursor: cursor(0), event: event("zero") });
    await flush();
    harness.failTerminally(0, terminalFailure);
    await flush();

    expect(harness.records).toHaveLength(2);
    expect(harness.records[1]?.input).toEqual({ cursor: cursor(0) });
    expect(harness.records[0]?.unsubscribe).toHaveBeenCalledTimes(1);

    harness.failTerminally(1, secondTerminalFailure);
    await flush();

    expect(harness.records).toHaveLength(2);
    expect(harness.records[1]?.unsubscribe).toHaveBeenCalledTimes(1);
  });

  test("terminal recovery completes a queued live refresh before acknowledging its replay", async () => {
    const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    createTestClientConnection({ queryClient });
    const firstRefresh = deferred<void>();
    const firstRefreshStarted = deferred<void>();
    const secondRefresh = deferred<void>();
    const readPort = {
      agentSessionsListForTasks: async (_workspace: WorkspaceRef, taskIds: string[]) =>
        taskIds.map((taskId) => ({ taskId, agentSessions: [agentSessionRecordFixture(taskId)] })),
      taskIdsList: async () => [],
    };
    const refreshLiveSessions = mock(async ({ workspaceId }: WorkspaceRef) => {
      if (workspaceId === "workspace-a") {
        firstRefreshStarted.resolve();
        await firstRefresh.promise;
      } else {
        await secondRefresh.promise;
      }
    });
    const harness = createHarness({
      agentSessionViewSync: createSessionSync(queryClient, readPort, { refreshLiveSessions }),
      getOpenWorkspaces: () => [
        workspaceRefFixture("workspace-a"),
        workspaceRefFixture("workspace-b"),
      ],
    });
    const stops = (
      [
        [workspaceRefFixture("workspace-a"), "task-a"],
        [workspaceRefFixture("workspace-b"), "task-b"],
      ] as const
    ).map(([workspace, taskId]) => {
      queryClient.setQueryData(agentSessionQueryKeys.list(workspace, taskId), []);
      return new QueryObserver(
        queryClient,
        agentSessionListQueryOptions(workspace, taskId, readPort),
      ).subscribe(() => {});
    });
    try {
      await harness.controller.start();
      harness.emit(0, { type: "change", cursor: cursor(0), event: event("unobserved") });
      await flush();
      expect(harness.records[0]?.acknowledge).toHaveBeenCalledWith(cursor(0));

      const changes: TaskStreamFrame[] = [
        { type: "change", cursor: cursor(1), event: event("task-a", "workspace-a") },
        { type: "change", cursor: cursor(2), event: event("task-b", "workspace-b") },
      ];
      for (const change of changes) harness.emit(0, change);
      await firstRefreshStarted.promise;
      harness.failTerminally(0, new Error("stream ended"));
      await flush();
      expect(harness.records[1]?.input).toEqual({ cursor: cursor(0) });

      for (const change of changes) harness.emit(1, change);
      await flush();
      expect(refreshLiveSessions.mock.calls).toEqual([[workspaceRefFixture("workspace-a")]]);
      expect(harness.records[1]?.acknowledge).not.toHaveBeenCalled();

      firstRefresh.resolve();
      await flush();
      expect(refreshLiveSessions.mock.calls).toEqual([
        [workspaceRefFixture("workspace-a")],
        [workspaceRefFixture("workspace-b")],
      ]);
      expect(harness.records[1]?.acknowledge).not.toHaveBeenCalled();

      secondRefresh.resolve();
      await flush();
      expect(harness.records[1]?.acknowledge.mock.calls).toEqual([[cursor(2)]]);
    } finally {
      firstRefresh.resolve();
      secondRefresh.resolve();
      await harness.controller.stop();
      for (const stop of stops) stop();
      queryClient.clear();
    }
  });

  test("keeps a terminal recovery acquisition failure in the degraded episode", async () => {
    const terminalFailure = new Error("stream ended");
    const recoveryFailure = new Error("replacement unavailable");
    const harness = createHarness({
      onSubscribe: async (record, index) => {
        if (index === 1) throw recoveryFailure;
        return {
          subscriptionId: "initial",
          acknowledge: record.acknowledge,
          unsubscribe: record.unsubscribe,
        };
      },
    });

    await harness.controller.start();
    harness.emit(0, { type: "change", cursor: cursor(0), event: event("zero") });
    await flush();
    harness.failTerminally(0, terminalFailure);
    await flush();
    await flush();

    expect(harness.transport.subscribeTaskStream).toHaveBeenCalledTimes(2);
    expect(harness.records[0]?.unsubscribe).toHaveBeenCalledTimes(1);
    expect(harness.onDegraded).toHaveBeenCalledWith(terminalFailure);
  });

  test("drains a replay delivered before the replacement terminal subscription resolves", async () => {
    const harness = createHarness({
      onSubscribe: async (record, index) => {
        if (index === 1) {
          record.listener({ type: "change", cursor: cursor(1), event: event("replayed") });
        }
        return {
          subscriptionId: `subscription-${index}`,
          acknowledge: record.acknowledge,
          unsubscribe: record.unsubscribe,
        };
      },
    });

    await harness.controller.start();
    harness.emit(0, { type: "change", cursor: cursor(0), event: event("zero") });
    await flush();
    harness.failTerminally(0, new Error("stream ended"));
    await flush();

    expect(harness.taskViewSync.reconcileExternalEvent).toHaveBeenCalledTimes(2);
    expect(harness.records[1]?.acknowledge).toHaveBeenCalledWith(cursor(1));
  });

  test("ignores terminal failures from an obsolete subscription", async () => {
    const harness = createHarness();

    await harness.controller.start();
    harness.emit(0, { type: "change", cursor: cursor(0), event: event("zero") });
    await flush();
    harness.failTerminally(0, new Error("stream ended"));
    await flush();
    harness.failTerminally(0, new Error("obsolete stream ended"));
    await flush();

    expect(harness.records).toHaveLength(2);
    expect(harness.records[1]?.input).toEqual({ cursor: cursor(0) });
  });

  test("does not acknowledge a snapshot until its refresh completes", async () => {
    const snapshotRefresh = deferred<void>();
    const harness = createHarness({
      taskViewSync: {
        reconcileStreamSnapshot: async () => {
          await snapshotRefresh.promise;
          return snapshotOf([]);
        },
      },
    });

    await harness.controller.start();
    harness.emit(0, { type: "snapshot_required", cursor: cursor(7), reason: "buffer_gap" });
    await flush();

    expect(harness.records[0]?.acknowledge).not.toHaveBeenCalled();
    snapshotRefresh.resolve();
    await flush();

    expect(harness.records[0]?.acknowledge).toHaveBeenCalledWith(cursor(7));
  });

  test("a recovery snapshot application failure closes the recovery stream without looping", async () => {
    const snapshotFailure = new Error("snapshot failed");
    const changeFailure = new Error("change failed");
    let changeApplications = 0;
    const harness = createHarness({
      taskViewSync: {
        reconcileExternalEvent: async () => {
          changeApplications += 1;
          if (changeApplications === 1) throw changeFailure;
        },
        reconcileStreamSnapshot: async () => {
          throw snapshotFailure;
        },
      },
    });

    await harness.controller.start();
    harness.emit(0, { type: "change", cursor: cursor(0), event: event("failed") });
    await flush();
    harness.emit(1, { type: "snapshot_required", cursor: cursor(7), reason: "buffer_gap" });
    await flush();
    await flush();

    expect(harness.transport.subscribeTaskStream).toHaveBeenCalledTimes(2);
    expect(harness.records[1]?.unsubscribe).toHaveBeenCalledTimes(1);
    expect(harness.onDegraded).toHaveBeenCalledWith(changeFailure);
    expect(harness.onSnapshotFinished).toHaveBeenCalledWith(workspaceRefFixture(), false);
  });

  test.each(["acquisition", "acknowledgement-success", "acknowledgement-failure"] as const)(
    "concurrent starts share acquisition and stop waits for teardown during %s",
    async (pending) => {
      const acquired = deferred<void>();
      const acknowledgement = deferred<void>();
      const teardown = deferred<void>();
      const harness = createHarness({
        onSubscribe: async (record) => {
          record.acknowledge.mockImplementation(async () => acknowledgement.promise);
          record.unsubscribe.mockImplementation(async () => teardown.promise);
          await acquired.promise;
          return {
            subscriptionId: "pending",
            acknowledge: record.acknowledge,
            unsubscribe: record.unsubscribe,
          };
        },
      });
      const firstStart = harness.controller.start();
      const secondStart = harness.controller.start();
      let stop: Promise<void> | undefined;
      try {
        if (pending !== "acquisition") {
          acquired.resolve();
          await firstStart;
          harness.emit(0, { type: "change", cursor: cursor(0), event: event("first") });
          await flush();
          harness.emit(0, { type: "change", cursor: cursor(1), event: event("second") });
          await flush();
          expect(harness.records[0]?.acknowledge.mock.calls).toEqual([[cursor(0)]]);
          expect(harness.taskViewSync.reconcileExternalEvent).toHaveBeenCalledTimes(2);
        }
        stop = harness.controller.stop();
        expect(harness.controller.stop()).toBe(stop);
        let stopped = false;
        void stop.then(() => {
          stopped = true;
        });
        acquired.resolve();
        await flush();

        expect(firstStart).toBe(secondStart);
        expect(harness.transport.subscribeTaskStream).toHaveBeenCalledTimes(1);
        expect(harness.records[0]?.unsubscribe).toHaveBeenCalledTimes(1);
        expect(stopped).toBe(false);

        teardown.resolve();
        await flush();
        expect(stopped).toBe(true);
        if (pending !== "acquisition") {
          harness.emit(0, { type: "change", cursor: cursor(2), event: event("stopped") });
          harness.emit(0, { type: "snapshot_required", cursor: cursor(9), reason: "buffer_gap" });
          harness.failTerminally(0, new Error("obsolete stream ended"));
          if (pending === "acknowledgement-failure")
            acknowledgement.reject(new Error("obsolete acknowledgement failed"));
          else acknowledgement.resolve();
          await flush();

          expect(harness.records[0]?.acknowledge.mock.calls).toEqual([[cursor(0)]]);
          expect(harness.taskViewSync.reconcileExternalEvent).toHaveBeenCalledTimes(2);
          expect(harness.taskViewSync.reconcileStreamSnapshot).not.toHaveBeenCalled();
          expect(harness.transport.subscribeTaskStream).toHaveBeenCalledTimes(1);
          expect(harness.records[0]?.unsubscribe).toHaveBeenCalledTimes(1);
          expect(harness.onDegraded).not.toHaveBeenCalled();
        }
      } finally {
        acquired.resolve();
        acknowledgement.resolve();
        teardown.resolve();
        await Promise.all([firstStart, secondStart, stop ?? harness.controller.stop()]);
      }
    },
  );

  test("ignores frames delivered by the closed subscription", async () => {
    const harness = createHarness({
      taskViewSync: {
        reconcileExternalEvent: async () => {
          throw new Error("application failed");
        },
      },
    });

    await harness.controller.start();
    harness.emit(0, { type: "change", cursor: cursor(0), event: event("failed") });
    await flush();
    expect(harness.records).toHaveLength(2);

    harness.emit(0, { type: "snapshot_required", cursor: cursor(99), reason: "buffer_gap" });
    await flush();

    expect(harness.taskViewSync.reconcileStreamSnapshot).not.toHaveBeenCalled();
    expect(harness.transport.subscribeTaskStream).toHaveBeenCalledTimes(2);
  });
});
