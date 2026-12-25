import { expect, test } from "bun:test";
import {
  createPrepareOpencodeSessionRuntime,
  type OpencodeStreamEventLog,
} from "@openducktor/adapters-opencode-sdk";
import { Effect } from "effect";
import type { AgentSessionLiveAdapterChange } from "../../ports/agent-session-live-adapter-port";
import { builtinWorkflowRolePolicy } from "../../test-support/workflow-role-policy";
import {
  createLifecycle,
  createTestOpenCodeLiveSessionAdapterPreparer,
  ref,
  runtime,
} from "./opencode-live-session-adapter.test-support";

type NativeEvent = OpencodeStreamEventLog["event"];
type NativeSession = {
  title: string;
  parentID?: string;
  running?: boolean;
  /** The context use of the last reply. */
  tokens?: number;
  parked?: string;
};

const model = { providerID: "test", id: "test-model" };
const scope = { runnerId: ref.runnerId, workspaceId: ref.workspaceId };
const sessionScope = { kind: "repository" as const, workspaceId: ref.workspaceId };
const root = (externalSessionId: string) => ({ ...ref, externalSessionId, sessionScope });

/** The native state of a server. A test changes it, and publishes the native events that it wants. */
const createNativeServer = (sessions: Record<string, NativeSession>) => {
  const reads: string[] = [];
  const holds = new Map<string, { taken: () => void; until: Promise<void> }>();
  let mcpInstalled = false;
  let stream: ReadableStreamDefaultController<Uint8Array> | undefined;
  const push = (event: NativeEvent): void => {
    stream?.enqueue(new TextEncoder().encode(`data: ${JSON.stringify(event)}\n\n`));
  };
  const page = (data: unknown[]) => Response.json({ data, cursor: { next: null, prev: null } });
  const detail = (id: string) => ({
    id,
    title: sessions[id]!.title,
    projectID: "project-1",
    parentID: sessions[id]!.parentID,
    location: { directory: ref.workingDirectory },
    time: { created: 1, updated: 2 },
    cost: 0,
    tokens: { input: 0, output: 0, reasoning: 0, cache: { read: 0, write: 0 } },
    model,
  });
  const messages = (id: string) => {
    const input = sessions[id]!.tokens;
    if (input === undefined) return [];
    return [
      {
        id: `msg_${id}`,
        type: "assistant",
        time: { created: 2, completed: 3 },
        agent: "build",
        model,
        content: [],
        tokens: { input, output: 0, reasoning: 0, cache: { read: 0, write: 0 } },
      },
    ];
  };
  const inbox = (id: string) => {
    const parked = sessions[id]!.parked;
    if (parked === undefined) return [];
    return [
      {
        id: parked,
        sessionID: id,
        type: "user",
        delivery: "queue",
        payload: { text: "Parked" },
        time: { created: 4 },
      },
    ];
  };
  const server = Bun.serve({
    hostname: "127.0.0.1",
    port: 0,
    async fetch(request) {
      const url = new URL(request.url);
      const path = url.pathname;
      if (path === "/api/event")
        return new Response(
          new ReadableStream<Uint8Array>({
            start(controller) {
              stream = controller;
              push({ id: "connected", type: "server.connected", data: {} });
            },
          }),
          { headers: { "Content-Type": "text/event-stream" } },
        );
      if (path === "/api/info")
        return Response.json({ version: "2.0.24", pid: 42, urls: [], paths: { tmp: "/tmp" } });
      if (path.endsWith("/migration/v1")) return Response.json({ status: "completed" });
      if (path === "/api/location")
        return Response.json({
          directory: ref.workingDirectory,
          project: { id: "project-1", directory: "/repo", canonical: "/repo" },
        });
      if (path === "/api/session/active")
        return Response.json({
          data: Object.fromEntries(
            Object.keys(sessions).flatMap((id) => (sessions[id]!.running ? [[id, {}]] : [])),
          ),
        });
      if (path === "/api/session")
        return page(
          Object.keys(sessions)
            .filter((id) => sessions[id]!.parentID === url.searchParams.get("parentID"))
            .map(detail),
        );
      if (path.endsWith("/log"))
        return new Response('data: {"type":"log.synced","aggregateID":"a"}\n\n', {
          headers: { "Content-Type": "text/event-stream" },
        });
      if (path.startsWith("/api/experimental/mcp/")) mcpInstalled = true;
      if (path === "/api/mcp")
        return Response.json({
          location: { directory: ref.workingDirectory },
          data: mcpInstalled ? [{ name: "openducktor", status: { status: "connected" } }] : [],
        });
      const [, id = "", rest] = /^\/api\/session\/([^/]+)(?:\/(.+))?$/.exec(path) ?? [];
      if (request.method === "GET" && id && rest === undefined) {
        reads.push(id);
        const hold = holds.get(id);
        hold?.taken();
        await hold?.until;
        return sessions[id]
          ? Response.json({ data: detail(id) })
          : Response.json({ _tag: "SessionNotFoundError", message: "Not found" }, { status: 404 });
      }
      if (rest === "message") return page(sessions[id] ? messages(id) : []);
      if (rest === "inbox") return Response.json({ data: sessions[id] ? inbox(id) : [] });
      if (request.method !== "GET") return new Response(null, { status: 204 });
      return Response.json({ data: [] });
    },
  });
  /** Holds the next read of a session until the test continues it. */
  const hold = (id: string) => {
    const taken = Promise.withResolvers<void>();
    const until = Promise.withResolvers<void>();
    holds.set(id, { taken: taken.resolve, until: until.promise });
    return {
      taken: taken.promise,
      release: () => {
        holds.delete(id);
        until.resolve();
      },
    };
  };
  const durable = (aggregateID: string, seq: number) => ({
    id: `evt_${aggregateID}_${seq}`,
    created: 10 + seq,
    durable: { aggregateID, seq, version: 1 as const },
  });
  return { server, sessions, reads, push, hold, durable };
};

const prepareHost = async (native: ReturnType<typeof createNativeServer>) => {
  const changes: AgentSessionLiveAdapterChange[] = [];
  const listeners = new Set<() => void>();
  const lifecycle = createLifecycle(changes);
  const prepared = await Effect.runPromise(
    createTestOpenCodeLiveSessionAdapterPreparer({
      resolveWorkflowRolePolicy: builtinWorkflowRolePolicy,
      liveSessionLifecycle: lifecycle,
      prepareRuntime: async (input) => {
        const prepare = createPrepareOpencodeSessionRuntime({
          resolveWorkflowRolePolicy: builtinWorkflowRolePolicy,
          resolveCreationSettings: async () => ({ defaults: [], role: [] }),
          globalConfigDirectory: "/home/user/.config/opencode",
          resolveMcpServerConfig: async () => ({ command: ["test-bridge"], environment: {} }),
          readDirectory: async (_directory, read) => read(),
        });
        const opened = await prepare(input);
        return {
          ...opened,
          startForwarding: (listener) =>
            opened.startForwarding(async (signal) => {
              await listener(signal);
              for (const notify of listeners) notify();
            }),
        };
      },
    })({ ...runtime, runtimeRoute: { type: "local_http", endpoint: native.server.url.origin } }),
  );
  await Effect.runPromise(prepared.startForwarding());
  const { adapter } = prepared;
  let notices = 0;
  const snapshots = async () =>
    Object.fromEntries(
      (await Effect.runPromise(adapter.listSnapshots())).map((snapshot) => [
        snapshot.ref.externalSessionId,
        snapshot,
      ]),
    );
  return {
    adapter,
    changes,
    snapshots,
    refresh: (ids: string[]) => Effect.runPromise(adapter.refreshSnapshots!(scope, ids.map(root))),
    titles: async () =>
      Object.fromEntries(
        Object.entries(await snapshots()).map(([id, snapshot]) => [id, snapshot.title]),
      ),
    /** Resolves at the next signal of the runtime that makes the check true. */
    until: async (check: () => Promise<boolean>) => {
      while (!(await check())) {
        const next = Promise.withResolvers<void>();
        listeners.add(next.resolve);
        await next.promise;
        listeners.delete(next.resolve);
      }
    },
    /** Waits until the host applied every earlier event. */
    settle: async () => {
      const message = `Settled ${++notices}`;
      const done = Promise.withResolvers<void>();
      const check = () => {
        if (
          changes.some((change) => change.type === "runtime_notice" && change.message === message)
        )
          done.resolve();
      };
      listeners.add(check);
      native.push({
        id: message,
        created: 1,
        type: "tui.toast.show",
        data: { message, variant: "warning" },
      });
      await done.promise;
      listeners.delete(check);
    },
    release: async () => {
      await Effect.runPromise(prepared.discard()).catch(() => undefined);
      await native.server.stop(true);
    },
  };
};

const started = (sessionID: string): NativeEvent => ({
  id: `evt_started_${sessionID}`,
  created: 10,
  type: "session.execution.started",
  durable: { aggregateID: sessionID, seq: 1, version: 1 },
  data: { sessionID },
});

test("shows a new session before it reads the other sessions again", async () => {
  const native = createNativeServer({
    a: { title: "A" },
    b: { title: "B" },
    new: { title: "New" },
  });
  const host = await prepareHost(native);
  try {
    await host.refresh(["a", "b"]);
    const held = native.hold("a");
    const refreshing = host.refresh(["a", "b", "new"]);
    await held.taken;
    expect(await host.titles()).toEqual({ a: "A", b: "B", new: "New" });
    held.release();
    await refreshing;
    expect(native.reads).toEqual(["a", "b", "new", "a", "b"]);
  } finally {
    await host.release();
  }
});

test("publishes a live event between the reads of two sessions", async () => {
  const native = createNativeServer({ a: { title: "A" }, b: { title: "B" }, c: { title: "C" } });
  const host = await prepareHost(native);
  try {
    await host.refresh(["a", "b", "c"]);
    const first = native.hold("a");
    const second = native.hold("b");
    const refreshing = host.refresh(["a", "b", "c"]);
    await first.taken;
    native.sessions.c!.running = true;
    native.push(started("c"));
    // The event reaches the runtime while it reads the first session.
    await Bun.sleep(5);
    first.release();
    await second.taken;
    await host.until(async () => (await host.snapshots()).c?.activity === "running");
    second.release();
    await refreshing;
    expect((await host.snapshots()).c?.activity).toBe("running");
  } finally {
    await host.release();
  }
});

test("applies a revert that commits before the read of its session", async () => {
  const native = createNativeServer({ a: { title: "A" }, b: { title: "B", tokens: 100 } });
  const host = await prepareHost(native);
  try {
    await host.refresh(["a", "b"]);
    const held = native.hold("a");
    const refreshing = host.refresh(["a", "b"]);
    await held.taken;
    delete native.sessions.b!.tokens;
    native.push({
      id: "evt_committed",
      created: 10,
      type: "session.revert.committed",
      durable: { aggregateID: "b", seq: 1, version: 1 },
      data: { sessionID: "b", to: "msg_b" },
    });
    // The event reaches the runtime while it reads the first session.
    await Bun.sleep(5);
    held.release();
    await refreshing;
    await host.settle();
    expect((await host.snapshots()).b?.statusUnavailableReason).toBeUndefined();
  } finally {
    await host.release();
  }
});

test("repairs each change that OpenCode sent no event for", async () => {
  const native = createNativeServer({
    renamed: { title: "Old title" },
    compacted: { title: "Compacted", tokens: 9_000 },
    cancelled: { title: "Cancelled", parked: "msg_parked" },
    ended: { title: "Ended", running: true },
    parent: { title: "Parent" },
    child: { title: "Child", parentID: "parent" },
    deleted: { title: "Deleted" },
  });
  const roots = ["renamed", "compacted", "cancelled", "ended", "parent", "deleted"];
  const host = await prepareHost(native);
  try {
    await host.refresh(roots);
    expect(Object.keys(await host.snapshots())).toHaveLength(7);
    native.sessions.renamed!.title = "New title";
    native.sessions.compacted!.tokens = 100;
    delete native.sessions.cancelled!.parked;
    native.sessions.ended!.running = false;
    delete native.sessions.child;
    delete native.sessions.deleted;
    native.sessions.late = { title: "Late child", parentID: "parent" };
    await host.refresh(roots);
    await host.settle();
    const snapshots = await host.snapshots();
    expect(snapshots.renamed?.title).toBe("New title");
    expect(snapshots.compacted?.contextUsage?.totalTokens).toBe(100);
    expect(snapshots.ended?.activity).toBe("idle");
    expect(snapshots.child).toBeUndefined();
    expect(snapshots.late?.parentExternalSessionId).toBe("parent");
    expect(snapshots.deleted?.statusUnavailableReason).toContain("Failed to refresh");
    expect(
      host.changes.flatMap((change) =>
        change.type === "transcript_event" && change.event.type === "transcript_retracted"
          ? change.event.messageIds
          : [],
      ),
    ).toEqual(["msg_parked"]);
  } finally {
    await host.release();
  }
});

test("keeps the sessions that still wait for their read, and removes an unlinked one", async () => {
  const native = createNativeServer({
    a: { title: "A" },
    a_child: { title: "Child of A", parentID: "a" },
    b: { title: "B" },
    b_child: { title: "Child of B", parentID: "b" },
    unlinked: { title: "Unlinked" },
  });
  const host = await prepareHost(native);
  try {
    await host.refresh(["a", "b", "unlinked"]);
    const held = native.hold("a");
    const refreshing = host.refresh(["a", "b"]);
    await held.taken;
    expect(Object.keys(await host.snapshots()).sort()).toEqual(["a", "a_child", "b", "b_child"]);
    held.release();
    await refreshing;
    expect(Object.keys(await host.snapshots()).sort()).toEqual(["a", "a_child", "b", "b_child"]);
  } finally {
    await host.release();
  }
});

test("does not remove a child whose parent the host does not show yet", async () => {
  const native = createNativeServer({
    a: { title: "A" },
    middle: { title: "Middle", parentID: "a" },
    b: { title: "B" },
  });
  const host = await prepareHost(native);
  try {
    await host.refresh(["a", "b"]);
    await host.refresh(["b"]);
    // OpenCode still runs the unlinked tree. Its new child is live, and the user opens the root.
    native.sessions.late = { title: "Late", parentID: "middle" };
    native.push({
      id: "evt_created_late",
      created: 10,
      type: "session.created",
      durable: { aggregateID: "late", seq: 1, version: 1 },
      data: {
        sessionID: "late",
        projectID: "project-1",
        parentID: "middle",
        location: { directory: ref.workingDirectory },
        slug: "late",
        version: "2.0.24",
      },
    });
    await host.settle();
    await Effect.runPromise(
      host.adapter.resumeSession({ ...root("a"), resumeMode: "reattach", systemPrompt: "Go" }),
    );
    expect(Object.keys(await host.snapshots()).sort()).toEqual(["a", "b", "late"]);
    host.changes.length = 0;
    await host.refresh(["b", "a"]);
    expect(host.changes.filter((change) => change.type === "session_removed")).toEqual([]);
    expect(Object.keys(await host.snapshots()).sort()).toEqual(["a", "b", "late", "middle"]);
  } finally {
    await host.release();
  }
});

test("does not remove a child that only a card of its parent shows", async () => {
  const native = createNativeServer({
    a: { title: "A" },
    b: { title: "B" },
    b_child: { title: "Child of B", parentID: "b" },
  });
  const host = await prepareHost(native);
  try {
    await host.refresh(["a", "b"]);
    await Effect.runPromise(host.adapter.releaseSession({ ...ref, externalSessionId: "b_child" }));
    const at = { assistantMessageID: "msg_card", id: "call_1", sessionID: "b" };
    const metadata = { sessionID: "b_child", status: "running" };
    const input = { agent: "research", description: "Look", prompt: "Look", background: true };
    const card: NativeEvent[] = [
      { ...native.durable("b", 1), type: "session.execution.started", data: { sessionID: "b" } },
      {
        ...native.durable("b", 2),
        type: "session.step.started",
        data: {
          assistantMessageID: "msg_card",
          sessionID: "b",
          agent: "build",
          model,
          started: 10,
        },
      },
      {
        ...native.durable("b", 3),
        type: "session.tool.input.started",
        data: { ...at, name: "subagent" },
      },
      {
        ...native.durable("b", 4),
        type: "session.tool.input.ended",
        data: { ...at, text: JSON.stringify(input) },
      },
      {
        ...native.durable("b", 5),
        type: "session.tool.called",
        data: { ...at, input, executed: false },
      },
      {
        ...native.durable("b", 6),
        durable: { aggregateID: "b", seq: 6, version: 2 },
        type: "session.tool.success",
        data: { ...at, metadata, content: [{ type: "text", text: "Started" }], executed: false },
      },
    ];
    for (const event of card) native.push(event);
    await host.settle();
    expect(Object.keys(await host.snapshots()).sort()).toEqual(["a", "b", "b_child"]);
    host.changes.length = 0;
    await host.refresh(["a", "b"]);
    expect(host.changes.filter((change) => change.type === "session_removed")).toEqual([]);
    expect((await host.titles()).b_child).toBe("Child of B");
  } finally {
    await host.release();
  }
});

test("reports the failure of one session, and refreshes the others", async () => {
  const native = createNativeServer({ a: { title: "A" }, b: { title: "B" }, c: { title: "C" } });
  const host = await prepareHost(native);
  try {
    await host.refresh(["a", "b", "c"]);
    delete native.sessions.b;
    native.sessions.c!.title = "C again";
    host.changes.length = 0;
    await host.refresh(["a", "b", "c"]);
    expect(host.changes.flatMap((change) => (change.type === "fault" ? [change.ref] : []))).toEqual(
      [expect.objectContaining({ externalSessionId: "b" })],
    );
    expect(await host.titles()).toEqual({ a: "A", b: "B", c: "C again" });
  } finally {
    await host.release();
  }
});

test("does not bring back a session that was released during the refresh", async () => {
  const native = createNativeServer({ a: { title: "A" }, b: { title: "B" } });
  const host = await prepareHost(native);
  try {
    await host.refresh(["a", "b"]);
    native.reads.length = 0;
    const held = native.hold("a");
    const refreshing = host.refresh(["a", "b"]);
    await held.taken;
    // An archive holds the gate of the worktree. It must not wait for the refresh.
    await Effect.runPromise(host.adapter.releaseSession({ ...ref, externalSessionId: "b" }));
    held.release();
    await refreshing;
    expect(await host.titles()).toEqual({ a: "A" });
    expect(native.reads).toEqual(["a"]);
  } finally {
    await host.release();
  }
});

test("keeps a session that started during the refresh", async () => {
  const native = createNativeServer({ a: { title: "A" }, b: { title: "B" }, c: { title: "C" } });
  const host = await prepareHost(native);
  try {
    await host.refresh(["a", "b"]);
    const held = native.hold("a");
    const refreshing = host.refresh(["a", "b"]);
    await held.taken;
    const resuming = Effect.runPromise(
      host.adapter.resumeSession({ ...root("c"), resumeMode: "reattach", systemPrompt: "Go" }),
    );
    held.release();
    await Promise.all([refreshing, resuming]);
    expect(await host.titles()).toEqual({ a: "A", b: "B", c: "C" });
  } finally {
    await host.release();
  }
});

test("reads a linked child once, with its parent", async () => {
  const native = createNativeServer({
    parent: { title: "Parent" },
    child: { title: "Child", parentID: "parent" },
  });
  const host = await prepareHost(native);
  try {
    await host.refresh(["parent"]);
    native.reads.length = 0;
    await host.refresh(["parent", "child"]);
    expect(native.reads).toEqual(["parent", "child"]);
    expect((await host.snapshots()).child?.parentExternalSessionId).toBe("parent");
  } finally {
    await host.release();
  }
});

test("reads only the imported session when an import attaches it", async () => {
  const native = createNativeServer({
    a: { title: "A" },
    b: { title: "B" },
    new: { title: "New" },
  });
  const host = await prepareHost(native);
  try {
    await host.refresh(["a", "b"]);
    const source = await Effect.runPromise(host.adapter.sessionImport.inspectSession(root("new")));
    native.reads.length = 0;
    await Effect.runPromise(source.attach);
    expect(new Set(native.reads)).toEqual(new Set(["new"]));
    expect(await host.titles()).toEqual({ a: "A", b: "B", new: "New" });
  } finally {
    await host.release();
  }
});

test("stops the refresh when the runtime is released", async () => {
  const native = createNativeServer({ a: { title: "A" }, b: { title: "B" } });
  const host = await prepareHost(native);
  try {
    await host.refresh(["a", "b"]);
    native.reads.length = 0;
    const held = native.hold("a");
    const refreshing = host.refresh(["a", "b"]).catch((cause: unknown) => cause);
    await held.taken;
    const releasing = Effect.runPromise(host.adapter.releaseRuntime());
    held.release();
    await releasing;
    expect(String(await refreshing)).toContain("released");
    expect(native.reads).toEqual(["a"]);
  } finally {
    await host.release();
  }
});
