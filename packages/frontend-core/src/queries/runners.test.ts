import "../test-support/dom-environment";
import { runnersForDisplay } from "@openducktor/core";
import { HostInvokeError } from "@openducktor/host-client";
import { checksQueryKeys } from "./checks";
import { gitQueryKeys } from "./git";
import { runnerForgetWarning, runnerRegistration } from "./runner-management";
import { agentSessionQueryKeys } from "./agent-sessions";
import { sideChatQueryKeys } from "./side-chats";
import { subagentQueryKeys } from "./subagents";
import { workspaceSessionQueryKeys } from "./workspace-sessions";
import { workspaceSessionRecord } from "../test-support/workspace-session-fixtures";
import { expect, mock, test } from "bun:test";
import type { AgentSessionRecord, RunnersListResult } from "@openducktor/contracts";
import {
  createTestClientConnection,
  createTestHostConnection,
} from "../test-support/test-client-connection";
import {
  testRunnersList,
  TEST_RUNNER_ID,
  testTwoRunnerWorkspace,
} from "../test-support/runner-fixture";
import { createMemoryClientStorage } from "../platform/client-storage";
import { runnerCaption, runnerBlockReason } from "../connection/runner-selection";
import type { RunnerChangeListener } from "../connection/host-connection";
import {
  rememberManualLaunch,
  runnersListQueryOptions,
  useRunnerIdentity,
  useRunnerSelection,
} from "./runners";
import { createRuntimeHookHarness } from "../test-support/runtime-hook-harness";
import { workflowQueryKeys } from "./workflows";
import { settingsSnapshotQueryOptions } from "./workspace";
import { createSettingsSnapshotFixture } from "../test-support/shared-test-fixtures";
import { QueryObserver } from "@tanstack/react-query";
import { waitForExpectation } from "../test-support/wait-for-expectation";
import { taskWorktreeCleanupImpactQueryOptions } from "./task-worktree-cleanup-impact";

const second = "a41b389f-0000-4000-8000-000000000002";
const offline = (runnerId: string) =>
  new HostInvokeError("Offline", {
    kind: "runner",
    runnerFailure: {
      kind: "runner_offline",
      runnerId,
      message: "Runner offline",
      nextAction: "Reconnect runner.",
    },
  });
const setup = () => {
  const list = testRunnersList();
  list.runners.push({
    ...list.runners[0]!,
    runnerId: second,
    displayName: "Second",
    kind: "remote",
    status: "offline",
    instanceId: null,
  });
  const workspace = {
    workspaceId: "repo",
    checkouts: list.runners.map(({ runnerId }) => ({
      runnerId,
      checkout: runnerId === second ? null : { repoPath: "/repo" },
    })),
  };
  return { list, workspace };
};

test("duplicate names identify each runner in choices and offline guidance without changing the registered name", () => {
  const { list } = setup();
  const first = list.runners[0]!;
  expect(runnerCaption(runnersForDisplay(list).runners[0]!)).toBe("This computer · Online");
  list.runners[1]!.displayName = first.displayName;
  const view = runnersForDisplay(list);
  expect(runnerCaption(view.runners[1]!)).toBe("This computer (a41b389f) · Offline");
  expect(runnerBlockReason(view, second)).toContain("Reconnect This computer (a41b389f)");
  expect(view.runners[1]!.registeredName).toBe("This computer");
  expect(list.runners[1]!.displayName).toBe("This computer");
});

test("a late list cannot replace the first subscribed event", async () => {
  const { list } = setup();
  const late = Promise.withResolvers<RunnersListResult>();
  const started = Promise.withResolvers<RunnerChangeListener>();
  const unsubscribe = mock(() => {});
  let receive: RunnerChangeListener;
  const host = createTestHostConnection({
    subscribeRunnerChanges: async (listener) => {
      receive = listener;
      return unsubscribe;
    },
    client: {
      runnersList: () => {
        started.resolve(receive);
        return late.promise;
      },
    },
  });
  const c = createTestClientConnection({ host });
  const options = runnersListQueryOptions();
  const read = c.queryClient.fetchQuery(options);
  const listener = await started.promise;
  await listener({ channel: "openducktor://runners-changed", payload: { ...list, revision: 1 } });
  late.resolve({ ...list, runners: [] });
  await read;
  expect(c.queryClient.getQueryData(options.queryKey)).toMatchObject({
    revision: 1,
    runners: list.runners,
  });
  await c.dispose();
  expect(unsubscribe).toHaveBeenCalledTimes(1);
});

test("returning online clears the offline failure of inactive reads and keeps their data and other failures", async () => {
  const { list } = setup();
  const subscription = Promise.withResolvers<RunnerChangeListener>();
  const host = createTestHostConnection({
    subscribeRunnerChanges: async (listener) => {
      subscription.resolve(listener);
      return () => {};
    },
    client: { runnersList: async () => list },
  });
  const c = createTestClientConnection({ host });
  const { queryClient: client } = c;
  const checkout = { runnerId: second, workspaceId: "repo", repoPath: "/repo" };
  const branch = gitQueryKeys.worktreeBranch(checkout, "/repo");
  const check = checksQueryKeys.git(second);
  const other = checksQueryKeys.git(TEST_RUNNER_ID);
  const failed = checksQueryKeys.path(second);
  await client.fetchQuery(runnersListQueryOptions());
  for (const [queryKey, error] of [
    [branch, offline(second)],
    [check, offline(second)],
    [other, offline(TEST_RUNNER_ID)],
    [failed, new Error("Missing Git")],
  ] as const) {
    client.setQueryData(queryKey, "last read");
    await client.prefetchQuery({
      queryKey,
      staleTime: 0,
      queryFn: async () => {
        throw error;
      },
    });
  }
  const receive = await subscription.promise;
  await receive({
    channel: "openducktor://runners-changed",
    payload: {
      ...list,
      revision: list.revision + 1,
      runners: list.runners.map((row) =>
        row.runnerId === second
          ? { ...row, status: "online", instanceId: crypto.randomUUID() }
          : row,
      ),
    },
  });
  for (const key of [branch, check])
    expect(client.getQueryState(key)).toMatchObject({
      data: "last read",
      status: "success",
      error: null,
      isInvalidated: true,
    });
  expect(client.getQueryState(other)?.error).toMatchObject({ message: "Offline" });
  expect(client.getQueryState(failed)?.error).toMatchObject({ message: "Missing Git" });
  await c.dispose();
});

test.each(["no data", "earlier data"])(
  "an open view with %s reads again when its runner returns, without a runner in its key",
  async (start) => {
    const { list } = setup();
    let online = false;
    let receive: RunnerChangeListener | undefined;
    const impact = {
      worktreePaths: ["/w"],
      branchNames: [],
      uncommittedFileCount: 0,
      mergeCandidate: false,
      branchOid: null,
    };
    const read = mock(async () => {
      if (!online) throw offline(second);
      return impact;
    });
    const host = createTestHostConnection({
      subscribeRunnerChanges: async (listener) => {
        receive = listener;
        return () => {};
      },
      client: { runnersList: async () => list, taskWorktreeCleanupImpactGet: read },
    });
    const c = createTestClientConnection({ host });
    await c.queryClient.fetchQuery(runnersListQueryOptions());
    const options = taskWorktreeCleanupImpactQueryOptions({ workspaceId: "repo", taskId: "task" });
    const earlier = { ...impact, uncommittedFileCount: 3 };
    if (start === "earlier data") c.queryClient.setQueryData(options.queryKey, earlier);
    const seen: unknown[] = [];
    const observer = new QueryObserver(c.queryClient, options);
    const stop = observer.subscribe(({ data }) => {
      seen.push(data);
    });
    await waitForExpectation(() => expect(observer.getCurrentResult().status).toBe("error"));
    online = true;
    await receive!({
      channel: "openducktor://runners-changed",
      payload: {
        ...list,
        revision: list.revision + 1,
        runners: list.runners.map((row) =>
          row.runnerId === second ? { ...row, status: "online", instanceId: "returned" } : row,
        ),
      },
    });
    await waitForExpectation(() => expect(observer.getCurrentResult().data).toEqual(impact));
    expect(read).toHaveBeenCalledTimes(2);
    if (start === "earlier data") expect(seen).not.toContain(undefined);
    stop();
    await c.dispose();
  },
);

test("a removed runner leaves no cached session, choice or machine read", async () => {
  const { list, workspace } = setup();
  const subscription = Promise.withResolvers<RunnerChangeListener>();
  const c = createTestClientConnection({
    host: createTestHostConnection({
      subscribeRunnerChanges: async (listener) => {
        subscription.resolve(listener);
        return () => {};
      },
      client: { runnersList: async () => list },
    }),
  });
  const { queryClient: client } = c;
  try {
    await client.fetchQuery(runnersListQueryOptions());
    const kept = workspaceSessionRecord("kept");
    const lost = workspaceSessionRecord("lost", { runnerId: second });
    const keys = {
      active: workspaceSessionQueryKeys.list("repo", false),
      archived: workspaceSessionQueryKeys.list("repo", true),
      other: workspaceSessionQueryKeys.list("other", false),
      task: agentSessionQueryKeys.list({ workspaceId: "repo" }, "task"),
      sideChats: [...sideChatQueryKeys.all, "repo"],
      subagents: [...subagentQueryKeys.all, "repo"],
    };
    client.setQueryData(keys.active, [kept, lost]);
    client.setQueryData(keys.archived, [lost]);
    client.setQueryData(keys.other, [kept]);
    const taskSession: AgentSessionRecord = {
      runnerId: TEST_RUNNER_ID,
      runtimeKind: "codex",
      externalSessionId: "task-native",
      role: "build",
      startedAt: "2026-06-10T10:00:00.000Z",
      workingDirectory: "/repo",
      selectedModel: null,
    };
    client.setQueryData(keys.task, [{ ...taskSession, runnerId: second }]);
    client.setQueryData(keys.sideChats, [
      { kind: "workspace_session", id: "side", record: lost },
      { kind: "task_session", id: "task-side", records: [taskSession] },
    ]);
    client.setQueryData(keys.subagents, [
      { kind: "task_session", subagentId: "run", records: [{ ...taskSession, runnerId: second }] },
    ]);
    client.setQueryData(checksQueryKeys.git(second), "last read");
    client.setQueryData(checksQueryKeys.git(TEST_RUNNER_ID), "last read");
    c.runnerSelection.select("repo", second);
    expect(c.runnerSelection.chosen(list, workspace)).toBe(second);

    const next = { ...list, revision: list.revision + 1, runners: list.runners.slice(0, 1) };
    await (
      await subscription.promise
    )({
      channel: "openducktor://runners-changed",
      payload: { ...next, bindingsChanged: true },
    });

    expect(client.getQueryData(keys.active)).toEqual([kept]);
    expect(client.getQueryData(keys.archived)).toEqual([]);
    expect(client.getQueryData(keys.task)).toEqual([]);
    expect(client.getQueryData(keys.sideChats)).toMatchObject([{ id: "task-side" }]);
    expect(client.getQueryData(keys.subagents)).toEqual([]);
    // Each list reads again, because an older read can still bring the sessions back.
    expect(client.getQueryState(keys.active)?.isInvalidated).toBe(true);
    expect(client.getQueryState(checksQueryKeys.git(second))).toBeUndefined();
    expect(client.getQueryData(checksQueryKeys.git(TEST_RUNNER_ID))).toBe("last read");
    expect(c.runnerSelection.chosen(next, workspace)).toBe(TEST_RUNNER_ID);
    // An existing owner never moves silently.
    expect(c.runnerSelection.chosen(next, workspace, { runnerId: second })).toBe(second);
    expect(runnerBlockReason(next, second, workspace)).toContain("no longer registered");
  } finally {
    await c.dispose();
  }
});

test("names both ways out for a revoked runner and counts what a removal changes", () => {
  const { list, workspace } = setup();
  list.runners[1]!.status = "revoked";
  expect(runnerBlockReason(list, second, workspace)).toMatch(/recovery token, or forget it/);
  const text = runnerForgetWarning.affected({ workspaces: 1, tasks: 2, sessions: 0 });
  expect(text).toBe("This affects 1 workspace, 2 tasks and 0 saved sessions.");
});

test("revoked runners do not hide a sole choice or redirect an existing choice", async () => {
  const { list, workspace } = setup();
  list.runners[1]!.status = "revoked";
  const c = createTestClientConnection();
  try {
    const state = c.runnerSelection;
    expect(state.chosen(list)).toBe(TEST_RUNNER_ID);
    expect(state.chosen(list, workspace)).toBe(TEST_RUNNER_ID);
    expect(state.chosen(list, workspace, { runnerId: second })).toBe(second);
    expect(state.chosen(list, workspace, undefined, second)).toBe(second);
    const revoked = { ...workspace, checkouts: workspace.checkouts.slice(1) };
    expect(state.chosen(list, revoked)).toBeNull();
    expect(runnerBlockReason(list, null, revoked)).toContain("recovery token");
    state.launched(list.serverId, { workspaceId: workspace.workspaceId, runnerId: second });
    state.select(workspace.workspaceId, null);
    expect(state.chosen(list, workspace)).toBe(second);
    expect(runnerBlockReason(list, second, workspace)).toContain("revoked");
  } finally {
    await c.dispose();
  }
});

test("a fresh client selects a runner for diagnostics and a bound runner for new work", async () => {
  const { list, workspace } = setup();
  const c = createTestClientConnection();
  try {
    const { chosen } = c.runnerSelection;
    const [remote, local] = list.runners.reverse();
    remote!.status = "online";
    expect(chosen(list)).toBe(TEST_RUNNER_ID);
    expect(chosen(list, workspace)).toBe(TEST_RUNNER_ID);
    expect(chosen(list, { ...workspace, checkouts: workspace.checkouts.slice(1) })).toBe(second);
    local!.status = "offline";
    expect(chosen(list, workspace)).toBe(second);
    remote!.status = "offline";
    expect(chosen(list, workspace)).toBe(second);
    expect(chosen(list, { ...workspace, checkouts: [] })).toBeNull();
  } finally {
    await c.dispose();
  }
});

test("preserves offline choices and ownership and saves only manual launch success", async () => {
  const { list, workspace } = setup();
  const storage = createMemoryClientStorage();
  const c = createTestClientConnection({ storage });
  const state = c.runnerSelection;
  expect(state.chosen(list, workspace)).toBe(TEST_RUNNER_ID);
  state.select("repo", second);
  expect(state.chosen(list, workspace)).toBe(second);
  expect(runnerBlockReason(list, second, workspace)).toContain("Reconnect Second");
  expect(state.chosen(list, workspace, { runnerId: TEST_RUNNER_ID }, second)).toBe(TEST_RUNNER_ID);
  expect(
    state.chosen(list, workspace, { runnerId: null, pendingRunnerId: second }, TEST_RUNNER_ID),
  ).toBe(second);
  expect(storage.length).toBe(0);
  c.queryClient.setQueryData(runnersListQueryOptions().queryKey, list);
  rememberManualLaunch(c.queryClient, { runnerId: second, workspaceId: "repo" });
  const id = list.serverId!;
  expect(storage.getItem(JSON.stringify(["lastRunner", id, "repo"]))).toBe(
    JSON.stringify({ version: 1, runnerId: second }),
  );
  await c.dispose();
  const reopened = createTestClientConnection({ storage });
  expect(reopened.runnerSelection.chosen(list, workspace)).toBe(second);
  expect(
    reopened.runnerSelection.chosen({ ...list, serverId: crypto.randomUUID() }, workspace),
  ).toBe(TEST_RUNNER_ID);
  expect(reopened.runnerSelection.chosen(list)).toBe(TEST_RUNNER_ID);
  reopened.runnerSelection.prune(id, new Set(["repo"]));
  expect(reopened.runnerSelection.chosen(list, workspace)).toBe(second);
  const otherKey = JSON.stringify(["lastRunner", crypto.randomUUID(), "repo"]);
  storage.setItem(otherKey, "another server");
  reopened.runnerSelection.select("repo", second);
  reopened.runnerSelection.prune(id, new Set());
  expect(storage.getItem(otherKey)).toBe("another server");
  expect(storage.length).toBe(1);
  expect(reopened.runnerSelection.chosen(list, workspace)).toBe(TEST_RUNNER_ID);
  await reopened.dispose();
});

test("a damaged runner preference requires a choice but cannot override a task owner", async () => {
  const { list, workspace } = setup();
  const storage = createMemoryClientStorage();
  storage.setItem(
    JSON.stringify(["lastRunner", list.serverId, workspace.workspaceId]),
    "incomplete",
  );
  const c = createTestClientConnection({ storage });
  const state = c.runnerSelection;
  expect(() => state.chosen(list, workspace)).toThrow("Select a runner");
  expect(state.chosen(list, workspace, { runnerId: second })).toBe(second);
  state.select(workspace.workspaceId, TEST_RUNNER_ID);
  expect(state.chosen(list, workspace)).toBe(TEST_RUNNER_ID);
  await c.dispose();
});

test("registration guidance matches HTTP consent for this address", () => {
  expect(runnerRegistration("http://[::1]:4421", "npx").warning).toContain("only on the server");
  expect(runnerRegistration("http://127.0.0.2", "installed").command).toBe(
    "openducktor runner --server 'http://127.0.0.2'",
  );
  const endpoint = "http://127.example/odt";
  expect(runnerRegistration(endpoint, "npx").warning).toContain("HTTP exposes credentials");
  expect(runnerRegistration(endpoint, "npx").command).toBe(
    "npx @openducktor/web runner --server 'http://127.example/odt' --allow-http",
  );
  const secure = runnerRegistration("https://server.example/tools/it's-here", "installed");
  expect(secure.warning).toBeNull();
  expect(secure.command).toBe(
    "openducktor runner --server 'https://server.example/tools/it%27s-here'",
  );
});

test("runner events keep the settings of each runner without a needless read", async () => {
  const { list } = setup();
  const subscription = Promise.withResolvers<RunnerChangeListener>();
  const settingsRead = mock(async () => createSettingsSnapshotFixture());
  const c = createTestClientConnection({
    host: createTestHostConnection({
      subscribeRunnerChanges: async (listener) => {
        subscription.resolve(listener);
        return () => {};
      },
      client: { runnersList: async () => list, workspaceGetSettingsSnapshot: settingsRead },
    }),
  });
  const { queryClient: client } = c;
  const board = workflowQueryKeys.workspace({ workspaceId: "repo" });
  const observers = [undefined, TEST_RUNNER_ID, second].map((runnerId) =>
    new QueryObserver(client, settingsSnapshotQueryOptions(runnerId)).subscribe(() => {}),
  );
  const settled = async () => {
    while (client.isFetching()) await Bun.sleep(0);
  };
  try {
    await client.fetchQuery(runnersListQueryOptions());
    const receive = await subscription.promise;
    await settled();
    settingsRead.mockClear();

    const favorite = {
      runnerId: second,
      runtimeKind: "codex",
      providerId: "openai",
      modelId: "gpt-5",
    } as const;
    await receive({
      channel: "openducktor://model-favorites-changed",
      payload: { runnerId: second, favorites: [favorite] },
    });
    for (const runnerId of [undefined, TEST_RUNNER_ID, second])
      expect(
        client.getQueryData(settingsSnapshotQueryOptions(runnerId).queryKey)?.agentModelFavorites,
      ).toEqual([favorite]);
    expect(settingsRead).not.toHaveBeenCalled();

    let { revision, runners } = list;
    const publish = async (next: RunnersListResult["runners"], bindingsChanged = false) => {
      runners = next;
      await receive({
        channel: "openducktor://runners-changed",
        payload: { ...list, revision: ++revision, runners, bindingsChanged },
      });
      await settled();
      const reads = settingsRead.mock.calls.length;
      settingsRead.mockClear();
      return reads;
    };
    const change = (row: Partial<RunnersListResult["runners"][number]>) =>
      publish(runners.map((entry) => (entry.runnerId === second ? { ...entry, ...row } : entry)));
    const instanceId = crypto.randomUUID();
    expect(await change({ displayName: "Renamed" })).toBe(0);
    expect(await change({ status: "recovering", instanceId })).toBe(0);
    expect(await change({ status: "online" })).toBe(3);
    client.setQueryData(board, "board of an only checkout");
    expect(await publish(runners)).toBe(0);
    expect(client.getQueryState(board)?.isInvalidated).toBe(false);
    expect(await publish(runners, true)).toBe(3);
    expect(client.getQueryState(board)?.isInvalidated).toBe(true);
    // A read of the settings of the offline runner itself can only fail, so it waits.
    expect(await change({ status: "offline", instanceId: null })).toBe(2);
    // The embedded checkout is then the only one, so the board gets its repository workflows.
    client.setQueryData(board, "board of two checkouts");
    expect(await change({ status: "revoked" })).toBe(2);
    expect(client.getQueryState(board)?.isInvalidated).toBe(true);
    expect(await change({ displayName: "Renamed again" })).toBe(0);
  } finally {
    for (const stop of observers) stop();
    await c.dispose();
  }
});

test("the default after a forgotten choice stays selected through an outage", async () => {
  const { list, workspace } = setup();
  const third = "a41b389f-0000-4000-8000-000000000003";
  const [local, other] = [list.runners[0]!, { ...list.runners[1]!, status: "online" as const }];
  const lost = { ...other, runnerId: third, status: "revoked" as const };
  const connection = createTestClientConnection();
  const before = {
    ...workspace,
    checkouts: [...workspace.checkouts, { runnerId: third, checkout: null }],
  };
  const harness = createRuntimeHookHarness<typeof before, ReturnType<typeof useRunnerSelection>>(
    useRunnerSelection,
    before,
    { connection },
  );
  let revision = 0;
  const publish = (runners: RunnersListResult["runners"]) => {
    revision += 1;
    connection.queryClient.setQueryData(runnersListQueryOptions().queryKey, {
      ...list,
      revision,
      runners,
    });
  };
  const show = async (runners: RunnersListResult["runners"]) => {
    publish(runners);
    await harness.waitFor((choice) => choice.list?.revision === revision);
    return harness.getLatest().runnerId;
  };
  try {
    // The choice comes from a list that has the runner, so that list is there first.
    publish([local, other, lost]);
    connection.runnerSelection.select("repo", third);
    await harness.mount();
    expect(harness.getLatest().runnerId).toBe(third);

    await show([local, other]);
    await harness.update(workspace);
    expect(harness.getLatest().runnerId).toBe(TEST_RUNNER_ID);
    expect(await show([{ ...local, status: "offline" }, other])).toBe(TEST_RUNNER_ID);

    await harness.run(({ select }) => select(second));
    expect(harness.getLatest().runnerId).toBe(second);
  } finally {
    await harness.unmount();
    await connection.dispose();
  }
});

test("an online runner reservation blocks a second start without a connection warning", async () => {
  const { list, remote } = testTwoRunnerWorkspace();
  const connection = createTestClientConnection();
  connection.queryClient.setQueryData(runnersListQueryOptions().queryKey, list);
  const pending = { runnerId: null, pendingRunnerId: remote.runnerId, startUnconfirmed: false };
  const harness = createRuntimeHookHarness(
    (task: typeof pending) => ({
      identity: useRunnerIdentity(task.pendingRunnerId, task),
      choice: useRunnerSelection(undefined, task),
    }),
    pending,
    { connection },
  );
  try {
    await harness.mount();
    const { identity, choice } = harness.getLatest();
    expect(identity).toBeUndefined();
    expect(choice).toMatchObject({ runnerId: remote.runnerId, locked: true, ready: false });
    expect(choice.reason).toBe("This task is starting. Please wait.");
    await harness.update({ ...pending, startUnconfirmed: true });
    const unresolved = harness.getLatest();
    expect(unresolved.identity?.label).toBe("Start unconfirmed on Studio");
    expect(unresolved.identity?.problem).toContain("Reconnect the runner");
    expect(unresolved.choice.ready).toBe(false);
    expect(unresolved.identity?.problem).toBe(unresolved.choice.reason);
  } finally {
    await harness.unmount();
    await connection.dispose();
  }
});

test("only work of the sole active runner hides its name", async () => {
  const { list } = setup();
  const connection = createTestClientConnection();
  const harness = createRuntimeHookHarness<string, ReturnType<typeof useRunnerIdentity>>(
    useRunnerIdentity,
    TEST_RUNNER_ID,
    { connection },
  );
  const labelOf = async (runnerId: string, rows: RunnersListResult["runners"]) => {
    await harness.run(() => {
      connection.queryClient.setQueryData(runnersListQueryOptions().queryKey, (previous) => ({
        ...list,
        revision: (previous?.revision ?? 0) + 1,
        runners: rows,
      }));
    });
    await harness.update(runnerId);
    return harness.getLatest()?.label;
  };
  const [local, remote] = [list.runners[0]!, list.runners[1]!];
  const revoked = { ...remote, status: "revoked" as const };
  try {
    await harness.mount();
    expect(await labelOf(TEST_RUNNER_ID, [local, remote])).toBe("This computer");
    expect(await labelOf(TEST_RUNNER_ID, [local, revoked])).toBeUndefined();
    expect(await labelOf(second, [local, revoked])).toBe("Second · Revoked");
    expect(await labelOf(second, [{ ...remote, status: "online" }])).toBeUndefined();
    expect(await labelOf(second, [remote])).toBe("Second · Offline");
  } finally {
    await harness.unmount();
    await connection.dispose();
  }
});
