import { runnerQueryKeys } from "../../queries/runners";
import {
  observeStartupPreparation,
  adoptStartupPreparedHandoff,
  isStartupPreparedHandoffCurrent,
} from "../../sessions/startup/startup-prepared-handoff";
import "../../test-support/dom-environment";
import { expect, mock, test } from "bun:test";
import type { AgentSessionLiveEnvelope } from "@openducktor/contracts";
import type { AgentSessionHistoryMessage } from "@openducktor/core";
import { QueryClient, useQuery } from "@tanstack/react-query";
import { type PropsWithChildren, useSyncExternalStore, act } from "react";
import { flushSync } from "react-dom";
import type { ClientConnection } from "../../connection/client-connection";
import { ClientConnectionProvider } from "../../connection/client-connection-react";
import { createOpenCodeAgentEngineTestAdapter } from "../../sessions/agent-orchestrator/handlers/opencode-agent-engine.test-support";
import { useSelectedSessionHistoryLoad } from "../../sessions/agent-orchestrator/history/use-selected-session-history-load";
import { deriveLoadedAgentSessionTranscriptState } from "../../sessions/agent-orchestrator/transcript/session-transcript-state";
import { repoTaskDataQueryOptions } from "../../queries/tasks";
import { useSessionBackgroundTasks } from "../../sessions/background-tasks/use-session-background-tasks";
import {
  useAgentSessionReadModelStateContext,
  useAgentSessionsContext,
} from "../../sessions/session-contexts";
import { AgentRuntimeTestAdapter } from "../../test-support/agent-runtime-test-adapter";
import {
  createLiveSessionStreams,
  createLiveSnapshotEnvelope,
} from "../../test-support/agent-session-live-fixture";
import { createHookHarness } from "../../test-support/react-hook-harness";
import { createSettingsSnapshotFixture } from "../../test-support/shared-test-fixtures";
import {
  createTestClientConnection,
  createTestHostConnection,
} from "../../test-support/test-client-connection";
import {
  TaskControlContext,
  TaskSnapshotContext,
  WorkspaceScopeContext,
  type WorkspaceScopeContextValue,
} from "../app-state-contexts";
import { AgentStudioStateProvider, AgentStudioWorkspaceScope } from "./agent-studio-state-provider";
import { WorkspaceActivityProvider } from "./workspace-activity-provider";
import {
  TEST_RUNNER_ID,
  testRunnersList,
  testTwoRunnerWorkspace,
  seedTestRunner,
} from "../../test-support/runner-fixture";
import {
  live,
  record,
  workspaceA,
  workspaceB,
} from "../../test-support/two-workspace-sessions-fixture";

const createEngine = () => ({
  ...createOpenCodeAgentEngineTestAdapter(new AgentRuntimeTestAdapter()),
  loadSessionHistory: mock(async (): Promise<AgentSessionHistoryMessage[]> => [
    {
      messageId: "history-1",
      role: "assistant",
      text: "History",
      parts: [],
      timestamp: new Date(1000).toISOString(),
    },
  ]),
});

// The providers read only the workspace scope, so these tests supply no workspace administration.
const createProviders = (
  connection: ClientConnection,
  readScope: () => WorkspaceScopeContextValue,
) => {
  const engine = createEngine();
  return ({ children }: PropsWithChildren) => (
    <ClientConnectionProvider connection={connection}>
      <WorkspaceScopeContext.Provider value={readScope()}>
        <TaskSnapshotContext.Provider value={{ tasks: [], isLoadingTasks: false }}>
          <TaskControlContext.Provider
            value={{
              refreshTaskData: async () => {},
              loadWorkspaceTasks: async () => {},
              refreshTasksWithOptions: async () => {},
              clearTaskData: () => {},
            }}
          >
            <WorkspaceActivityProvider>
              <AgentStudioStateProvider agentEngine={engine}>{children}</AgentStudioStateProvider>
            </WorkspaceActivityProvider>
          </TaskControlContext.Provider>
        </TaskSnapshotContext.Provider>
      </WorkspaceScopeContext.Provider>
    </ClientConnectionProvider>
  );
};

/** The connection of two workspaces with one live session each. */
const createTwoWorkspaceConnection = () => {
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false, refetchOnWindowFocus: false } },
  });
  seedTestRunner(client);
  const streams = createLiveSessionStreams();
  const connection = createTestClientConnection({
    queryClient: client,
    host: createTestHostConnection({
      observeAgentSessionLive: async (scope, listener) => {
        const stop = streams.observe(scope, listener);
        listener(
          createLiveSnapshotEnvelope({
            runnerId: scope.runnerId,
            workspaceId: scope.workspaceId,
            sequence: 1,
            sessions: [live(`/${scope.workspaceId}`)],
          }),
        );
        return stop;
      },
      client: {
        tasksList: async () => [],
        workspaceSessionListActive: async (id) => [record(`/${id}`)],
        agentSessionLiveAttach: async ({ runnerId, workspaceId }) =>
          createLiveSnapshotEnvelope({
            runnerId,
            workspaceId,
            sequence: 1,
            sessions: [live(`/${workspaceId}`)],
          }),
        workspaceGetSettingsSnapshot: async () => createSettingsSnapshotFixture(),
      },
    }),
  });
  return { client, connection, streams };
};

const createHarness = () => {
  const { client, connection, streams } = createTwoWorkspaceConnection();
  let scope: WorkspaceScopeContextValue = {
    workspaces: [workspaceA, workspaceB],
    activeWorkspace: workspaceA,
  };
  const wrapper = createProviders(connection, () => scope);
  const harness = createHookHarness(
    () => {
      const store = useAgentSessionsContext();
      const identity = live(scope.activeWorkspace!.checkouts[0]!.checkout!.repoPath).ref;
      const session = useSyncExternalStore(store.subscribe, () =>
        store.getSessionSnapshot(identity),
      );
      useSelectedSessionHistoryLoad({ session, runtimeReadinessState: "ready" });
      return { session };
    },
    undefined,
    { wrapper, reactStrictMode: true },
  );
  return {
    ...harness,
    client,
    streams,
    select: async (next: typeof workspaceA) => {
      scope = { ...scope, activeWorkspace: next };
      await harness.update(undefined);
    },
    dispose: async () => {
      await harness.unmount();
      await connection.dispose();
    },
  };
};

test("strict mode releases replaced observations and keeps workspace controllers alive on selection", async () => {
  const state = createHarness();
  try {
    await state.mount();
    await state.waitFor(({ session }) => session?.historyLoadState === "loaded");
    const active = new Set(state.streams.active);
    expect([...active].map((stream) => stream.workspaceId).sort()).toEqual(["a", "b"]);
    await state.select(workspaceB);
    await state.waitFor(({ session }) => session?.historyLoadState === "loaded");
    await state.select(workspaceA);
    expect(state.streams.active).toEqual(active);
  } finally {
    await state.dispose();
  }
  expect(state.streams.active.size).toBe(0);
});

test("a runner that reconnects keeps the transcripts of the other runners on screen", async () => {
  const { list, remote, checkouts } = testTwoRunnerWorkspace();
  const workspace = { ...workspaceA, checkouts: [workspaceA.checkouts[0]!, checkouts[1]!] };
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  client.setQueryData(runnerQueryKeys.list, list);
  const local = { runnerId: TEST_RUNNER_ID, workspaceId: "a" };
  const running = { ...live("/a"), activity: "running" as const };
  const streams = createLiveSessionStreams();
  const snapshotOf = ({ runnerId }: { runnerId: string }) =>
    createLiveSnapshotEnvelope({
      runnerId,
      workspaceId: "a",
      sequence: 1,
      sessions: runnerId === TEST_RUNNER_ID ? [running] : [],
    });
  const connection = createTestClientConnection({
    queryClient: client,
    host: createTestHostConnection({
      observeAgentSessionLive: async (scope, listener) => {
        const stop = await streams.observe(scope, listener);
        listener({ ...snapshotOf(scope), isConnectionSnapshot: true });
        return stop;
      },
      client: {
        tasksList: async () => [],
        workspaceSessionListActive: async () => [record("/a")],
        agentSessionLiveAttach: async (scope) => snapshotOf(scope),
        workspaceGetSettingsSnapshot: async () => createSettingsSnapshotFixture(),
      },
    }),
  });
  const scope: WorkspaceScopeContextValue = { workspaces: [workspace], activeWorkspace: workspace };
  const transcripts: string[] = [];
  const state = createHookHarness(
    () => {
      const store = useAgentSessionsContext();
      const session = useSyncExternalStore(store.subscribe, () =>
        store.getSessionSnapshot(running.ref),
      );
      useSelectedSessionHistoryLoad({ session, runtimeReadinessState: "ready" });
      if (session)
        transcripts.push(
          deriveLoadedAgentSessionTranscriptState({ session, runtimeReadinessState: "ready" }).kind,
        );
      return { session };
    },
    undefined,
    { wrapper: createProviders(connection, () => scope) },
  );
  const setRemote = (revision: number, row: Partial<typeof remote>) =>
    state.run(async () => {
      client.setQueryData(runnerQueryKeys.list, {
        ...list,
        revision,
        runners: [list.runners[0]!, { ...remote, ...row }],
      });
      await new Promise((resolve) => setTimeout(resolve, 0));
    });
  try {
    await state.mount();
    await state.waitFor(({ session }) => session?.historyLoadState === "loaded");
    const localStream = streams.current(local)!;
    transcripts.length = 0;

    const remoteStream = streams.current({ ...local, runnerId: remote.runnerId })!;
    await setRemote(1, { status: "offline", instanceId: null });
    await setRemote(2, { instanceId: "restarted" });
    await state.waitFor(() => !!streams.current({ ...local, runnerId: remote.runnerId }));
    expect(streams.active.has(remoteStream)).toBe(false);
    // The host pushes this snapshot when the session list of a task changes.
    await state.run(() => localStream.emit({ ...snapshotOf(local), sequence: 2 }));

    expect(streams.current(local)).toBe(localStream);
    expect(new Set(transcripts)).toEqual(new Set(["visible"]));
    expect(state.getLatest().session?.historyLoadState).toBe("loaded");
  } finally {
    await state.unmount();
    await connection.dispose();
  }
});

test("a new runner instance can confirm startup at a lower live sequence without reopening the workspace", async () => {
  const state = createHarness();
  const client = state.client;
  const scope = { runnerId: TEST_RUNNER_ID, workspaceId: "a" };
  try {
    await state.mount();
    await state.waitFor(({ session }) => session?.historyLoadState === "loaded");
    await observeStartupPreparation(client, scope, "earlier");
    const original = state.streams.current(scope)!;
    await act(async () =>
      original.emit({ type: "session_upsert", session: live("/a"), sequence: 42 }),
    );
    const replacement = testRunnersList();
    replacement.runners[0]!.instanceId = "restarted";
    replacement.revision++;
    await act(async () => {
      client.setQueryData(runnerQueryKeys.list, replacement);
    });
    await state.waitFor(
      () => !state.streams.active.has(original) && !!state.streams.current(scope),
    );
    const latest = state.streams.current(scope)!;
    await observeStartupPreparation(client, scope, "after-restart");
    const session = live("/a");
    const prepared = { ref: session.ref, runtimeId: "runtime", liveStateSequence: 2 };
    await act(async () => {
      latest.emit({ type: "session_upsert", session, sequence: 2 });
    });
    await adoptStartupPreparedHandoff(client, {
      context: { startupAttemptId: "after-restart", operationId: "op" },
      hostInstanceId: replacement.hostInstanceId,
      workspaceId: "a",
      revision: 1,
      scope: { kind: "task", taskId: "a-task", role: "build" },
      phase: "completed",
      steps: [],
      ownership: { state: "not_saved" },
      prepared,
    });
    expect(isStartupPreparedHandoffCurrent(client, "after-restart", prepared)).toBe(true);
    expect(isStartupPreparedHandoffCurrent(client, "earlier", prepared)).toBe(false);
  } finally {
    await state.dispose();
  }
});

test.each([
  ["the activity provider first", false, "during"],
  ["the session controller first, with its read still open", true, "after"],
  ["the session controller first, with its read done", true, "during"],
] as const)(
  "a restarted host serves its sessions again when the new runner reaches %s",
  async (_order, controllerFirst, readEnds) => {
    const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    seedTestRunner(client);
    const scope = { runnerId: TEST_RUNNER_ID, workspaceId: "a" };
    const streams = createLiveSessionStreams();
    let tokens = 40;
    let sequence = 40;
    let read = Promise.resolve();
    const current = () =>
      createLiveSnapshotEnvelope({
        ...scope,
        sequence,
        isConnectionSnapshot: true,
        sessions: [{ ...live("/a"), contextUsage: { totalTokens: tokens } }],
      });
    const connection = createTestClientConnection({
      queryClient: client,
      host: createTestHostConnection({
        observeAgentSessionLive: async (input, listener) => {
          const stop = await streams.observe(input, listener);
          listener(current());
          return stop;
        },
        client: {
          tasksList: async () => [],
          workspaceSessionListActive: async () => [record("/a")],
          agentSessionLiveAttach: async () => {
            await read;
            return current();
          },
          workspaceGetSettingsSnapshot: async () => createSettingsSnapshotFixture(),
        },
      }),
    });
    const scopeValue: WorkspaceScopeContextValue = {
      workspaces: [workspaceA],
      activeWorkspace: workspaceA,
    };
    const state = createHookHarness(
      () => {
        const store = useAgentSessionsContext();
        return {
          readModel: useAgentSessionReadModelStateContext(),
          session: useSyncExternalStore(store.subscribe, () =>
            store.getSessionSnapshot(live("/a").ref),
          ),
        };
      },
      undefined,
      { wrapper: createProviders(connection, () => scopeValue) },
    );
    const isCurrent = (totalTokens: number) => {
      const { readModel, session } = state.getLatest();
      return (
        readModel.runnerLoadStates?.get(TEST_RUNNER_ID)?.kind === "ready" &&
        session?.contextUsage?.totalTokens === totalTokens
      );
    };
    try {
      await state.mount();
      await state.waitFor(() => isCurrent(40));
      const earlier = streams.current(scope)!;
      const replacement = testRunnersList();
      replacement.runners[0]!.instanceId = "restarted";
      replacement.revision += 1;
      tokens = 1;
      sequence = 1;
      const openRead = Promise.withResolvers<void>();
      if (readEnds === "after") read = openRead.promise;
      await state.run(async () => {
        client.setQueryData(runnerQueryKeys.list, replacement);
        // TanStack Query notifies its readers in the next task. A controller that renders before
        // that for another reason already reads the new list, so it attaches before the provider.
        if (controllerFirst)
          flushSync(() =>
            earlier.emit({
              type: "fault",
              ...scope,
              ref: live("/a").ref,
              message: "The runtime lost this session.",
            }),
          );
        expect(streams.active.has(earlier)).toBe(true);
        await new Promise((resolve) => setTimeout(resolve, 0));
      });
      await state.waitFor(() => !streams.active.has(earlier) && !!streams.current(scope));
      openRead.resolve();
      await state.waitFor(() => isCurrent(1));
      const latest = streams.current(scope)!;
      await state.run(() =>
        latest.emit({
          type: "session_upsert",
          session: { ...live("/a"), contextUsage: { totalTokens: 2 } },
          sequence: 2,
        }),
      );
      expect(isCurrent(2)).toBe(true);
      expect(streams.active.size).toBe(1);
    } finally {
      await state.unmount();
      await connection.dispose();
    }
  },
);

test("an unresolved live-stream failure wins over a workspace task-list failure", async () => {
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false, refetchOnWindowFocus: false } },
  });
  const background = (sequence: number) =>
    createLiveSnapshotEnvelope({
      runnerId: TEST_RUNNER_ID,
      workspaceId: "a",
      sequence,
      sessions: [
        {
          ...live("/a"),
          activity: "running",
          foregroundTurnActive: false,
          backgroundTasks: [
            { taskId: "shell-1", kind: "command", title: "bun run dev", stop: { allowed: true } },
          ],
        },
      ],
    });
  let emit: (envelope: AgentSessionLiveEnvelope) => void = () => {};
  let taskListFailure: Error | null = null;
  let taskListReads = 0;
  const stopInputs: unknown[] = [];
  const attach = mock(async () => background(1));
  const connection = createTestClientConnection({
    queryClient: client,
    host: createTestHostConnection({
      observeAgentSessionLive: async (_input, listener) => {
        emit = listener;
        listener(background(1));
        return () => {};
      },
      client: {
        tasksList: async () => {
          taskListReads += 1;
          if (taskListFailure) throw taskListFailure;
          return [];
        },
        workspaceSessionListActive: async () => [record("/a")],
        agentSessionLiveAttach: attach,
        workspaceGetSettingsSnapshot: async () => createSettingsSnapshotFixture(),
        agentSessionBackgroundTaskStop: async (input) => {
          stopInputs.push(input);
        },
      },
    }),
  });
  const scope: WorkspaceScopeContextValue = {
    workspaces: [workspaceA],
    activeWorkspace: workspaceA,
  };
  const state = createHookHarness(
    () => ({
      taskListFailed: useQuery(repoTaskDataQueryOptions(workspaceA), client).isError,
      readModel: useAgentSessionReadModelStateContext(),
      bar: useSessionBackgroundTasks({ workspaceId: "a", identity: live("/a").ref }),
    }),
    undefined,
    { wrapper: createProviders(connection, () => scope) },
  );
  const titles = () => state.getLatest().bar?.rows.map((row) => row.title) ?? null;

  try {
    await state.mount();
    await state.waitFor(({ bar }) => bar !== null);
    expect(state.getLatest().readModel.sessionReadModelLoadState.kind).toBe("ready");
    expect(titles()).toEqual(["bun run dev"]);
    const confirmedStop = state.getLatest().bar?.onStop;
    if (!confirmedStop) throw new Error("The bar has a running task.");

    await state.run(() =>
      emit({
        type: "fault",
        runnerId: TEST_RUNNER_ID,
        workspaceId: "a",
        message: "Stream stopped.",
      }),
    );
    await state.waitFor(({ bar }) => bar === null);

    // The task list fails while no new snapshot has confirmed the live state.
    taskListFailure = new Error("task list unavailable");
    await state.run(async () => {
      await client.refetchQueries({ queryKey: repoTaskDataQueryOptions(workspaceA).queryKey });
    });
    await state.waitFor(({ taskListFailed }) => taskListFailed);
    expect(state.getLatest().readModel.sessionReadModelLoadState).toMatchObject({
      kind: "failed",
      source: "live-stream",
      message: "Live-session observation failed: Stream stopped.",
    });
    expect(titles()).toBeNull();
    await state.run(() => confirmedStop("shell-1"));
    expect(stopInputs).toEqual([]);

    // Retry reads the task list again and restarts the live observation. Its fresh snapshot
    // confirms the live state, so the task-list failure shows and the rows return.
    const attaches = attach.mock.calls.length;
    const reads = taskListReads;
    await state.run(({ readModel }) => readModel.reloadSessionReadModel());
    await state.waitFor(
      ({ readModel }) =>
        readModel.sessionReadModelLoadState.kind === "failed" &&
        readModel.sessionReadModelLoadState.source === "task-records",
    );
    expect(attach.mock.calls.length).toBeGreaterThan(attaches);
    expect(taskListReads).toBeGreaterThan(reads);
    expect(state.getLatest().readModel.sessionReadModelLoadState).toMatchObject({
      message: "Failed to load workspace tasks: task list unavailable",
    });
    expect(titles()).toEqual(["bun run dev"]);

    taskListFailure = null;
    await state.run(({ readModel }) => readModel.reloadSessionReadModel());
    await state.waitFor(({ readModel }) => readModel.sessionReadModelLoadState.kind === "ready");
    expect(titles()).toEqual(["bun run dev"]);
  } finally {
    await state.unmount();
    client.clear();
  }
});

test("AgentStudioWorkspaceScope reads another open workspace immediately and stays stable across selection", async () => {
  const { client, connection } = createTwoWorkspaceConnection();
  let scope: WorkspaceScopeContextValue = {
    workspaces: [workspaceA, workspaceB],
    activeWorkspace: workspaceA,
  };
  const outerWrapper = createProviders(connection, () => scope);
  const wrapper = ({ children }: PropsWithChildren) =>
    outerWrapper({
      children: (
        <AgentStudioWorkspaceScope workspaceId={workspaceB.workspaceId}>
          {children}
        </AgentStudioWorkspaceScope>
      ),
    });
  const identityB = live("/b").ref;
  const state = createHookHarness(
    () => {
      const store = useAgentSessionsContext();
      const readModel = useAgentSessionReadModelStateContext();
      const session = useSyncExternalStore(store.subscribe, () =>
        store.getSessionSnapshot(identityB),
      );
      return { store, readModel, session };
    },
    undefined,
    { wrapper },
  );
  try {
    await state.mount();
    // The session shows before its read model is ready.
    await state.waitFor(
      ({ session, readModel }) =>
        session !== null && readModel.sessionReadModelLoadState.kind === "ready",
    );
    const storeBeforeSwitch = state.getLatest().store;
    const readModelBeforeSwitch = state.getLatest().readModel;
    expect(state.getLatest().session?.title).toBe("/b");
    expect(readModelBeforeSwitch.sessionReadModelLoadState).toEqual({
      kind: "ready",
      workspaceId: "b",
    });

    scope = { ...scope, activeWorkspace: workspaceB };
    await state.update(undefined);
    expect(state.getLatest().store).toBe(storeBeforeSwitch);
    expect(state.getLatest().readModel).toBe(readModelBeforeSwitch);
    expect(state.getLatest().session?.title).toBe("/b");
  } finally {
    await state.unmount();
    client.clear();
  }
});
