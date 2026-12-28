import { HostInvokeError } from "@openducktor/host-client";
import { TEST_RUNNER_ID } from "../test-support/runner-fixture";
import { describe, expect, mock, spyOn, test } from "bun:test";
import {
  CLAUDE_RUNTIME_DESCRIPTOR,
  type HostRuntimeSnapshot,
  type HostRuntimeStatus,
} from "@openducktor/contracts";
import type { AgentRuntimeCatalog } from "@openducktor/core";
import { QueryClient, type QueryKey, QueryObserver } from "@tanstack/react-query";
import { waitForExpectation } from "../test-support/wait-for-expectation";
import { scheduleTask as defaultScheduleTask, type ScheduleTask } from "../lib/scheduling";
import { agentModelName } from "../lib/agent-model-presentation";
import type { RuntimeChangeListener } from "../connection/host-connection";
import type { HostStatusSnapshot } from "../types/diagnostics";
import { hostRuntimeStatusQueryKeys } from "../queries/host-runtime-status";
import {
  createHostMcpBridgeStatusFixture,
  createHostRuntimeStatusFixture,
} from "../test-support/shared-test-fixtures";
import { workspaceQueryKeys } from "../queries/workspace";
import { agentSessionTodosQueryKeys } from "../queries/agent-session-todos";
import { runtimeCatalogQueryKeys, runtimeCatalogQueryOptions } from "../queries/runtime-catalog";
import { createHostRuntimeStatusOwner } from "./host-runtime-status-owner";

const snapshot = (
  hostInstanceId: string,
  runtimes: HostRuntimeStatus[],
  mcpBridge = createHostMcpBridgeStatusFixture(),
): HostRuntimeSnapshot => ({ hostInstanceId, runtimes, mcpBridge });

const createDeadlineClock = () => {
  const callbacks = new Set<() => void>();
  const scheduleTask: ScheduleTask = (callback) => {
    callbacks.add(callback);
    return () => callbacks.delete(callback);
  };
  return {
    scheduleTask,
    expire: () => {
      for (const callback of callbacks) callback();
    },
    pending: () => callbacks.size,
  };
};

const createHarness = (
  scheduleTask: ScheduleTask = defaultScheduleTask,
  queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } }),
) => {
  const events: string[] = [];
  let listener: RuntimeChangeListener | null = null;
  const baselines: Array<ReturnType<typeof Promise.withResolvers<HostRuntimeSnapshot>>> = [];
  const subscribeRuntimeChanges = mock(async (nextListener: RuntimeChangeListener) => {
    events.push("subscribe");
    listener = nextListener;
    return () => {
      events.push("unsubscribe");
    };
  });
  const runtimeStatus = mock(() => {
    events.push("baseline");
    const baseline = Promise.withResolvers<HostRuntimeSnapshot>();
    baselines.push(baseline);
    return baseline.promise;
  });
  const owner = createHostRuntimeStatusOwner({
    runnerId: TEST_RUNNER_ID,
    queryClient,
    scheduleTask,
    ports: { subscribeRuntimeChanges, runtimeStatus },
  });
  const emit: RuntimeChangeListener = (event) => {
    if (!listener) throw new Error("The owner has not subscribed.");
    return listener(event);
  };
  const readSnapshot = () =>
    queryClient.getQueryData<HostStatusSnapshot>(
      hostRuntimeStatusQueryKeys.snapshot(TEST_RUNNER_ID),
    );
  const lastBaseline = () => {
    const baseline = baselines.at(-1);
    if (!baseline) throw new Error("No baseline read started.");
    return baseline;
  };
  return {
    queryClient,
    owner,
    events,
    emit,
    readSnapshot,
    lastBaseline,
    runtimeStatus,
    subscribeRuntimeChanges,
  };
};

describe("createHostRuntimeStatusOwner", () => {
  test("a model-only revision clears both catalog surfaces for exactly the affected profile and runner", async () => {
    const h = createHarness();
    const runnerId = TEST_RUNNER_ID;
    const live = runtimeCatalogQueryKeys.catalog({
      runnerId,
      workspaceId: "repo",
      workingDirectory: "/repo",
      runtimeKind: "codex",
      runtimeProfileId: "team",
    });
    const preview = (runner: string, profile: string) =>
      runtimeCatalogQueryKeys.preview(runner, "/repo", "codex", profile, "codex");
    const affected = [live, preview(runnerId, "team")];
    const todos = agentSessionTodosQueryKeys.todos({
      runnerId,
      workspaceId: "repo",
      runtimeKind: "codex",
      workingDirectory: "/repo",
      externalSessionId: "session",
    });
    const other = [preview(runnerId, "codex"), preview("other", "team"), todos];
    for (const key of [...affected, ...other]) h.queryClient.setQueryData(key, "cached");
    const settings = workspaceQueryKeys.settingsSnapshot();
    h.queryClient.setQueryData(settings, "previous choices");
    const readSettings = mock(async () => "saved choices");
    const observer = new QueryObserver(h.queryClient, {
      queryKey: settings,
      queryFn: readSettings,
      staleTime: Infinity,
    });
    const unsubscribe = observer.subscribe(() => {});
    h.owner.start();
    await waitForExpectation(() => expect(h.events).toContain("baseline"));
    const profile = {
      id: "team",
      runtimeKind: "codex",
      name: "Team",
      removed: false,
      status: createHostRuntimeStatusFixture({ kind: "codex", state: "ready" }),
      revision: 1,
    } as const;
    h.lastBaseline().resolve({ ...snapshot("host", []), runtimeProfiles: [profile] });
    await waitForExpectation(() => expect(h.owner.getConnection().hasBaseline).toBe(true));
    expect(readSettings).not.toHaveBeenCalled();
    const update = {
      type: "runtime_profile_changed",
      hostInstanceId: "host",
      profile: { ...profile, revision: 2 },
    } as const;
    h.emit(update);
    h.emit(update);
    await waitForExpectation(() =>
      expect(h.queryClient.getQueryData(settings)).toBe("saved choices"),
    );
    expect(readSettings).toHaveBeenCalledTimes(1);
    unsubscribe();
    for (const key of affected) expect(h.queryClient.getQueryData(key)).toBeUndefined();
    for (const key of other) expect(h.queryClient.getQueryData(key)).toBe("cached");
    expect(h.queryClient.getQueryState(todos)?.isInvalidated).toBe(false);
    h.owner.stop();
  });
  test.each(["before", "after"] as const)(
    "applies a model revision %s the baseline and skips disabled runtimes",
    async (timing) => {
      const h = createHarness();
      const runnerId = TEST_RUNNER_ID;
      const key = runtimeCatalogQueryKeys.catalog({
        runnerId,
        workspaceId: "repo",
        workingDirectory: "/repo",
        runtimeKind: "codex",
        runtimeProfileId: "team",
      });
      const preview = runtimeCatalogQueryKeys.preview(runnerId, "/repo", "codex", "team", "codex");
      h.queryClient.setQueryData(preview, "cached");
      h.queryClient.setQueryData(key, "cached");
      const load = mock(async () => "updated");
      const observer = new QueryObserver(h.queryClient, {
        queryKey: key,
        queryFn: load,
        staleTime: Infinity,
      });
      const release = observer.subscribe(() => {});
      h.owner.start();
      await waitForExpectation(() => expect(h.events).toContain("baseline"));
      const profile = {
        id: "team",
        runtimeKind: "codex",
        name: "Team",
        removed: false,
        status: createHostRuntimeStatusFixture({ kind: "codex", state: "ready" }),
        revision: 1,
      } as const;
      const change = () =>
        h.emit({
          type: "runtime_profile_changed",
          hostInstanceId: "host",
          profile: { ...profile, revision: 2 },
        });
      if (timing === "before") change();
      h.lastBaseline().resolve({ ...snapshot("host", []), runtimeProfiles: [profile] });
      await waitForExpectation(() => expect(h.owner.getConnection().hasBaseline).toBe(true));
      if (timing === "after") change();
      expect(h.queryClient.getQueryData(key)).not.toBe("cached");
      expect(h.queryClient.getQueryData(preview)).toBeUndefined();
      await waitForExpectation(() => expect(h.queryClient.getQueryData(key)).toBe("updated"));
      h.emit({
        type: "runtime_profile_changed",
        hostInstanceId: "host",
        profile: {
          ...profile,
          revision: 3,
          status: createHostRuntimeStatusFixture({
            kind: "codex",
            state: "disabled",
            enabled: false,
          }),
        },
      });
      expect(h.queryClient.getQueryData(key)).toBeUndefined();
      expect(load).toHaveBeenCalledTimes(1);
      release();
      h.owner.stop();
    },
  );

  test.each(["host", "runtime"] as const)(
    "keeps the models of a restarted %s until the new runtime answers",
    async (restarted) => {
      const h = createHarness();
      const models = (modelName: string): AgentRuntimeCatalog => ({
        runtime: CLAUDE_RUNTIME_DESCRIPTOR,
        models: {
          status: "available",
          catalog: {
            runtime: CLAUDE_RUNTIME_DESCRIPTOR,
            models: [
              {
                id: "claude-opus-5-5",
                providerId: "claude",
                providerName: "Claude",
                modelId: "claude-opus-5-5",
                modelName,
                variants: [],
              },
            ],
            defaultModelsByProvider: {},
          },
        },
      });
      const reads: Array<ReturnType<typeof Promise.withResolvers<AgentRuntimeCatalog>>> = [];
      const observer = new QueryObserver(
        h.queryClient,
        runtimeCatalogQueryOptions(
          {
            runnerId: TEST_RUNNER_ID,
            workspaceId: "repo",
            workingDirectory: "/repo",
            runtimeKind: "claude",
          },
          () => {
            const read = Promise.withResolvers<AgentRuntimeCatalog>();
            reads.push(read);
            return read.promise;
          },
        ),
      );
      const shownName = () => {
        const surface = observer.getCurrentResult().data?.models;
        return agentModelName(
          { providerId: "claude", modelId: "claude-opus-5-5" },
          surface?.status === "available" ? surface.catalog : null,
        );
      };
      const profile = (state: HostRuntimeStatus["state"], runtimeId: string | null, revision = 1) =>
        ({
          id: "claude",
          runtimeKind: "claude",
          name: "Claude",
          removed: false,
          status: createHostRuntimeStatusFixture({ kind: "claude", state, runtimeId, revision }),
          revision,
        }) as const;
      const release = observer.subscribe(() => {});
      h.owner.start();
      await waitForExpectation(() => expect(h.runtimeStatus).toHaveBeenCalledTimes(1));
      h.lastBaseline().resolve({
        ...snapshot("host-1", []),
        runtimeProfiles: [profile("ready", "before")],
      });
      reads[0]?.resolve(models("Opus 5.5"));
      await waitForExpectation(() => expect(shownName()).toBe("Opus 5.5"));

      const hostInstanceId = restarted === "host" ? "host-2" : "host-1";
      if (restarted === "host") {
        h.emit({
          __openducktorConnectionControl: true,
          kind: "reconnected",
          hostChanged: true,
          missedEventNames: [],
          missedEvents: true,
        });
        await waitForExpectation(() => expect(h.runtimeStatus).toHaveBeenCalledTimes(2));
        h.lastBaseline().resolve({
          ...snapshot(hostInstanceId, []),
          runtimeProfiles: [profile("starting", null, 2)],
        });
        await waitForExpectation(() => expect(h.owner.getConnection().hasBaseline).toBe(true));
      } else {
        h.emit({
          type: "runtime_profile_changed",
          hostInstanceId,
          profile: profile("starting", null, 2),
        });
      }
      expect(shownName()).toBe("Opus 5.5");
      expect(reads).toHaveLength(1);

      h.emit({
        type: "runtime_profile_changed",
        hostInstanceId,
        profile: profile("ready", "after", 3),
      });
      await waitForExpectation(() => expect(reads).toHaveLength(2));
      expect(shownName()).toBe("Opus 5.5");
      reads[1]?.resolve(models("Opus 5.5 updated"));
      await waitForExpectation(() => expect(shownName()).toBe("Opus 5.5 updated"));
      release();
      h.owner.stop();
    },
  );

  test.each(["baseline", "event"] as const)(
    "keeps the models of a runner that stops and returns, when the first status is a %s",
    async (firstStatus) => {
      const first = createHarness();
      const { queryClient } = first;
      const key = runtimeCatalogQueryKeys.catalog({
        runnerId: TEST_RUNNER_ID,
        workspaceId: "repo",
        workingDirectory: "/repo",
        runtimeKind: "codex",
      });
      queryClient.setQueryData(key, "last models");
      const profile = (state: HostRuntimeStatus["state"], runtimeId: string | null, revision = 1) =>
        ({
          id: "codex",
          runtimeKind: "codex",
          name: "Codex",
          removed: false,
          status: createHostRuntimeStatusFixture({ kind: "codex", state, runtimeId, revision }),
          revision,
        }) as const;
      first.owner.start();
      await waitForExpectation(() => expect(first.runtimeStatus).toHaveBeenCalledTimes(1));
      first.lastBaseline().resolve({
        ...snapshot("runner-1", []),
        runtimeProfiles: [profile("ready", "before")],
      });
      await waitForExpectation(() => expect(first.owner.getConnection().hasBaseline).toBe(true));
      // A shutdown stops an enabled runtime with the state that a disabled runtime also has.
      for (const [index, state] of (["stopping", "disabled"] as const).entries())
        first.emit({
          type: "runtime_profile_changed",
          hostInstanceId: "runner-1",
          profile: profile(state, null, index + 2),
        });
      expect(queryClient.getQueryData(key)).toBe("last models");
      first.owner.stop();

      const returned = createHarness(undefined, queryClient);
      returned.owner.start();
      await waitForExpectation(() => expect(returned.runtimeStatus).toHaveBeenCalledTimes(1));
      if (firstStatus === "event")
        returned.emit({
          type: "runtime_profile_changed",
          hostInstanceId: "runner-2",
          profile: profile("ready", "after", 2),
        });
      returned.lastBaseline().resolve({
        ...snapshot("runner-2", []),
        runtimeProfiles: [profile("ready", "after", 2)],
      });
      await waitForExpectation(() => expect(returned.owner.getConnection().hasBaseline).toBe(true));
      expect(queryClient.getQueryState(key)).toMatchObject({
        data: "last models",
        isInvalidated: true,
      });
      returned.owner.stop();
    },
  );

  test("subscribes before the baseline and keeps newer event revisions over a late baseline", async () => {
    const harness = createHarness();
    harness.owner.start();
    await waitForExpectation(() => expect(harness.events).toEqual(["subscribe", "baseline"]));

    harness.emit({
      type: "runtime_changed",
      hostInstanceId: "host-1",
      status: createHostRuntimeStatusFixture({ kind: "opencode", state: "error", revision: 5 }),
    });
    const readyBridge = createHostMcpBridgeStatusFixture({ state: "ready", revision: 1 });
    harness.emit({ type: "mcp_bridge_changed", hostInstanceId: "host-1", status: readyBridge });
    harness
      .lastBaseline()
      .resolve(
        snapshot(
          "host-1",
          [
            createHostRuntimeStatusFixture({ kind: "opencode", state: "ready", revision: 3 }),
            createHostRuntimeStatusFixture({ kind: "codex", revision: 2 }),
          ],
          createHostMcpBridgeStatusFixture({ state: "starting", hostUrl: null, revision: 0 }),
        ),
      );

    await waitForExpectation(() => expect(harness.owner.getConnection().hasBaseline).toBe(true));
    expect(harness.readSnapshot()?.runtimes.map((status) => [status.kind, status.state])).toEqual([
      ["opencode", "error"],
      ["codex", "ready"],
    ]);
    expect(harness.readSnapshot()?.mcpBridge).toEqual(readyBridge);
    harness.owner.stop();
  });

  test("replaces the cache for a new host instance and reads a new baseline", async () => {
    const harness = createHarness();
    harness.owner.start();
    await waitForExpectation(() => expect(harness.runtimeStatus).toHaveBeenCalledTimes(1));
    harness
      .lastBaseline()
      .resolve(
        snapshot("host-1", [createHostRuntimeStatusFixture({ kind: "opencode", revision: 9 })]),
      );
    await waitForExpectation(() => expect(harness.owner.getConnection().hasBaseline).toBe(true));

    harness.emit({
      type: "runtime_changed",
      hostInstanceId: "host-2",
      status: createHostRuntimeStatusFixture({ kind: "codex", state: "starting", revision: 1 }),
    });

    expect(harness.readSnapshot()).toEqual({
      hostInstanceId: "host-2",
      runtimes: [createHostRuntimeStatusFixture({ kind: "codex", state: "starting", revision: 1 })],
      mcpBridge: null,
    });
    expect(harness.owner.getConnection().hasBaseline).toBe(false);
    await waitForExpectation(() => expect(harness.runtimeStatus).toHaveBeenCalledTimes(2));
    harness.owner.stop();
  });

  test("marks the status not current on a stream warning and reads one baseline after reconnect", async () => {
    const harness = createHarness();
    harness.owner.start();
    await waitForExpectation(() => expect(harness.runtimeStatus).toHaveBeenCalledTimes(1));
    harness.lastBaseline().resolve(snapshot("host-1", []));
    await waitForExpectation(() => expect(harness.owner.getConnection().hasBaseline).toBe(true));

    harness.emit({
      __openducktorConnectionControl: true,
      kind: "stream-warning",
      message: "Connection lost.",
    });
    // The host connection state shows a lost connection. It is not a stream failure.
    expect(harness.owner.getConnection()).toMatchObject({
      streamError: null,
      hasBaseline: false,
    });

    harness.emit({
      __openducktorConnectionControl: true,
      kind: "reconnected",
      hostChanged: false,
      missedEventNames: [],
      missedEvents: true,
    });
    expect(harness.owner.getConnection().streamError).toBeNull();
    await waitForExpectation(() => expect(harness.runtimeStatus).toHaveBeenCalledTimes(2));
    harness.lastBaseline().resolve(snapshot("host-1", []));
    await waitForExpectation(() => expect(harness.owner.getConnection().hasBaseline).toBe(true));
    harness.owner.stop();
  });

  test("an offline runner leaves status unavailable without failing host recovery", async () => {
    const harness = createHarness();
    harness.owner.start();
    await waitForExpectation(() => expect(harness.runtimeStatus).toHaveBeenCalledTimes(1));
    harness.lastBaseline().resolve(snapshot("previous", []));
    await waitForExpectation(() => expect(harness.owner.getConnection().hasBaseline).toBe(true));
    const refresh = harness.emit({
      __openducktorConnectionControl: true,
      kind: "reconnected",
      hostChanged: true,
      missedEventNames: [],
      missedEvents: true,
    });
    await waitForExpectation(() => expect(harness.runtimeStatus).toHaveBeenCalledTimes(2));
    harness.lastBaseline().reject(
      new HostInvokeError("Reconnect laptop.", {
        kind: "runner",
        runnerFailure: {
          kind: "runner_offline",
          runnerId: TEST_RUNNER_ID,
          message: "Runner offline",
          nextAction: "Reconnect laptop.",
        },
      }),
    );
    await refresh;
    expect(harness.owner.getConnection()).toMatchObject({
      hasBaseline: false,
      readError: "Reconnect laptop.",
    });
    harness.owner.stop();
  });

  test("a canceled refresh read cannot restore the baseline that a reconnect requires", async () => {
    const harness = createHarness();
    harness.owner.start();
    await waitForExpectation(() => expect(harness.runtimeStatus).toHaveBeenCalledTimes(1));
    harness
      .lastBaseline()
      .resolve(
        snapshot("host-1", [
          createHostRuntimeStatusFixture({ kind: "opencode", state: "ready", revision: 1 }),
        ]),
      );
    await waitForExpectation(() => expect(harness.owner.getConnection().hasBaseline).toBe(true));

    const refresh = harness.owner.refresh();
    await waitForExpectation(() => expect(harness.runtimeStatus).toHaveBeenCalledTimes(2));
    harness.emit({
      __openducktorConnectionControl: true,
      kind: "stream-warning",
      message: "Connection lost.",
    });
    harness.emit({
      __openducktorConnectionControl: true,
      kind: "reconnected",
      hostChanged: false,
      missedEventNames: [],
      missedEvents: true,
    });
    await waitForExpectation(() => expect(harness.runtimeStatus).toHaveBeenCalledTimes(3));
    await refresh;

    expect(harness.owner.getConnection()).toEqual({
      streamError: null,
      readError: null,
      hasBaseline: false,
      isRefreshing: true,
    });

    harness
      .lastBaseline()
      .resolve(
        snapshot("host-1", [
          createHostRuntimeStatusFixture({ kind: "opencode", state: "error", revision: 2 }),
        ]),
      );
    await waitForExpectation(() =>
      expect(harness.owner.getConnection()).toEqual({
        streamError: null,
        readError: null,
        hasBaseline: true,
        isRefreshing: false,
      }),
    );
    expect(harness.readSnapshot()?.runtimes[0]?.state).toBe("error");
    harness.owner.stop();
  });

  test("a failure and recovery before the first open end with a current baseline", async () => {
    const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    const owner = createHostRuntimeStatusOwner({
      runnerId: TEST_RUNNER_ID,
      queryClient,
      ports: {
        subscribeRuntimeChanges: async (listener) => {
          listener({
            __openducktorConnectionControl: true,
            kind: "stream-warning",
            message: "Lost.",
          });
          listener({
            __openducktorConnectionControl: true,
            kind: "reconnected",
            hostChanged: false,
            missedEventNames: [],
            missedEvents: true,
          });
          return () => {};
        },
        runtimeStatus: async () => snapshot("host-1", []),
      },
    });
    owner.start();

    await waitForExpectation(() =>
      expect(owner.getConnection()).toEqual({
        streamError: null,
        readError: null,
        hasBaseline: true,
        isRefreshing: false,
      }),
    );
    owner.stop();
  });

  test("keeps a failed baseline read visible and never retries it on its own", async () => {
    const harness = createHarness();
    harness.owner.start();
    await waitForExpectation(() => expect(harness.runtimeStatus).toHaveBeenCalledTimes(1));
    harness.lastBaseline().reject(new Error("Host unavailable."));

    await waitForExpectation(() =>
      expect(
        harness.queryClient.getQueryState(hostRuntimeStatusQueryKeys.snapshot(TEST_RUNNER_ID))
          ?.status,
      ).toBe("error"),
    );
    expect(harness.owner.getConnection().hasBaseline).toBe(false);
    await new Promise<void>((resolve) => setTimeout(resolve, 10));
    expect(harness.runtimeStatus).toHaveBeenCalledTimes(1);
    harness.owner.stop();
  });

  test("subscribes again on explicit refresh after a failed subscription", async () => {
    const harness = createHarness();
    harness.subscribeRuntimeChanges.mockImplementationOnce(async () => {
      throw new Error("Event stream unavailable.");
    });
    harness.owner.start();
    await waitForExpectation(() =>
      expect(harness.owner.getConnection().streamError).toBe("Event stream unavailable."),
    );
    harness.lastBaseline().resolve(snapshot("host-1", []));
    await waitForExpectation(() => expect(harness.owner.getConnection().hasBaseline).toBe(true));

    const resubscribed = Promise.withResolvers<() => void>();
    harness.subscribeRuntimeChanges.mockImplementationOnce(() => {
      harness.events.push("subscribe");
      return resubscribed.promise;
    });
    const refresh = harness.owner.refresh();
    // Until the new subscription is ready and a new baseline succeeds, the cache is not current.
    expect(harness.owner.getConnection()).toMatchObject({ streamError: null, hasBaseline: false });

    resubscribed.resolve(() => {});
    await waitForExpectation(() => expect(harness.runtimeStatus).toHaveBeenCalledTimes(2));
    expect(harness.owner.getConnection().hasBaseline).toBe(false);
    harness.lastBaseline().resolve(snapshot("host-1", []));
    await refresh;

    expect(harness.subscribeRuntimeChanges).toHaveBeenCalledTimes(2);
    expect(harness.owner.getConnection()).toMatchObject({
      streamError: null,
      readError: null,
      hasBaseline: true,
      isRefreshing: false,
    });
    harness.owner.stop();
  });

  test.each(["initial read", "explicit refresh"])(
    "a stuck %s reports a timeout, releases refresh, and ignores its late result",
    async (mode) => {
      const clock = createDeadlineClock();
      const harness = createHarness(clock.scheduleTask);
      let refresh: Promise<void> | undefined;
      try {
        harness.owner.start();
        await waitForExpectation(() => expect(harness.runtimeStatus).toHaveBeenCalledTimes(1));
        if (mode === "explicit refresh") {
          harness
            .lastBaseline()
            .resolve(
              snapshot("host-1", [
                createHostRuntimeStatusFixture({ kind: "opencode", revision: 1 }),
              ]),
            );
          await waitForExpectation(() =>
            expect(harness.owner.getConnection().hasBaseline).toBe(true),
          );
          refresh = harness.owner.refresh();
          await waitForExpectation(() => expect(harness.runtimeStatus).toHaveBeenCalledTimes(2));
          expect(harness.owner.getConnection().isRefreshing).toBe(true);
        }
        const stuck = harness.lastBaseline();
        clock.expire();
        await waitForExpectation(() =>
          expect(
            harness.queryClient.getQueryState(hostRuntimeStatusQueryKeys.snapshot(TEST_RUNNER_ID))
              ?.error?.message,
          ).toContain("Timed out"),
        );
        await refresh;
        expect(harness.owner.getConnection()).toMatchObject({
          hasBaseline: false,
          isRefreshing: false,
        });
        if (mode === "explicit refresh")
          expect(harness.readSnapshot()?.runtimes[0]?.revision).toBe(1);
        else expect(harness.readSnapshot()).toBeUndefined();
        harness.emit({
          type: "runtime_changed",
          hostInstanceId: "host-1",
          status: createHostRuntimeStatusFixture({ kind: "opencode", revision: 2 }),
        });
        // A live event updates one row; it cannot prove that the full baseline read succeeded.
        expect(
          harness.queryClient.getQueryState(hostRuntimeStatusQueryKeys.snapshot(TEST_RUNNER_ID))
            ?.error,
        ).toBeNull();
        expect(harness.owner.getConnection()).toMatchObject({
          hasBaseline: false,
          readError: expect.stringContaining("Timed out"),
        });
        const recovered = harness.owner.refresh();
        await waitForExpectation(() =>
          expect(harness.runtimeStatus).toHaveBeenCalledTimes(mode === "initial read" ? 2 : 3),
        );
        harness
          .lastBaseline()
          .resolve(
            snapshot("host-1", [createHostRuntimeStatusFixture({ kind: "opencode", revision: 2 })]),
          );
        await recovered;
        // A response from a timed-out request must not replace the successful current baseline.
        stuck.resolve(
          snapshot("old-host", [
            createHostRuntimeStatusFixture({ kind: "opencode", revision: 99 }),
          ]),
        );
        await new Promise<void>((resolve) => setTimeout(resolve, 0));
        expect(harness.readSnapshot()?.hostInstanceId).toBe("host-1");
        expect(harness.readSnapshot()?.runtimes[0]?.revision).toBe(2);
        expect(harness.owner.getConnection()).toMatchObject({
          hasBaseline: true,
          readError: null,
          isRefreshing: false,
        });
        expect(
          harness.queryClient.getQueryState(hostRuntimeStatusQueryKeys.snapshot(TEST_RUNNER_ID))
            ?.error,
        ).toBeNull();
        expect(clock.pending()).toBe(0);
      } finally {
        harness.owner.stop();
        harness.queryClient.clear();
      }
    },
  );

  test.each(["after recovery", "with timeout"])(
    "cleans up a timed-out subscription that registers %s",
    async (when) => {
      const clock = createDeadlineClock();
      const harness = createHarness(clock.scheduleTask);
      const registered = Promise.withResolvers<() => void>();
      const stopLateSubscription = mock(() => {});
      let staleListener: RuntimeChangeListener | undefined;
      try {
        harness.subscribeRuntimeChanges.mockImplementationOnce(async () => {
          throw new Error("Event stream unavailable.");
        });
        harness.owner.start();
        await waitForExpectation(() => expect(harness.runtimeStatus).toHaveBeenCalledTimes(1));
        harness.lastBaseline().resolve(snapshot("host-1", []));
        await waitForExpectation(() =>
          expect(harness.owner.getConnection().hasBaseline).toBe(true),
        );
        harness.subscribeRuntimeChanges.mockImplementationOnce((listener) => {
          staleListener = listener;
          return registered.promise;
        });
        const refresh = harness.owner.refresh();
        await waitForExpectation(() =>
          expect(harness.subscribeRuntimeChanges).toHaveBeenCalledTimes(2),
        );
        clock.expire();
        if (when === "with timeout") registered.resolve(stopLateSubscription);
        await waitForExpectation(() =>
          expect(harness.owner.getConnection().streamError).toContain("Timed out"),
        );
        await waitForExpectation(() => expect(harness.runtimeStatus).toHaveBeenCalledTimes(2));
        harness.lastBaseline().resolve(snapshot("host-1", []));
        await refresh;
        expect(harness.owner.getConnection().isRefreshing).toBe(false);
        const recovered = harness.owner.refresh();
        await waitForExpectation(() => expect(harness.runtimeStatus).toHaveBeenCalledTimes(3));
        harness.lastBaseline().resolve(snapshot("host-1", []));
        await recovered;
        if (when === "after recovery") registered.resolve(stopLateSubscription);
        await waitForExpectation(() => expect(stopLateSubscription).toHaveBeenCalledTimes(1));
        staleListener?.({
          __openducktorConnectionControl: true,
          kind: "stream-warning",
          message: "Stale failure.",
        });
        expect(harness.owner.getConnection()).toEqual({
          streamError: null,
          readError: null,
          hasBaseline: true,
          isRefreshing: false,
        });
        expect(clock.pending()).toBe(0);
      } finally {
        registered.resolve(stopLateSubscription);
        harness.owner.stop();
        harness.queryClient.clear();
      }
    },
  );

  test.each(["reading", "canceling an earlier read"])(
    "stop releases a refresh while %s",
    async (phase) => {
      const clock = createDeadlineClock();
      const harness = createHarness(clock.scheduleTask);
      const cancel = Promise.withResolvers<void>();
      let cancelQueries: ReturnType<typeof spyOn> | undefined;
      try {
        harness.owner.start();
        await waitForExpectation(() => expect(harness.runtimeStatus).toHaveBeenCalledTimes(1));
        harness.lastBaseline().resolve(snapshot("host-1", []));
        await waitForExpectation(() =>
          expect(harness.owner.getConnection().hasBaseline).toBe(true),
        );
        if (phase === "canceling an earlier read") {
          cancelQueries = spyOn(harness.queryClient, "cancelQueries").mockImplementationOnce(
            () => cancel.promise,
          );
        }
        const refresh = harness.owner.refresh();
        await waitForExpectation(() =>
          phase === "reading"
            ? expect(harness.runtimeStatus).toHaveBeenCalledTimes(2)
            : expect(cancelQueries).toHaveBeenCalledTimes(1),
        );
        harness.owner.stop();
        cancel.resolve();
        await refresh;
        expect(clock.pending()).toBe(0);
        expect(harness.runtimeStatus).toHaveBeenCalledTimes(phase === "reading" ? 2 : 1);
        if (phase === "reading") {
          harness.lastBaseline().resolve(snapshot("old-host", []));
          await new Promise<void>((resolve) => setTimeout(resolve, 0));
        }
        expect(harness.readSnapshot()?.hostInstanceId).toBe("host-1");
        expect(harness.owner.getConnection().isRefreshing).toBe(false);
      } finally {
        cancel.resolve();
        cancelQueries?.mockRestore();
        harness.owner.stop();
        harness.queryClient.clear();
      }
    },
  );

  test("invalidates the cached reads of only the runtime whose generation changed", async () => {
    const harness = createHarness();
    const catalog = (runtimeKind: "opencode" | "codex", runnerId = TEST_RUNNER_ID) =>
      runtimeCatalogQueryKeys.catalog({
        runnerId,
        workspaceId: "repo",
        workingDirectory: "/repo",
        runtimeKind,
      });
    const changed = catalog("opencode");
    const others = [catalog("codex"), catalog("opencode", "other")];
    for (const key of [changed, ...others]) harness.queryClient.setQueryData(key, "cached");
    const isInvalidated = (key: QueryKey) => harness.queryClient.getQueryState(key)?.isInvalidated;
    harness.owner.start();
    await waitForExpectation(() => expect(harness.runtimeStatus).toHaveBeenCalledTimes(1));
    harness
      .lastBaseline()
      .resolve(
        snapshot("host-1", [
          createHostRuntimeStatusFixture({ kind: "opencode", runtimeId: "a", revision: 1 }),
          createHostRuntimeStatusFixture({ kind: "codex", runtimeId: "b", revision: 1 }),
        ]),
      );
    await waitForExpectation(() => expect(harness.owner.getConnection().hasBaseline).toBe(true));
    expect(isInvalidated(changed)).toBe(false);

    const restarting = createHostRuntimeStatusFixture({
      kind: "opencode",
      runtimeId: "a",
      state: "restarting",
      revision: 2,
    });
    harness.emit({ type: "runtime_changed", hostInstanceId: "host-1", status: restarting });
    await waitForExpectation(() => expect(isInvalidated(changed)).toBe(true));

    harness.queryClient.setQueryData(changed, "cached again");
    const replaced = createHostRuntimeStatusFixture({
      kind: "opencode",
      runtimeId: "c",
      revision: 3,
    });
    harness.emit({ type: "runtime_changed", hostInstanceId: "host-1", status: replaced });

    await waitForExpectation(() => expect(isInvalidated(changed)).toBe(true));
    for (const key of others) expect(isInvalidated(key)).toBe(false);
    harness.owner.stop();
  });

  test("shares runtime events and stream changes with event listeners", async () => {
    const harness = createHarness();
    harness.owner.start();
    await waitForExpectation(() => expect(harness.runtimeStatus).toHaveBeenCalledTimes(1));
    const received: string[] = [];
    const unsubscribe = harness.owner.subscribeEvents({
      onEvent: (event) => received.push(event.type),
      onStreamChange: () => {
        const { error, epoch } = harness.owner.getStreamHealth();
        received.push(`stream:${error ?? "live"}:${epoch}`);
      },
    });

    harness.emit({ type: "runtime_impact_changed", runtimeKinds: ["opencode"] });
    harness.emit({
      type: "runtime_changed",
      hostInstanceId: "host-1",
      status: createHostRuntimeStatusFixture({ kind: "opencode", revision: 2 }),
    });
    harness.emit({
      __openducktorConnectionControl: true,
      kind: "stream-warning",
      message: "Lost.",
    });
    harness.emit({
      __openducktorConnectionControl: true,
      kind: "reconnected",
      hostChanged: false,
      missedEventNames: [],
      missedEvents: true,
    });
    unsubscribe();
    harness.emit({ type: "runtime_impact_changed", runtimeKinds: ["opencode"] });

    expect(received).toEqual([
      "runtime_impact_changed",
      "runtime_changed",
      "stream:Lost.:1",
      "stream:live:2",
    ]);
    harness.owner.stop();
  });

  test("reports a recovered subscription to event listeners only when it is ready", async () => {
    const harness = createHarness();
    harness.subscribeRuntimeChanges.mockImplementationOnce(async () => {
      throw new Error("Event stream unavailable.");
    });
    harness.owner.start();
    await waitForExpectation(() =>
      expect(harness.owner.getStreamHealth().error).toBe("Event stream unavailable."),
    );
    harness.lastBaseline().resolve(snapshot("host-1", []));
    const failedEpoch = harness.owner.getStreamHealth().epoch;
    const changes: Array<string | null> = [];
    harness.owner.subscribeEvents({
      onEvent: () => {},
      onStreamChange: () => changes.push(harness.owner.getStreamHealth().error),
    });
    const subscribed = Promise.withResolvers<() => void>();
    harness.subscribeRuntimeChanges.mockImplementationOnce(() => subscribed.promise);

    const refresh = harness.owner.refresh();
    // A read that started before the new subscription cannot clear the failure.
    expect(harness.owner.getStreamHealth().epoch).toBeGreaterThan(failedEpoch);
    await new Promise<void>((resolve) => setTimeout(resolve, 0));
    expect(changes).toEqual([]);

    subscribed.resolve(() => {});
    await waitForExpectation(() => expect(changes).toEqual([null]));
    await waitForExpectation(() => expect(harness.runtimeStatus).toHaveBeenCalledTimes(2));
    harness.lastBaseline().resolve(snapshot("host-1", []));
    await refresh;
    harness.owner.stop();
  });

  test("supersedes a cached active profile with a removed tombstone on reconnect baseline", async () => {
    const harness = createHarness();
    harness.owner.start();
    await waitForExpectation(() => expect(harness.events).toEqual(["subscribe", "baseline"]));

    const activeWork = {
      id: "codex-work",
      runtimeKind: "codex" as const,
      name: "Work",
      removed: false,
      revision: 4,
      status: createHostRuntimeStatusFixture({
        kind: "codex",
        state: "ready",
        revision: 4,
      }),
    };
    harness.lastBaseline().resolve({
      ...snapshot("host-1", [createHostRuntimeStatusFixture({ kind: "codex", revision: 4 })]),
      runtimeProfiles: [activeWork],
    });
    await waitForExpectation(() =>
      expect(harness.readSnapshot()?.runtimeProfiles?.[0]?.removed).toBe(false),
    );

    const refresh = harness.owner.refresh();
    await waitForExpectation(() => expect(harness.runtimeStatus).toHaveBeenCalledTimes(2));
    harness.lastBaseline().resolve({
      ...snapshot("host-1", [createHostRuntimeStatusFixture({ kind: "codex", revision: 4 })]),
      runtimeProfiles: [
        {
          id: "codex-work",
          runtimeKind: "codex",
          name: "Work",
          removed: true,
          revision: 0,
          status: null,
        },
      ],
    });
    await refresh;
    expect(harness.readSnapshot()?.runtimeProfiles).toEqual([
      {
        id: "codex-work",
        runtimeKind: "codex",
        name: "Work",
        removed: true,
        revision: 0,
        status: null,
      },
    ]);

    // A stale active event cannot resurrect a removed profile.
    harness.emit({
      type: "runtime_profile_changed",
      hostInstanceId: "host-1",
      profile: activeWork,
    });
    expect(harness.readSnapshot()?.runtimeProfiles?.[0]?.removed).toBe(true);
    harness.owner.stop();
  });
});
