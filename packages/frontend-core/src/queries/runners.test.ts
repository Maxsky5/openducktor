import { runnersForDisplay } from "@openducktor/core";
import { HostInvokeError } from "@openducktor/host-client";
import { checksQueryKeys } from "./checks";
import { gitQueryKeys } from "./git";
import { runnerRegistration } from "./runner-management";
import { expect, mock, test } from "bun:test";
import type { RunnersListResult } from "@openducktor/contracts";
import {
  createTestClientConnection,
  createTestHostConnection,
} from "../test-support/test-client-connection";
import { testRunnersList, TEST_RUNNER_ID } from "../test-support/runner-fixture";
import { createMemoryClientStorage } from "../platform/client-storage";
import { runnerCaption, runnerBlockReason } from "../connection/runner-selection";
import type { RunnerChangeListener } from "../connection/host-connection";
import { rememberManualLaunch, runnersListQueryOptions } from "./runners";
import { settingsSnapshotQueryOptions } from "./workspace";
import { createSettingsSnapshotFixture } from "../test-support/shared-test-fixtures";
import { QueryObserver } from "@tanstack/react-query";

const second = "a41b389f-0000-4000-8000-000000000002";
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

test("returning online clears inactive offline reads for that runner but retains other failures", async () => {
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
  expect(client.getQueryState(branch)?.error).toBeNull();
  expect(client.getQueryState(check)?.error).toBeNull();
  expect(client.getQueryState(other)?.error).toMatchObject({ message: "Offline" });
  expect(client.getQueryState(failed)?.error).toMatchObject({ message: "Missing Git" });
  await c.dispose();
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
    expect(await publish(runners)).toBe(0);
    expect(await publish(runners, true)).toBe(3);
    expect(await change({ status: "offline", instanceId: null })).toBe(3);
  } finally {
    for (const stop of observers) stop();
    await c.dispose();
  }
});
