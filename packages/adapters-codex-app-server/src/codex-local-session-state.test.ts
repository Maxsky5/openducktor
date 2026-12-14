import { describe, expect, test } from "bun:test";
import { TEST_RUNNER_ID } from "./codex-app-server-adapter.test-harness";
import { CodexLocalSessionState } from "./codex-local-session-state";
import type { CodexSessionState } from "./types";

const session = (threadId: string, runtimeId = "runtime-1"): CodexSessionState => ({
  summary: {
    externalSessionId: threadId,
    title: threadId,
    status: "running",
    sessionAssociation: { kind: "workflow", workspaceId: "repo", taskId: "task-1", role: "build" },
    startedAt: "2026-06-13T00:00:00.000Z",
    runtimeKind: "codex",
  },
  systemPrompt: "",
  role: "build",
  runtimeId,
  runnerId: TEST_RUNNER_ID,
  workspaceId: "repo",
  threadId,
  workingDirectory: "/repo",
  taskId: "task-1",
});

const createStore = () => {
  const clearedSessionEvents: string[] = [];
  const clearedPendingInput: string[] = [];
  const clearedRuntimeEvents: Array<{ externalSessionId: string; runtimeId?: string }> = [];
  const clearedSubagents: Array<{ externalSessionId: string; runtimeId?: string }> = [];
  const clearedThreadStatusOverrides: Array<{ runtimeId: string; threadId: string }> = [];
  const cleanupOrder: string[] = [];
  const activeTurnsBySessionId = new Map<string, unknown>();
  const store = new CodexLocalSessionState({
    sessionEvents: {
      clear: (session) => clearedSessionEvents.push(session.threadId),
    },
    activeTurnsBySessionId,
    pendingInput: {
      clearSession: (externalSessionId) => clearedPendingInput.push(externalSessionId),
    },
    subagents: {
      clearSession: (externalSessionId, runtimeId) => {
        cleanupOrder.push("subagents");
        clearedSubagents.push({ externalSessionId, runtimeId });
      },
    },
    threadStatusOverrides: {
      clear: (runtimeId, threadId) => clearedThreadStatusOverrides.push({ runtimeId, threadId }),
    },
    runtimeEvents: {
      restoreResumedTurn: () => {},
      clearSession: (externalSessionId, runtimeId) => {
        cleanupOrder.push("runtimeEvents");
        clearedRuntimeEvents.push({ externalSessionId, runtimeId });
      },
    },
  });
  return {
    store,
    activeTurnsBySessionId,
    clearedSessionEvents,
    clearedPendingInput,
    clearedRuntimeEvents,
    clearedSubagents,
    clearedThreadStatusOverrides,
    cleanupOrder,
  };
};

describe("CodexLocalSessionState", () => {
  test("runs one open of a thread at a time, in call order", async () => {
    const { store } = createStore();
    const order: string[] = [];
    const firstOpen = Promise.withResolvers<void>();
    const first = store.openExclusively("thread-1", async () => {
      order.push("first starts");
      await firstOpen.promise;
      order.push("first ends");
    });
    const second = store.openExclusively("thread-1", async () => {
      order.push("second");
    });
    const otherThread = store.openExclusively("thread-2", async () => {
      order.push("other thread");
    });
    await otherThread;
    firstOpen.resolve();
    await Promise.all([first, second]);

    expect(order).toEqual(["first starts", "other thread", "first ends", "second"]);
  });

  test("releases the open lock when an open fails", async () => {
    const { store } = createStore();
    await expect(
      store.openExclusively("thread-1", async () => {
        throw new Error("resume failed");
      }),
    ).rejects.toThrow("resume failed");

    await expect(store.openExclusively("thread-1", async () => "opened")).resolves.toBe("opened");
  });

  test("remembers sessions by runtime identity", async () => {
    const { store } = createStore();
    store.remember(session("thread-1", "runtime-1"));
    store.remember(session("thread-2", "runtime-2"));
    await Promise.resolve();

    expect(store.get("thread-1")?.runtimeId).toBe("runtime-1");
    expect(store.has("thread-2")).toBe(true);
    expect([...store.values()].map((entry) => entry.threadId)).toEqual(["thread-1", "thread-2"]);
  });

  test("clears local session-scoped state without touching other sessions", () => {
    const {
      store,
      activeTurnsBySessionId,
      clearedSessionEvents,
      clearedPendingInput,
      clearedRuntimeEvents,
      clearedSubagents,
      clearedThreadStatusOverrides,
      cleanupOrder,
    } = createStore();
    store.remember(session("thread-1"));
    store.remember(session("thread-2"));
    activeTurnsBySessionId.set("thread-1", {});
    activeTurnsBySessionId.set("thread-2", {});

    const cleared = store.release("thread-1");

    expect(cleared?.threadId).toBe("thread-1");
    expect(store.has("thread-1")).toBe(false);
    expect(store.has("thread-2")).toBe(true);
    expect(activeTurnsBySessionId.has("thread-1")).toBe(false);
    expect(activeTurnsBySessionId.has("thread-2")).toBe(true);
    expect(clearedSessionEvents).toEqual(["thread-1"]);
    expect(clearedPendingInput).toEqual(["thread-1"]);
    expect(clearedRuntimeEvents).toEqual([
      { externalSessionId: "thread-1", runtimeId: "runtime-1" },
    ]);
    expect(clearedSubagents).toEqual([{ externalSessionId: "thread-1", runtimeId: "runtime-1" }]);
    expect(clearedThreadStatusOverrides).toEqual([
      { runtimeId: "runtime-1", threadId: "thread-1" },
    ]);
    expect(cleanupOrder).toEqual(["runtimeEvents", "subagents"]);
  });

  test("releases the last local session without runtime coordination", () => {
    const { store } = createStore();
    store.remember(session("thread-1", "runtime-1"));
    store.remember(session("thread-2", "runtime-2"));

    store.release("thread-1");

    expect(store.has("thread-1")).toBe(false);
  });

  test("releases every local session for one stopped runtime without affecting another", () => {
    const { store, activeTurnsBySessionId, clearedSessionEvents, clearedRuntimeEvents } =
      createStore();
    store.remember(session("thread-1", "runtime-1"));
    store.remember(session("thread-2", "runtime-1"));
    store.remember(session("thread-3", "runtime-2"));
    activeTurnsBySessionId.set("thread-1", {});
    activeTurnsBySessionId.set("thread-2", {});
    activeTurnsBySessionId.set("thread-3", {});

    expect(store.releaseRuntime("runtime-1").map((entry) => entry.threadId)).toEqual([
      "thread-1",
      "thread-2",
    ]);

    expect([...store.values()].map((entry) => entry.threadId)).toEqual(["thread-3"]);
    expect(activeTurnsBySessionId.has("thread-1")).toBe(false);
    expect(activeTurnsBySessionId.has("thread-2")).toBe(false);
    expect(activeTurnsBySessionId.has("thread-3")).toBe(true);
    expect(clearedSessionEvents).toEqual(["thread-1", "thread-2"]);
    expect(clearedRuntimeEvents).toEqual([
      { externalSessionId: "thread-1", runtimeId: "runtime-1" },
      { externalSessionId: "thread-2", runtimeId: "runtime-1" },
    ]);
  });

  test("clears missing local sessions without throwing", () => {
    const { store, activeTurnsBySessionId, clearedThreadStatusOverrides } = createStore();
    store.remember(session("thread-2"));
    activeTurnsBySessionId.set("thread-2", {});

    expect(store.release("missing-thread")).toBeUndefined();

    expect(store.has("thread-2")).toBe(true);
    expect(activeTurnsBySessionId.has("thread-2")).toBe(true);
    expect(clearedThreadStatusOverrides).toEqual([]);
  });
});
