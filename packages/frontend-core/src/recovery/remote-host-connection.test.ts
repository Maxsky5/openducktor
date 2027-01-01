import {
  TEST_RUNNER_ID,
  testRunnersList,
  testRunnerWorkspace,
} from "../test-support/runner-fixture";
import { savedTestAuthorizationStore } from "../../../host-client/src/remote/test-support/authorization";
import {
  createFakeHostChannel,
  type FakeHostChannel,
} from "../../../host-client/src/remote/test-support/host-channel";
import { afterEach, describe, expect, jest, spyOn, test } from "bun:test";
import {
  REMOTE_BASELINE_CAPABILITIES,
  REMOTE_MAX_REPLY_BYTES,
  REMOTE_PROTOCOL_VERSION,
  REMOTE_SHARED_REPO_FILES_CAPABILITY,
  REMOTE_SESSION_DIRECTORY_CONTEXT_CAPABILITY,
  REMOTE_SIDE_CHATS_CAPABILITY,
  REMOTE_SIDE_CHAT_TITLES_CAPABILITY,
  type AgentSessionLiveEnvelope,
} from "@openducktor/contracts";
import { liveSessionStreamEventName } from "@openducktor/host-client";
import type { RemoteTransport } from "@openducktor/host-client/remote";
import { isCancelledError, QueryObserver } from "@tanstack/react-query";
import { createClientQueryClient } from "../connection/client-query-client";
import {
  createChannelTestTransport,
  testRemoteDescriptor,
} from "../test-support/remote-channel-transport";
import { waitForExpectation } from "../test-support/wait-for-expectation";
import {
  createSettingsSnapshotFixture,
  createTaskCardFixture,
} from "../test-support/shared-test-fixtures";
import { settingsSnapshotQueryOptions } from "../queries/workspace";
import { runtimeCatalogQueryKeys } from "../queries/runtime-catalog";
import { usageReportQueryOptions } from "../queries/usage";
import { createRemoteHostConnection } from "./remote-host-connection";
import { getProductionTaskViewSync } from "../queries/task-view-sync";
import { repoTaskDataQueryOptions, taskQueryKeys } from "../queries/tasks";
import { workflowQueryKeys } from "../queries/workflows";
import { createTaskStreamController } from "../tasks/task-stream-controller";
import { createTestClientConnection } from "../test-support/test-client-connection";
import {
  builtinWorkflowCatalogFixture,
  builtinWorkspaceWorkflowFixture,
} from "../test-support/workflow-fixtures";

/** A transport whose discovery waits until its read stops, or fails at once with `failure`. */
const discoveryTransport = (failure: Error | null): RemoteTransport => ({
  request: (_method, _url, _headers, signal) =>
    new Promise((_resolve, reject) => {
      if (failure) {
        reject(failure);
        return;
      }
      signal.addEventListener("abort", () => reject(signal.reason), { once: true });
    }),
  openSocket: () => Promise.reject(new Error("No socket in this test.")),
});

const connectTo = (transport: RemoteTransport, queryClient = createClientQueryClient()) =>
  createRemoteHostConnection({
    authorizationStore: savedTestAuthorizationStore(),
    clientKind: "mobile",
    endpoint: "https://host.test/remote",
    version: "mobile-release",
    transport,
    queryClient,
  });

let errors: ReturnType<typeof spyOn> | null = null;
afterEach(() => {
  errors?.mockRestore();
  errors = null;
});

describe("createRemoteHostConnection", () => {
  test("logs no failure when its owner disconnects during the first connection", async () => {
    errors = spyOn(console, "error").mockImplementation(() => {});
    const connection = connectTo(discoveryTransport(null));
    expect(connection.remote.readState().status).toBe("connecting");
    await connection.remote.disconnect();
    await Promise.resolve();
    expect(connection.remote.readState().status).toBe("idle");
    expect(errors).not.toHaveBeenCalled();
  });

  test("logs a real failure of the first connection", async () => {
    errors = spyOn(console, "error").mockImplementation(() => {});
    const connection = connectTo(discoveryTransport(new Error("The network is down.")));
    await waitForExpectation(() =>
      expect(errors).toHaveBeenCalledWith("Remote host connection failed", expect.anything()),
    );
    await connection.remote.disconnect();
  });
});

test.each([
  ["snapshot", "tasks_list"],
  ["snapshot", "workspace_workflow_get"],
  ["workspace load", "tasks_list"],
  ["workspace load", "workflow_catalog_get"],
])("a task snapshot recovers after a %s loses the reply to %s", async (source, interrupted) => {
  const workspace = { workspaceId: "workspace-1" };
  let lists = 0;
  let held = false;
  const channel = createFakeHostChannel({
    initialTaskFrames: (cursor) => [{ type: "snapshot_required", cursor, reason: "buffer_gap" }],
    invoke(command) {
      if (command === "tasks_list") lists++;
      if (command === interrupted && !held) {
        held = true;
        return "none";
      }
      if (command === "workflow_catalog_get") return { result: builtinWorkflowCatalogFixture };
      if (command === "workspace_workflow_get") return { result: builtinWorkspaceWorkflowFixture };
      if (command === "tasks_list") return { result: [] };
      throw new Error(`Unexpected command ${command}`);
    },
  });
  const queryClient = createClientQueryClient();
  const host = connectTo(createChannelTestTransport({ channel }).transport, queryClient);
  const connection = createTestClientConnection({ host, queryClient });
  const taskViewSync = getProductionTaskViewSync(queryClient);
  let stopWatching: (() => void) | undefined;
  const failures: unknown[] = [];
  const controller = createTaskStreamController({
    transport: host,
    taskViewSync,
    agentSessionViewSync: {
      cancelReads: () => {},
      releaseWorkspace: async () => {},
      reconcileStreamSnapshot: async () => new Map(),
      admitExternalEvent: async () => ({ workspace, changedTaskIds: [] }),
      completeExternalEvents: async () => {},
    },
    getOpenWorkspaces: () => [workspace],
    onDegraded: (cause) => failures.push(cause),
    onWorkspaceFailures: (errors) => failures.push(errors),
  });
  try {
    await host.remote.connect();
    if (source === "snapshot") await controller.start();
    else
      void taskViewSync.loadWorkspace(workspace).catch((cause) => {
        if (!isCancelledError(cause)) failures.push(cause);
      });
    // The catalog can still be in flight when the workspace loses its connection.
    await waitForExpectation(() => {
      expect(held).toBe(true);
      if (interrupted !== "workflow_catalog_get")
        expect(queryClient.getQueryState(workflowQueryKeys.catalog)?.status).toBe("success");
    });
    host.remote.setActive(false);
    if (source === "workspace load") await controller.start();
    // An open board keeps an active observer throughout recovery.
    stopWatching = new QueryObserver(queryClient, repoTaskDataQueryOptions(workspace)).subscribe(
      () => {},
    );
    host.remote.setActive(true);
    await waitForExpectation(() => expect(host.remote.readState().status).toBe("connected"), 500);
    expect(queryClient.getQueryData(taskQueryKeys.repoData(workspace))).toEqual({ tasks: [] });
    expect(lists).toBe(2);
    const recoveryReads = (command: string) =>
      channel.sockets[1]?.requests.filter(
        (request) => request.method === "invoke" && request.command === command,
      );
    expect(recoveryReads("workflow_catalog_get")).toHaveLength(1);
    expect(recoveryReads("workspace_workflow_get")).toHaveLength(1);
    expect(failures).toEqual([]);
  } finally {
    stopWatching?.();
    await controller.stop();
    await host.remote.disconnect();
    await connection.dispose();
  }
});

test.each(["cached", "invalidated", "new host"])(
  "mobile waits only for runtime catalogs that need a baseline (%s)",
  async (scenario) => {
    let instance = "one";
    const client = createClientQueryClient();
    const host = connectTo(
      createChannelTestTransport({
        descriptor: () => testRemoteDescriptor({ hostInstanceId: instance }),
      }).transport,
      client,
    );
    await host.remote.connect();
    const stopRecovery = host.subscribeRecovery(async () => {});
    const key = runtimeCatalogQueryKeys.catalog({
      runnerId: TEST_RUNNER_ID,
      workspaceId: "workspace-1",
      workingDirectory: "/repo",
      runtimeKind: "opencode",
    });
    const refresh = Promise.withResolvers<string>();
    const replacement = Promise.withResolvers<string>();
    let reads = 0;
    const stop = new QueryObserver(client, {
      queryKey: key,
      initialData: "cached",
      staleTime: Infinity,
      queryFn: () => (++reads === 1 ? refresh.promise : replacement.promise),
    }).subscribe(() => {});
    try {
      await host.remote.retry();
      expect(reads).toBe(1);
      // The first refresh still runs when the phone loses the link again.
      host.remote.setActive(false);
      if (scenario === "invalidated")
        await client.invalidateQueries({ queryKey: key, refetchType: "none" });
      if (scenario === "new host") instance = "two";
      host.remote.setActive(true);
      if (scenario === "cached") {
        await waitForExpectation(() => expect(host.remote.readState().status).toBe("connected"));
        expect(reads).toBe(1);
      } else {
        await waitForExpectation(() => expect(reads).toBe(2));
        expect(host.remote.readState().status).toBe("synchronizing");
      }
      expect(client.getQueryData(key)).toBe("cached");
      refresh.resolve(scenario === "cached" ? "current" : "obsolete");
      replacement.resolve("current");
      await host.remote.connect();
      await waitForExpectation(() => expect(client.getQueryData(key)).toBe("current"));
    } finally {
      refresh.resolve("current");
      replacement.resolve("current");
      stop();
      stopRecovery();
      await host.remote.disconnect();
      client.clear();
    }
  },
);

test("mobile replay checks retention, closed cards and workflow changes before keeping a board", async () => {
  const workspace = { workspaceId: "workspace-1" };
  const cursor = { epoch: crypto.randomUUID(), sequence: 3 };
  const reads: string[] = [];
  let doneVisibleDays = 1;
  const channel = createFakeHostChannel({
    taskBoundary: cursor,
    invoke(command) {
      if (command === "workspace_get_settings_snapshot")
        return { result: createSettingsSnapshotFixture({ kanban: { doneVisibleDays } }) };
      reads.push(command);
      if (command === "workflow_catalog_get") return { result: builtinWorkflowCatalogFixture };
      if (command === "workspace_workflow_get") return { result: builtinWorkspaceWorkflowFixture };
      if (command === "tasks_list") return { result: [] };
      throw new Error(`Unexpected command ${command}`);
    },
  });
  const queryClient = createClientQueryClient();
  const host = connectTo(
    createChannelTestTransport({
      channel,
      descriptor: () =>
        testRemoteDescriptor({ hostInstanceId: builtinWorkflowCatalogFixture.hostInstanceId }),
    }).transport,
    queryClient,
  );
  const connection = createTestClientConnection({ host, queryClient });
  const board = repoTaskDataQueryOptions(workspace);
  const settings = settingsSnapshotQueryOptions();
  let stopSettings: (() => void) | undefined;
  let stop: (() => void) | undefined;
  try {
    await host.remote.connect();
    const lease = await host.subscribeTaskStream(
      { cursor },
      () => {},
      () => {},
    );
    await queryClient.fetchQuery(settings);
    stopSettings = new QueryObserver(queryClient, settings).subscribe(() => {});
    await queryClient.fetchQuery(board);
    stop = new QueryObserver(queryClient, board).subscribe(() => {});
    reads.length = 0;
    const runtime = Promise.withResolvers<void>();
    const listening = await host.subscribeRuntimeChanges((event) => {
      if ("__openducktorConnectionControl" in event && event.kind === "reconnected")
        return runtime.promise;
    });
    host.remote.setActive(false);
    await queryClient.invalidateQueries({ queryKey: settings.queryKey, refetchType: "none" });
    host.remote.setActive(true);
    await waitForExpectation(() =>
      expect(
        channel.sockets[1]?.requests.some((request) => request.method === "task_events.subscribe"),
      ).toBe(true),
    );
    expect(host.remote.readState().status).toBe("synchronizing");
    runtime.resolve();
    await host.remote.connect();
    listening();
    expect(reads).toEqual([]);

    host.remote.setActive(false);
    doneVisibleDays = 7;
    host.remote.setActive(true);
    await host.remote.connect();
    expect(reads.splice(0).sort()).toEqual(["tasks_list", "workspace_workflow_get"]);

    host.remote.setActive(false);
    const stopReplay = await host.subscribeRuntimeChanges((event) => {
      if ("__openducktorConnectionControl" in event && event.kind === "reconnected")
        queryClient.setQueryData(board.queryKey, {
          tasks: [createTaskCardFixture({ status: "closed" })],
        });
    });
    host.remote.setActive(true);
    await host.remote.connect();
    stopReplay();
    expect(reads.splice(0).sort()).toEqual(["tasks_list", "workspace_workflow_get"]);
    expect(queryClient.getQueryData(board.queryKey)).toEqual({ tasks: [] });

    host.remote.setActive(false);
    channel.emit({
      channel: "openducktor://workflow-library-changed",
      payload: { scope: "commit" },
    });
    host.remote.setActive(true);
    await host.remote.connect();
    expect(reads.sort()).toEqual(["tasks_list", "workflow_catalog_get", "workspace_workflow_get"]);
    await lease.unsubscribe();
  } finally {
    stopSettings?.();
    stop?.();
    await host.remote.disconnect();
    await connection.dispose();
  }
});

const reconnectAfterChannelClose = async (
  channel: FakeHostChannel,
  connection: ReturnType<typeof createRemoteHostConnection>,
) => {
  await waitForExpectation(() => expect(connection.remote.readState().status).toBe("connected"));
  jest.useFakeTimers();
  try {
    channel.closeAll();
    // Deliver the fake socket's close event before advancing its reconnect deadline.
    jest.advanceTimersToNextTimer();
    jest.advanceTimersByTime(124);
    expect(connection.remote.readState().status).toBe("disconnected");
    expect(channel.sockets).toHaveLength(1);
    jest.advanceTimersByTime(126);
    expect(connection.remote.readState().status).toBe("connecting");
  } finally {
    jest.useRealTimers();
  }
  await waitForExpectation(() => {
    expect(channel.sockets).toHaveLength(2);
    expect(connection.remote.readState().status).toBe("connected");
  });
};

describe("live sessions across a reconnect", () => {
  const transcriptEvent = (messageId: string, sequence: number): AgentSessionLiveEnvelope => ({
    type: "transcript_event",
    sequence,
    event: {
      type: "assistant_message",
      externalSessionId: "thread",
      messageId,
      message: messageId,
      timestamp: "2026-10-24T08:00:00.000Z",
      sessionRef: {
        runnerId: TEST_RUNNER_ID,
        workspaceId: "workspace-1",
        runtimeKind: "codex",
        workingDirectory: "/repo",
        externalSessionId: "thread",
      },
    },
  });
  const liveScope = testRunnerWorkspace("workspace-1");
  const liveEnvelope = (envelope: AgentSessionLiveEnvelope) =>
    ({ channel: "openducktor://agent-session-live-event", payload: envelope }) as const;
  /** A host whose channel drops once. The second channel replays its missed events with `gaps`. */
  const scriptedHost = (gaps: string[], offlineRunnerId?: string) => {
    let attaches = 0;
    let runnerReturned = false;
    const channel = createFakeHostChannel({
      invoke: (command, args) => {
        if (command !== "agent_session_live_attach") return { result: null };
        const runnerId = String(args.runnerId);
        attaches += 1;
        if (attaches > 2 && offlineRunnerId === runnerId && !runnerReturned)
          return {
            error: {
              kind: "host",
              response: {
                error: "Offline",
                failure: {
                  kind: "runner",
                  runnerFailure: {
                    runnerId,
                    kind: "runner_offline",
                    message: "Offline",
                    nextAction: "Reconnect this runner.",
                  },
                },
              },
            },
          };
        return {
          result: {
            type: "snapshot",
            ...liveScope,
            runnerId,
            sessions: [],
            messageQueues: [],
            sequence: attaches,
          },
        };
      },
      answer: (request, socket) => {
        if (request.method !== "events.open" || request.cursor === null) return undefined;
        // The reconnect replays the missed event and reports `gaps`.
        socket.send(
          {
            type: "host_event",
            id: request.cursor.hostEventId + 1,
            name: liveSessionStreamEventName(liveScope),
          },
          JSON.stringify(liveEnvelope(transcriptEvent("missed", 3))),
        );
        socket.send(
          { type: "result", id: request.id },
          JSON.stringify({
            hostEpoch: request.cursor.hostEpoch,
            hostEventId: request.cursor.hostEventId + 1,
            hostChanged: false,
            gaps,
          }),
        );
        socket.send({
          type: "notification",
          frame: {
            type: "attached",
            cursor: { epoch: crypto.randomUUID(), sequence: 0 },
            reason: "new",
            health: [],
          },
        });
        return "none";
      },
    });
    const { transport } = createChannelTestTransport({ channel });
    /** The runner process stays the same while the host restarts, so its instance does too. */
    const returnRunner = () => {
      runnerReturned = true;
      const payload = testRunnersList();
      payload.runners[0]!.runnerId = offlineRunnerId!;
      channel.emit({ channel: "openducktor://runners-changed", payload });
    };
    return { transport, channel, attaches: () => attaches, returnRunner };
  };

  test("recovers another runner while the owner of a missed stream is offline", async () => {
    const missing = { ...liveScope, runnerId: crypto.randomUUID() };
    const host = scriptedHost(
      [liveSessionStreamEventName(liveScope), liveSessionStreamEventName(missing)],
      missing.runnerId,
    );
    const connection = connectTo(host.transport);
    try {
      await connection.waitForAdmission();
      const offline: AgentSessionLiveEnvelope[] = [];
      const active: AgentSessionLiveEnvelope[] = [];
      const stopMissing = await connection.observeAgentSessionLive(missing, (event) =>
        offline.push(event),
      );
      const stopActive = await connection.observeAgentSessionLive(liveScope, (event) =>
        active.push(event),
      );
      await reconnectAfterChannelClose(host.channel, connection);
      expect(connection.remote.readState().status).toBe("connected");
      expect(host.attaches()).toBe(4);
      expect(active.at(-1)).toMatchObject({
        type: "snapshot",
        ...liveScope,
        historyReplayGap: true,
      });
      expect(offline).toHaveLength(1);
      host.returnRunner();
      await waitForExpectation(() => expect(offline).toHaveLength(2));
      expect(offline.at(-1)).toMatchObject({
        type: "snapshot",
        runnerId: missing.runnerId,
        historyReplayGap: true,
      });
      expect(host.attaches()).toBe(5);
      host.returnRunner();
      expect(host.attaches()).toBe(5);
      stopActive();
      stopMissing();
    } finally {
      await connection.remote.disconnect();
    }
  });

  test.each([
    ["a complete replay keeps the state and delivers the missed changes", [], 1],
    [
      "a gap for another repository keeps this live state",
      [liveSessionStreamEventName({ ...liveScope, workspaceId: "other" })],
      1,
    ],
    [
      "a replay gap replaces the state with a new snapshot",
      [liveSessionStreamEventName(liveScope)],
      2,
    ],
  ] as const)("%s", async (_name, gaps, attaches) => {
    const host = scriptedHost([...gaps]);
    const connection = connectTo(host.transport);
    const received: AgentSessionLiveEnvelope[] = [];
    const controls: unknown[] = [];
    try {
      await connection.waitForAdmission();
      const hostEpoch = connection.remote.readState().host?.hostInstanceId;
      expect(hostEpoch).toBeString();
      const stopProgress = await connection.subscribeStartupProgress((event) => {
        controls.push(event);
      });
      const stop = await connection.observeAgentSessionLive(liveScope, (envelope) =>
        received.push(envelope),
      );
      host.channel.emit(
        liveEnvelope(transcriptEvent("before", 2)),
        liveSessionStreamEventName(liveScope),
      );
      await waitForExpectation(() => expect(received).toHaveLength(2));
      await reconnectAfterChannelClose(host.channel, connection);
      host.channel.emit(
        liveEnvelope(transcriptEvent("after", 4)),
        liveSessionStreamEventName(liveScope),
      );
      await waitForExpectation(() => expect(received.at(-1)).toEqual(transcriptEvent("after", 4)));

      expect(controls).toContainEqual({
        __openducktorConnectionControl: true,
        kind: "reconnected",
        missedEvents: gaps.length > 0,
        hostChanged: false,
        missedEventNames: gaps,
      });
      expect(host.attaches()).toBe(attaches);
      expect(received).toEqual(
        attaches === 1
          ? [
              {
                type: "snapshot",
                ...liveScope,
                sessions: [],
                messageQueues: [],
                sequence: 1,
                isConnectionSnapshot: true,
                hostEpoch,
              },
              transcriptEvent("before", 2),
              transcriptEvent("missed", 3),
              transcriptEvent("after", 4),
            ]
          : [
              {
                type: "snapshot",
                ...liveScope,
                sessions: [],
                messageQueues: [],
                sequence: 1,
                isConnectionSnapshot: true,
                hostEpoch,
              },
              transcriptEvent("before", 2),
              {
                type: "snapshot",
                ...liveScope,
                sessions: [],
                messageQueues: [],
                sequence: 2,
                isConnectionSnapshot: true,
                historyReplayGap: true,
                hostEpoch,
              },
              transcriptEvent("after", 4),
            ],
      );
      stopProgress();
      stop();
    } finally {
      await connection.remote.disconnect();
    }
  });
});

describe("an oversized reply during recovery", () => {
  test("fails only its read, and the connection recovers", async () => {
    let reads = 0;
    const host = createChannelTestTransport({
      channel: createFakeHostChannel({
        invoke: (command) => {
          if (command !== "custom_agent_role_list") return { result: null };
          reads += 1;
          if (reads === 1) return { result: [] };
          return { error: { kind: "reply_too_large", limitBytes: REMOTE_MAX_REPLY_BYTES } };
        },
      }),
    });
    const queryClient = createClientQueryClient();
    const connection = connectTo(host.transport, queryClient);
    const stop = new QueryObserver(queryClient, {
      queryKey: ["custom-agent-roles"],
      queryFn: () => connection.client.customAgentRoleList(),
      retry: false,
      staleTime: Infinity,
    }).subscribe(() => {});
    try {
      await connection.waitForAdmission();
      await waitForExpectation(() =>
        expect(queryClient.getQueryState(["custom-agent-roles"])?.status).toBe("success"),
      );

      await connection.remote.retry();

      expect(connection.remote.readState()).toMatchObject({ status: "connected" });
      expect(queryClient.getQueryState(["custom-agent-roles"])).toMatchObject({
        status: "error",
        error: { failure: { code: "consumer_overflow" } },
      });
      expect({ admissions: host.admissions(), reads }).toEqual({ admissions: 2, reads: 2 });
    } finally {
      stop();
      await connection.remote.disconnect();
      queryClient.clear();
    }
  });
});

describe("Usage results across a reconnect", () => {
  test.each([
    ["keeps them for the same host instance", "instance-1", true],
    ["drops them for another host instance", "instance-2", false],
  ] as const)("%s", async (_name, nextInstance, kept) => {
    let instance = "instance-1";
    const { transport, channel } = createChannelTestTransport({
      descriptor: () => testRemoteDescriptor({ hostInstanceId: instance }),
    });
    const queryClient = createClientQueryClient();
    const connection = connectTo(transport, queryClient);
    const key = usageReportQueryOptions({ range: { kind: "all_time" }, runtime: null }).queryKey;
    try {
      await connection.waitForAdmission();
      // SAFETY: The test only checks whether the entry stays; no reader uses its fields.
      queryClient.setQueryData(key, { resultAt: "earlier" } as never);
      instance = nextInstance;
      await reconnectAfterChannelClose(channel, connection);
      expect(queryClient.getQueryData(key) !== undefined).toBe(kept);
    } finally {
      await connection.remote.disconnect();
    }
  });
});

describe("a slow Usage read during a reconnect", () => {
  test("does not hold the connection", async () => {
    const { transport, channel } = createChannelTestTransport();
    const queryClient = createClientQueryClient();
    const connection = connectTo(transport, queryClient);
    const options = usageReportQueryOptions({ range: { kind: "last_30_days" }, runtime: null });
    // SAFETY: The test only needs an open report to read again; no reader uses its fields.
    queryClient.setQueryData(options.queryKey, { resultAt: "earlier" } as never);
    // The read takes as long as a cold read of a large history.
    const observer = new QueryObserver(queryClient, {
      ...options,
      queryFn: () => new Promise<never>(() => {}),
    });
    const stop = observer.subscribe(() => {});
    try {
      await connection.waitForAdmission();
      await reconnectAfterChannelClose(channel, connection);
    } finally {
      stop();
      await connection.remote.disconnect();
    }
  });
});

describe("optional capabilities", () => {
  const admitted = async (capabilities: string[]) => {
    const { transport } = createChannelTestTransport({
      descriptor: () =>
        testRemoteDescriptor({
          protocols: [
            {
              version: REMOTE_PROTOCOL_VERSION,
              capabilities: [...REMOTE_BASELINE_CAPABILITIES, ...capabilities],
            },
          ],
        }),
    });
    const connection = connectTo(transport);
    await connection.waitForAdmission();
    return connection;
  };

  test.each([
    ["shared files", REMOTE_SHARED_REPO_FILES_CAPABILITY, []],
    ["side chat title updates", REMOTE_SIDE_CHAT_TITLES_CAPABILITY, [REMOTE_SIDE_CHATS_CAPABILITY]],
    ["session directory context ranking", REMOTE_SESSION_DIRECTORY_CONTEXT_CAPABILITY, []],
  ])("reports %s only for a host that has it", async (_name, capability, companions) => {
    const older = await admitted(companions);
    const current = await admitted([...companions, capability]);
    try {
      expect(older.hasCapability?.(capability)).toBe(false);
      expect(current.hasCapability?.(capability)).toBe(true);
      for (const companion of companions) {
        expect(older.hasCapability?.(companion)).toBe(true);
        expect(current.hasCapability?.(companion)).toBe(true);
      }
    } finally {
      await older.remote.disconnect();
      await current.remote.disconnect();
    }
  });
});
