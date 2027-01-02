import { describe, expect, test } from "bun:test";
import type { AgentSessionLiveEnvelope, AgentSessionLiveSnapshot } from "@openducktor/contracts";
import { agentSessionIdentityKey } from "../lib/agent-session-identity";
import { buildSessionNavigationModel } from "../sessions/navigation/session-navigation-read-model";
import { createTaskCardFixture } from "../test-support/shared-test-fixtures";
import {
  createWorkspaceActivityObserver,
  type WorkspaceActivityArchivedSessionsPort,
} from "./workspace-activity-observer";
import {
  createLiveSessionSnapshot,
  createLiveSnapshotEnvelope,
} from "../test-support/agent-session-live-fixture";
import { UNUSED_NO_PROJECT_WORKSPACE } from "../workspaces/workspace-functions";
import {
  testRunnersList,
  testTwoRunnerWorkspace,
  TEST_RUNNER_ID,
  testWorkspaceRecordCheckouts,
} from "../test-support/runner-fixture";

const runtimeKind = "codex" as const;

const READY_IDLE = {
  kind: "ready",
  statusUnavailableReason: null,
  inputRequired: false,
  error: false,
  active: false,
} as const;

const snapshot = (
  repoPath: string,
  externalSessionId: string,
  overrides: Partial<AgentSessionLiveSnapshot> = {},
): AgentSessionLiveSnapshot =>
  createLiveSessionSnapshot(
    {
      runnerId: TEST_RUNNER_ID,
      workspaceId: repoPath.slice(1),
      runtimeKind,
      workingDirectory: repoPath,
      externalSessionId,
    },
    { title: `Session ${externalSessionId}`, ...overrides },
  );

type Harness = {
  observer: ReturnType<typeof createWorkspaceActivityObserver>;
  open(...workspaceIds: string[]): void;
  emit(workspaceId: string, envelope: AgentSessionLiveEnvelope): void;
  stopped: string[];
  archived: Map<string, Set<string>>;
  notifyArchivedChanged(): void;
  recoverArchived(workspaceId: string): void;
  settle(): Promise<void>;
};

const createHarness = ({
  failObserveFor = new Set<string>(),
  failArchivedFor = new Set<string>(),
}: { failObserveFor?: Set<string>; failArchivedFor?: Set<string> } = {}): Harness => {
  // Both shells fan one repository stream out to every concurrent subscriber,
  // and each stop removes only its own listener.
  const listeners = new Map<string, Set<(envelope: AgentSessionLiveEnvelope) => void>>();
  const stopped: string[] = [];
  const archived = new Map<string, Set<string>>();
  const archivedListeners = new Set<() => void>();

  // The real port reads the record cache, so a read reports a failure only
  // after the load that failed, and never before the load settles.
  const archivedLoaded = new Set<string>();
  const archivedFailed = new Set<string>();

  const archivedSessions: WorkspaceActivityArchivedSessionsPort = {
    load: async (workspaceId) => {
      await Promise.resolve();
      if (failArchivedFor.has(workspaceId)) {
        archivedFailed.add(workspaceId);
        throw new Error(`archived list unavailable for ${workspaceId}`);
      }
      archivedLoaded.add(workspaceId);
    },
    read: (workspaceId) => {
      if (archivedFailed.has(workspaceId)) {
        return { status: "error", reason: `archived list unavailable for ${workspaceId}` };
      }
      if (!archivedLoaded.has(workspaceId)) {
        return { status: "unknown" };
      }
      return { status: "ready", keys: archived.get(workspaceId) ?? new Set() };
    },
    subscribe: (onChange) => {
      archivedListeners.add(onChange);
      return () => archivedListeners.delete(onChange);
    },
  };

  const observer = createWorkspaceActivityObserver({
    observe: ({ workspaceId }, listener) => {
      if (failObserveFor.has(workspaceId)) {
        throw new Error(`live stream unavailable for ${workspaceId}`);
      }
      const repoListeners = listeners.get(workspaceId) ?? new Set();
      repoListeners.add(listener);
      listeners.set(workspaceId, repoListeners);
      return () => {
        stopped.push(workspaceId);
        repoListeners.delete(listener);
      };
    },
    archivedSessions,
  });

  return {
    observer,
    open: (...workspaceIds) =>
      observer.syncWorkspaces(
        workspaceIds.map((workspaceId) => ({
          workspaceId,
          workspaceName: workspaceId,
          checkouts: testWorkspaceRecordCheckouts(),
        })),
        testRunnersList(),
      ),
    emit: (workspaceId, envelope) => {
      for (const listener of listeners.get(workspaceId) ?? []) listener(envelope);
    },
    stopped,
    archived,
    notifyArchivedChanged: () => {
      for (const listener of archivedListeners) listener();
    },
    recoverArchived: (workspaceId) => {
      archivedFailed.delete(workspaceId);
      archivedLoaded.add(workspaceId);
      for (const listener of archivedListeners) listener();
    },
    settle: async () => {
      await Promise.resolve();
      await Promise.resolve();
      await Promise.resolve();
    },
  };
};

describe("createWorkspaceActivityObserver", () => {
  test("keeps confirmed activity and input when one session group becomes unavailable", async () => {
    const harness = createHarness();
    harness.open("alpha");
    await harness.settle();
    const sessions = [
      snapshot("/alpha", "uncertain", { activity: "running" }),
      snapshot("/alpha", "child", {
        parentExternalSessionId: "uncertain",
        statusUnavailableReason: "Child stream lost",
      }),
      snapshot("/alpha", "running", { activity: "running" }),
      snapshot("/alpha", "waiting", {
        pendingApprovals: [
          { requestId: "approval", requestType: "runtime_tool", title: "Allow tool" },
        ],
      }),
      snapshot("/alpha", "failed"),
    ];
    harness.emit("alpha", createLiveSnapshotEnvelope({ workspaceId: "alpha", sessions }));
    harness.emit("alpha", {
      type: "transcript_event",
      event: {
        type: "session_error",
        externalSessionId: "failed",
        sessionRef: snapshot("/alpha", "failed").ref,
        timestamp: "2026-10-23T18:10:00.000Z",
        message: "Execution failed",
      },
    });
    const partial = harness.observer.getWorkspaceActivity("alpha");
    if (partial.kind !== "ready") throw new Error("Expected ready workspace activity");
    expect(partial).toEqual({
      kind: "ready",
      inputRequired: true,
      active: true,
      error: true,
      statusUnavailableReason: "Child stream lost",
    });
    harness.emit("alpha", { type: "session_removed", ref: sessions[2]!.ref });
    expect(harness.observer.getWorkspaceActivity("alpha")).toEqual({ ...partial, active: false });
    harness.emit("alpha", {
      type: "session_upsert",
      session: { ...sessions[1]!, statusUnavailableReason: "Reconnect Claude" },
    });
    const changedCause = harness.observer.getWorkspaceActivity("alpha");
    expect(changedCause).not.toBe(partial);
    expect(changedCause).toMatchObject({
      statusUnavailableReason: "Reconnect Claude",
      active: false,
    });
    harness.archived.set("alpha", new Set([agentSessionIdentityKey(sessions[0]!.ref)]));
    harness.notifyArchivedChanged();
    expect(harness.observer.getWorkspaceActivity("alpha")).toEqual({
      kind: "ready",
      inputRequired: true,
      active: false,
      error: true,
      statusUnavailableReason: null,
    });
    harness.observer.dispose();
  });

  test("keeps a failed status read in the session list until a status update confirms it", () => {
    const harness = createHarness();
    harness.open("alpha");
    const task = createTaskCardFixture({ id: "task-1", status: "in_progress" });
    const statusOfSession = () => {
      const live = harness.observer.getSessionLiveSnapshot().statesByWorkspaceId.get("alpha");
      if (!live) throw new Error("Expected live state for alpha.");
      const model = buildSessionNavigationModel([
        {
          workspace: {
            workspaceId: "alpha",
            workspaceName: "Alpha",
            checkouts: testWorkspaceRecordCheckouts("/alpha"),
            abbreviation: null,
            tileColor: null,
            iconDataUrl: null,
          },
          tasks: { status: "ready", data: [task], refreshError: null },
          taskSessions: new Map([
            [
              task.id,
              {
                status: "ready",
                data: [
                  {
                    runnerId: TEST_RUNNER_ID,
                    externalSessionId: "root",
                    role: "build",
                    runtimeKind,
                    workingDirectory: "/alpha",
                    startedAt: "2026-09-15T08:00:00.000Z",
                    selectedModel: null,
                  },
                ],
                refreshError: null,
              },
            ],
          ]),
          workspaceSessions: { status: "ready", data: [], refreshError: null },
          live,
        },
      ]);
      return model.groups.flatMap((group) => group.entries)[0]?.status;
    };
    const failure = "Failed to refresh the session: status failed";
    const running = snapshot("/alpha", "root", { activity: "running" });
    const ref = running.ref;

    harness.emit(
      "alpha",
      createLiveSnapshotEnvelope({ workspaceId: "alpha", sessions: [running] }),
    );
    expect(statusOfSession()).toEqual({ kind: "running" });

    harness.emit("alpha", {
      type: "session_upsert",
      session: { ...running, statusUnavailableReason: failure },
    });
    harness.emit("alpha", {
      type: "fault",
      runnerId: TEST_RUNNER_ID,
      workspaceId: "alpha",
      ref,
      operation: "opencode-live-session.refresh-session",
      message: failure,
      statusUnavailable: true,
    });
    expect(statusOfSession()).toEqual({ kind: "unavailable", reason: failure });

    harness.emit("alpha", {
      type: "session_upsert",
      session: {
        ...running,
        statusUnavailableReason: failure,
        contextUsage: { totalTokens: 84 },
      },
    });
    harness.emit("alpha", {
      type: "transcript_event",
      event: {
        type: "session_todos_updated",
        externalSessionId: "root",
        timestamp: "2026-09-15T08:02:00.000Z",
        sessionRef: ref,
        todos: [],
      },
    });
    expect(statusOfSession()).toEqual({ kind: "unavailable", reason: failure });

    harness.emit("alpha", { type: "session_upsert", session: running });
    expect(statusOfSession()).toEqual({ kind: "running" });
  });

  test("reports per-root live facts and keeps known facts while observation is unavailable", async () => {
    const harness = createHarness();
    const alphaLive = () =>
      harness.observer
        .getSessionLiveSnapshot()
        .statesByWorkspaceId.get("alpha")
        ?.get(TEST_RUNNER_ID);
    harness.open("alpha");
    expect(alphaLive()).toEqual({ kind: "unknown" });

    harness.emit(
      "alpha",
      createLiveSnapshotEnvelope({
        workspaceId: "alpha",
        sessions: [
          snapshot("/alpha", "root", { activity: "running" }),
          snapshot("/alpha", "child", {
            parentExternalSessionId: "root",
            pendingQuestions: [{ requestId: "q", questions: [] }],
          }),
        ],
      }),
    );
    const rootKey = agentSessionIdentityKey({
      runnerId: TEST_RUNNER_ID,
      externalSessionId: "root",
      runtimeKind,
      workingDirectory: "/alpha",
    });
    // useSyncExternalStore needs the same snapshot object until something changes.
    expect(harness.observer.getSessionLiveSnapshot()).toBe(
      harness.observer.getSessionLiveSnapshot(),
    );
    const ready = alphaLive();
    expect(ready?.kind).toBe("ready");
    expect(ready?.kind === "ready" ? ready.sessions.get(rootKey) : null).toMatchObject({
      activityState: "waiting_input",
      pendingQuestion: true,
      pendingPermission: false,
    });

    harness.emit("alpha", {
      type: "fault",
      runnerId: TEST_RUNNER_ID,
      workspaceId: "alpha",
      ref: {
        runnerId: TEST_RUNNER_ID,
        workspaceId: "alpha",
        runtimeKind,
        workingDirectory: "/alpha",
        externalSessionId: "root",
      },
      message: "status read failed",
      statusUnavailable: true,
    });
    const statusFailed = alphaLive();
    expect(statusFailed?.kind === "ready" ? statusFailed.faults.get(rootKey) : null).toEqual({
      message: "status read failed",
      statusUnavailable: true,
    });
    expect(
      statusFailed?.kind === "ready" ? statusFailed.sessions.get(rootKey) : null,
    ).toMatchObject({ pendingQuestion: true });

    harness.emit("alpha", {
      type: "fault",
      runnerId: TEST_RUNNER_ID,
      workspaceId: "alpha",
      message: "stream closed",
    });
    const unavailable = alphaLive();
    expect(unavailable).toMatchObject({ kind: "unavailable", reason: "stream closed" });
    expect(
      unavailable?.kind === "unavailable"
        ? unavailable.sessions.get(rootKey)?.pendingQuestion
        : null,
    ).toBe(true);
  });

  test("keeps the live snapshot while a session upsert keeps the live facts", () => {
    const harness = createHarness();
    harness.open("alpha");
    const running = snapshot("/alpha", "root", { activity: "running" });
    harness.emit(
      "alpha",
      createLiveSnapshotEnvelope({ workspaceId: "alpha", sessions: [running] }),
    );
    const first = harness.observer.getSessionLiveSnapshot();

    harness.emit("alpha", {
      type: "session_upsert",
      session: { ...running, title: "Renamed", contextUsage: { totalTokens: 84 } },
    });
    expect(harness.observer.getSessionLiveSnapshot()).toBe(first);

    harness.emit("alpha", { type: "session_upsert", session: { ...running, activity: "idle" } });
    const idle = harness.observer.getSessionLiveSnapshot();
    expect(idle).not.toBe(first);
    const alpha = idle.statesByWorkspaceId.get("alpha")?.get(TEST_RUNNER_ID);
    const rootKey = agentSessionIdentityKey(running.ref);
    expect(alpha?.kind === "ready" ? alpha.sessions.get(rootKey)?.activityState : null).toBe(
      "idle",
    );
  });

  test("reports unknown until the first snapshot and the archived list settle", async () => {
    const harness = createHarness();
    harness.open("alpha");

    expect(harness.observer.getWorkspaceActivity("alpha")).toEqual({ kind: "unknown" });

    harness.emit(
      "alpha",
      createLiveSnapshotEnvelope({
        workspaceId: "alpha",
        sessions: [snapshot("/alpha", "a", { activity: "running" })],
      }),
    );
    expect(harness.observer.getWorkspaceActivity("alpha")).toEqual({ kind: "unknown" });

    await harness.settle();
    expect(harness.observer.getWorkspaceActivity("alpha")).toEqual({ ...READY_IDLE, active: true });
  });

  test("keeps each workspace activity scoped to its own repository", async () => {
    const harness = createHarness();
    harness.open("alpha", "beta");
    await harness.settle();

    harness.emit(
      "alpha",
      createLiveSnapshotEnvelope({
        workspaceId: "alpha",
        sessions: [snapshot("/alpha", "a", { activity: "running" })],
      }),
    );
    harness.emit("beta", createLiveSnapshotEnvelope({ workspaceId: "beta", sessions: [] }));

    expect(harness.observer.getWorkspaceActivity("alpha")).toEqual({ ...READY_IDLE, active: true });
    expect(harness.observer.getWorkspaceActivity("beta")).toEqual(READY_IDLE);
  });

  test("excludes archived chats and follows a later archived list change", async () => {
    const harness = createHarness();
    harness.open("alpha");
    await harness.settle();
    harness.emit(
      "alpha",
      createLiveSnapshotEnvelope({
        workspaceId: "alpha",
        sessions: [snapshot("/alpha", "a", { activity: "running" })],
      }),
    );
    expect(harness.observer.getWorkspaceActivity("alpha")).toMatchObject({ active: true });

    harness.archived.set(
      "alpha",
      new Set([
        agentSessionIdentityKey({
          runnerId: TEST_RUNNER_ID,
          externalSessionId: "a",
          runtimeKind,
          workingDirectory: "/alpha",
        }),
      ]),
    );
    harness.notifyArchivedChanged();

    expect(harness.observer.getWorkspaceActivity("alpha")).toMatchObject({ active: false });
  });

  test("reports the failure reason when the live stream faults, and recovers on a snapshot", async () => {
    const harness = createHarness();
    harness.open("alpha");
    await harness.settle();
    harness.emit("alpha", createLiveSnapshotEnvelope({ workspaceId: "alpha", sessions: [] }));

    harness.emit("alpha", {
      type: "fault",
      runnerId: TEST_RUNNER_ID,
      workspaceId: "alpha",
      message: "stream closed",
    });
    expect(harness.observer.getWorkspaceActivity("alpha")).toEqual({
      kind: "unavailable",
      reason: "stream closed",
    });

    harness.emit("alpha", createLiveSnapshotEnvelope({ workspaceId: "alpha", sessions: [] }));
    expect(harness.observer.getWorkspaceActivity("alpha")).toEqual(READY_IDLE);
  });

  test("keeps workspace activity ready when one session faults", async () => {
    const harness = createHarness();
    harness.open("alpha");
    await harness.settle();
    harness.emit(
      "alpha",
      createLiveSnapshotEnvelope({ workspaceId: "alpha", sessions: [snapshot("/alpha", "a")] }),
    );
    const ready = harness.observer.getWorkspaceActivity("alpha");

    harness.emit("alpha", {
      type: "fault",
      runnerId: TEST_RUNNER_ID,
      workspaceId: "alpha",
      ref: snapshot("/alpha", "a").ref,
      message: "Codex thread reported a system error.",
    });

    expect(harness.observer.getWorkspaceActivity("alpha")).toBe(ready);
    expect(ready).toEqual(READY_IDLE);
  });

  test("reports a rejected observation start without retrying", async () => {
    const harness = createHarness({ failObserveFor: new Set(["alpha"]) });
    harness.open("alpha");
    await harness.settle();

    expect(harness.observer.getWorkspaceActivity("alpha")).toEqual({
      kind: "unavailable",
      reason: "live stream unavailable for alpha",
    });
  });

  test("reports a failed archived list read and clears it when the read recovers", async () => {
    const harness = createHarness({ failArchivedFor: new Set(["alpha"]) });
    harness.open("alpha");
    await harness.settle();
    harness.emit("alpha", createLiveSnapshotEnvelope({ workspaceId: "alpha", sessions: [] }));

    expect(harness.observer.getWorkspaceActivity("alpha")).toEqual({
      kind: "unavailable",
      reason: "archived list unavailable for alpha",
    });

    harness.recoverArchived("alpha");

    expect(harness.observer.getWorkspaceActivity("alpha")).toEqual(READY_IDLE);
  });

  test("reports a broken workspace session record stream and clears it on recovery", async () => {
    const harness = createHarness();
    harness.open("alpha");
    await harness.settle();
    harness.emit("alpha", createLiveSnapshotEnvelope({ workspaceId: "alpha", sessions: [] }));

    harness.observer.setSessionRecordsError("Workspace Session updates are unavailable.");
    expect(harness.observer.getWorkspaceActivity("alpha")).toEqual({
      kind: "unavailable",
      reason: "Workspace Session updates are unavailable.",
    });

    harness.observer.setSessionRecordsError(null);
    expect(harness.observer.getWorkspaceActivity("alpha")).toMatchObject({ kind: "ready" });
  });

  test("stops an observation for a removed workspace and keeps one identity while unchanged", async () => {
    const harness = createHarness();
    harness.open("alpha", "beta");
    await harness.settle();
    harness.emit("alpha", createLiveSnapshotEnvelope({ workspaceId: "alpha", sessions: [] }));
    const first = harness.observer.getWorkspaceActivity("alpha");

    harness.open("alpha");
    expect(harness.stopped).toEqual(["beta"]);
    expect(harness.observer.getWorkspaceActivity("alpha")).toBe(first);
    expect(harness.observer.getWorkspaceActivity("beta")).toEqual({ kind: "unknown" });

    harness.observer.dispose();
    expect(harness.stopped).toEqual(["beta", "alpha"]);
  });

  test("reports a workspace without a checkout as unavailable and observes nothing", async () => {
    const harness = createHarness();
    harness.observer.syncWorkspaces(
      [{ workspaceId: "alpha", workspaceName: "Alpha", checkouts: [] }],
      testRunnersList(),
    );
    await harness.settle();

    expect(harness.observer.getWorkspaceActivity("alpha")).toEqual({
      kind: "unavailable",
      reason:
        'Workspace "Alpha" needs a repository folder. Choose a computer under Runners and set up this repository.',
    });
    harness.observer.dispose();
    expect(harness.stopped).toEqual([]);
  });

  test("observes No project on each runner that runs session folders", async () => {
    const observed: string[] = [];
    const observer = createWorkspaceActivityObserver({
      observe: ({ runnerId }) => {
        observed.push(runnerId);
        return () => {};
      },
      archivedSessions: {
        load: async () => {},
        read: () => ({ status: "ready", keys: new Set() }),
        subscribe: () => () => {},
      },
    });
    const { list, remote } = testTwoRunnerWorkspace();
    remote.capabilities = [];
    observer.syncWorkspaces([UNUSED_NO_PROJECT_WORKSPACE], list);
    expect(observed).toEqual([TEST_RUNNER_ID]);
    const states = observer
      .getSessionLiveSnapshot()
      .statesByWorkspaceId.get(UNUSED_NO_PROJECT_WORKSPACE.workspaceId);
    expect(states?.get(TEST_RUNNER_ID)).toEqual({ kind: "unknown" });
    expect(states?.get(remote.runnerId)).toMatchObject({
      kind: "unavailable",
      reason: "Update OpenDucktor on Studio to use No project there.",
    });
    observer.dispose();
  });

  test("keeps the state of each runner while another one connects, restarts, or fails", async () => {
    const { list, remote, checkouts } = testTwoRunnerWorkspace();
    const streams = new Map<string, (envelope: AgentSessionLiveEnvelope) => void>();
    const observer = createWorkspaceActivityObserver({
      observe: ({ runnerId }, listener) => {
        streams.set(runnerId, listener);
        return () => streams.delete(runnerId);
      },
      archivedSessions: {
        load: async () => {},
        read: () => ({ status: "ready", keys: new Set() }),
        subscribe: () => () => {},
      },
    });
    const show = (status: "online" | "offline", instanceId: string | null) => {
      const runners = list.runners.map((runner) =>
        runner.runnerId === remote.runnerId ? { ...runner, status, instanceId } : runner,
      );
      observer.syncWorkspaces([{ workspaceId: "alpha", workspaceName: "Alpha", checkouts }], {
        ...list,
        runners,
      });
    };
    const read = () => {
      const states = observer.getSessionLiveSnapshot().statesByWorkspaceId.get("alpha")!;
      return { own: states.get(TEST_RUNNER_ID), other: states.get(remote.runnerId) };
    };
    const running = snapshot("/alpha", "here", { activity: "running" });
    const scope = { workspaceId: "alpha", runnerId: remote.runnerId };
    const asking = snapshot("/alpha", "there", {
      ref: { ...running.ref, runnerId: remote.runnerId, externalSessionId: "there" },
      pendingQuestions: [{ requestId: "question", questions: [] }],
    });
    const active = { kind: "ready", active: true, inputRequired: false, error: false } as const;

    observer.syncWorkspaces(
      [{ workspaceId: "alpha", workspaceName: "Alpha", checkouts }],
      undefined,
    );
    expect(read()).toEqual({ own: { kind: "unknown" }, other: { kind: "unknown" } });

    const offlineReason = "Runner offline. Reconnect Studio to continue.";
    show("offline", null);
    streams.get(TEST_RUNNER_ID)!(
      createLiveSnapshotEnvelope({ workspaceId: "alpha", sessions: [running] }),
    );
    const { own, other } = read();
    expect(own?.kind).toBe("ready");
    expect(other).toMatchObject({ kind: "unavailable", reason: offlineReason, offline: true });
    expect(observer.getWorkspaceActivity("alpha")).toEqual({
      ...active,
      statusUnavailableReason: null,
    });

    for (const instanceId of ["first", "second"]) {
      show("online", instanceId);
      expect(read().own).toBe(own!);
      expect(read().other).toEqual({ kind: "unknown" });
      expect(observer.getWorkspaceActivity("alpha")).toMatchObject(active);
      streams.get(remote.runnerId)!(createLiveSnapshotEnvelope({ ...scope, sessions: [asking] }));
      expect(read().other).toMatchObject({ kind: "ready" });
      expect(observer.getWorkspaceActivity("alpha")).toMatchObject({
        active: true,
        inputRequired: true,
      });
    }

    streams.get(remote.runnerId)!({ type: "fault", ...scope, message: "stream closed" });
    expect(read().own).toBe(own!);
    expect(read().other).toMatchObject({ kind: "unavailable", reason: "stream closed" });
    expect(observer.getWorkspaceActivity("alpha")).toMatchObject({
      ...active,
      statusUnavailableReason: "stream closed",
    });
    observer.dispose();
  });

  test("observes again after dispose, because StrictMode remounts the same observer", async () => {
    const harness = createHarness();
    harness.open("alpha");
    harness.observer.dispose();

    harness.open("alpha");
    await harness.settle();
    harness.emit(
      "alpha",
      createLiveSnapshotEnvelope({
        workspaceId: "alpha",
        sessions: [snapshot("/alpha", "a", { activity: "running" })],
      }),
    );

    expect(harness.observer.getWorkspaceActivity("alpha")).toEqual({ ...READY_IDLE, active: true });
  });

  test("notifies subscribers when a workspace activity changes", async () => {
    const harness = createHarness();
    let notifications = 0;
    const unsubscribe = harness.observer.subscribe(() => {
      notifications += 1;
    });
    harness.open("alpha");
    await harness.settle();
    const before = notifications;

    harness.emit(
      "alpha",
      createLiveSnapshotEnvelope({
        workspaceId: "alpha",
        sessions: [snapshot("/alpha", "a", { activity: "running" })],
      }),
    );

    expect(notifications).toBeGreaterThan(before);
    unsubscribe();
  });
});
