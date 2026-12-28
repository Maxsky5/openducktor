import { expect, test } from "bun:test";
import {
  createPrepareOpencodeSessionRuntime,
  type OpencodeStreamEventLog,
} from "@openducktor/adapters-opencode-sdk";
import { Effect, Fiber } from "effect";
import { z } from "zod";
import { HostOperationError } from "../../effect/host-errors";
import {
  AgentSessionLiveRegistration,
  type AgentSessionLiveAdapterChange,
} from "../../ports/agent-session-live-adapter-port";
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
  /** The last turn ended. OpenCode can still list the session as running for a moment. */
  ended?: boolean;
  /** The context use of the last reply. */
  tokens?: number;
  parked?: string;
  /** The IDs of the approvals and the questions that wait. */
  approvals?: string[];
  questions?: string[];
  /** Each read of the session fails. */
  failing?: boolean;
  /** Only the first read of the session succeeds. */
  failsAgain?: boolean;
  /** The source of a fork. */
  fork?: { sessionID: string };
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
    fork: sessions[id]!.fork,
    location: { directory: ref.workingDirectory },
    time: { created: 1, updated: 2, busy: 2, idle: sessions[id]!.ended ? 3 : undefined },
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
      if (path === "/api/session" && request.method === "GET")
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
      // OpenCode saves a new session or a fork before it answers.
      const created = /^\/api\/session(?:\/([^/]+)\/fork)?$/.exec(path);
      if (request.method === "POST" && created) {
        const source = created[1];
        sessions.ses_new = source
          ? { title: "New", fork: { sessionID: source } }
          : { title: "New" };
        return Response.json({ data: detail("ses_new") });
      }
      const [, id = "", rest] = /^\/api\/session\/([^/]+)(?:\/(.+))?$/.exec(path) ?? [];
      if (request.method === "GET" && id && rest === undefined) {
        reads.push(id);
        const again = reads.filter((read) => read === id).length > 1;
        const fails = sessions[id]?.failing || (sessions[id]?.failsAgain && again);
        const answer = fails
          ? Response.json({ message: "Not available" }, { status: 503 })
          : sessions[id]
            ? Response.json({ data: detail(id) })
            : Response.json(
                { _tag: "SessionNotFoundError", message: "Not found" },
                { status: 404 },
              );
        const hold = holds.get(id);
        holds.delete(id);
        hold?.taken();
        await hold?.until;
        return answer;
      }
      if (rest === "message") {
        const answer = page(sessions[id] ? messages(id) : []);
        const hold = holds.get(`${id}/message`);
        holds.delete(`${id}/message`);
        hold?.taken();
        await hold?.until;
        return answer;
      }
      if (request.method === "PATCH") {
        const { title } = z.object({ title: z.string().optional() }).parse(await request.json());
        if (title) sessions[id]!.title = title;
      }
      if (rest?.endsWith("/reply")) sessions[id]!.approvals = [];
      if (rest === "inbox") return Response.json({ data: sessions[id] ? inbox(id) : [] });
      if (rest === "permission")
        return Response.json({
          data: (sessions[id]?.approvals ?? []).map((approval) => ({
            id: approval,
            sessionID: id,
            action: "shell",
            resources: ["ls"],
          })),
        });
      if (rest === "form")
        return Response.json({
          data: (sessions[id]?.questions ?? []).map((question) => ({
            id: question,
            sessionID: id,
            title: "Continue?",
            fields: [{ key: "answer", type: "string", title: "Answer" }],
          })),
        });
      if (rest === "prompt") {
        const { id: messageID } = z.object({ id: z.string() }).parse(await request.json());
        return Response.json({
          data: {
            id: messageID,
            sessionID: id,
            type: "user",
            payload: { text: "Next" },
            delivery: "queue",
            time: { created: 20 },
          },
        });
      }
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
  const publication = {
    fails: (_change: AgentSessionLiveAdapterChange): boolean => false,
    waits: (_changes: readonly AgentSessionLiveAdapterChange[]): Promise<void> | undefined =>
      undefined,
  };
  const lifecycle: ReturnType<typeof createLifecycle> = {
    ...createLifecycle(changes),
    createRuntimeRegistration: (binding) =>
      new AgentSessionLiveRegistration(binding, (mutation) =>
        mutation.pipe(
          Effect.tap((result) => Effect.promise(async () => publication.waits(result.changes))),
          Effect.flatMap((result) => {
            if (result.changes.some(publication.fails))
              return Effect.fail(
                new HostOperationError({ operation: "test.publish", message: "Cannot publish" }),
              );
            changes.push(...result.changes);
            return Effect.succeed(result.value);
          }),
        ),
      ),
  };
  const prepared = await Effect.runPromise(
    createTestOpenCodeLiveSessionAdapterPreparer({
      resolveWorkflowRolePolicy: builtinWorkflowRolePolicy,
      liveSessionLifecycle: lifecycle,
      prepareRuntime: async (input) => {
        const prepare = createPrepareOpencodeSessionRuntime({
          resolveWorkflowRolePolicy: builtinWorkflowRolePolicy,
          resolveCreationSettings: async () => ({ defaults: [], role: [] }),
          globalConfigDirectory: "/home/user/.config/opencode",
          resolveMcpServerConfig: async () => ({
            environment: { ODT_HOST_URL: "http://127.0.0.1:4100", ODT_HOST_TOKEN: "token-1" },
          }),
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
    publication,
    snapshots,
    /**
     * Queues three signals. The commit of the second one waits until the test continues it, so the
     * commits of new sessions come between two signals of the runtime.
     */
    holdSignals: () => {
      const taken = Promise.withResolvers<void>();
      const until = Promise.withResolvers<void>();
      const isSecond = (change: AgentSessionLiveAdapterChange) =>
        change.type === "runtime_notice" && change.message === "Notice 2";
      publication.waits = (committed) => {
        if (!committed.some(isSecond)) return undefined;
        taken.resolve();
        return until.promise;
      };
      for (const count of [1, 2, 3])
        native.push({
          id: `evt_notice_${count}`,
          created: 1,
          type: "tui.toast.show",
          data: { message: `Notice ${count}`, variant: "warning" },
        });
      return { taken: taken.promise, release: until.resolve };
    },
    refresh: (ids: readonly string[]) =>
      Effect.runPromise(adapter.refreshSnapshots!(scope, ids.map(root))),
    titles: async () =>
      Object.fromEntries(
        Object.entries(await snapshots()).map(([id, snapshot]) => [id, snapshot.title]),
      ),
    /** Resolves at the next signal of the runtime that makes the check true. */
    until: async (check: () => Promise<boolean>) => {
      for (;;) {
        // The listener comes first, so a signal during the check is not lost.
        const next = Promise.withResolvers<void>();
        listeners.add(next.resolve);
        try {
          if (await check()) return;
          await next.promise;
        } finally {
          listeners.delete(next.resolve);
        }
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

const execution = (sessionID: string, type: "started" | "succeeded", seq = 1): NativeEvent => ({
  id: `evt_${type}_${sessionID}`,
  created: 10 + seq,
  type: `session.execution.${type}`,
  durable: { aggregateID: sessionID, seq, version: 1 },
  data: { sessionID },
});

const createdChild = (sessionID: string, parentID: string): NativeEvent => ({
  id: `evt_created_${sessionID}`,
  created: 10,
  type: "session.created",
  durable: { aggregateID: sessionID, seq: 1, version: 1 },
  data: {
    sessionID,
    projectID: "project-1",
    parentID,
    location: { directory: ref.workingDirectory },
    slug: sessionID,
    version: "2.0.24",
  },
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
    native.push(execution("c", "started"));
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
    native.push(createdChild("late", "middle"));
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

test("shows an imported session first, and repairs the others at an import", async () => {
  const native = createNativeServer({ a: { title: "A" }, new: { title: "New" } });
  const host = await prepareHost(native);
  try {
    await host.refresh(["a"]);
    const source = await Effect.runPromise(host.adapter.sessionImport.inspectSession(root("new")));
    native.sessions.a!.title = "Renamed by another process";
    const held = native.hold("a");
    const attaching = Effect.runPromise(source.attach);
    await held.taken;
    expect(await host.titles()).toEqual({ a: "A", new: "New" });
    held.release();
    await attaching;
    expect(await host.titles()).toEqual({ a: "Renamed by another process", new: "New" });
  } finally {
    await host.release();
  }
});

test("keeps a turn ended that ends before the read of its session", async () => {
  const native = createNativeServer({
    a: { title: "A" },
    b: { title: "B", running: true },
    middle: { title: "Middle" },
  });
  const roots = ["a", "middle", "b"];
  const host = await prepareHost(native);
  try {
    await Effect.runPromise(
      host.adapter.resumeSession({ ...root("b"), resumeMode: "reattach", systemPrompt: "Go" }),
    );
    await host.refresh(roots);
    expect((await host.snapshots()).b?.activity).toBe("running");
    const first = native.hold("a");
    const second = native.hold("middle");
    const refreshing = host.refresh(roots);
    await first.taken;
    // OpenCode stores the end, publishes it, and then removes the session from its active list.
    native.sessions.b!.ended = true;
    native.push(execution("b", "succeeded"));
    await Bun.sleep(5);
    first.release();
    await second.taken;
    await host.until(async () => (await host.snapshots()).b?.activity === "idle");
    second.release();
    await refreshing;
    expect((await host.snapshots()).b?.activity).toBe("idle");
    // The runtime also takes the next turn.
    native.sessions.b!.running = false;
    await Effect.runPromise(
      host.adapter.sendUserMessage({
        ...root("b"),
        delivery: "new_turn",
        parts: [{ kind: "text", text: "Next" }],
      }),
    );
  } finally {
    await host.release();
  }
});

test("starts a turn again that started after an end during the refresh", async () => {
  const native = createNativeServer({ a: { title: "A" }, b: { title: "B", running: true } });
  const host = await prepareHost(native);
  try {
    await host.refresh(["a", "b"]);
    const held = native.hold("a");
    const refreshing = host.refresh(["a", "b"]);
    await held.taken;
    native.push(execution("b", "succeeded"));
    native.push(execution("b", "started", 2));
    await Bun.sleep(5);
    held.release();
    await refreshing;
    expect((await host.snapshots()).b?.activity).toBe("running");
    const refusal = await Effect.runPromise(
      host.adapter.sendUserMessage({
        ...root("b"),
        delivery: "new_turn",
        parts: [{ kind: "text", text: "Next" }],
      }),
    ).catch(String);
    expect(refusal).toContain("still working");
  } finally {
    await host.release();
  }
});

type Host = Awaited<ReturnType<typeof prepareHost>>;
const launch = { ...root("ses_new"), systemPrompt: "Go" };
/** The ways in which the live list gets a session during a refresh. */
const additions = {
  start: async ({ adapter }: Host) => {
    await Effect.runPromise(adapter.startSession(launch));
  },
  fork: async ({ adapter }: Host) => {
    await Effect.runPromise(adapter.forkSession({ ...launch, parentExternalSessionId: "a" }));
  },
  open: async ({ adapter }: Host) => {
    await Effect.runPromise(adapter.resumeSession({ ...launch, resumeMode: "reattach" }));
  },
  import: async ({ adapter }: Host) => {
    const source = await Effect.runPromise(adapter.sessionImport.inspectSession(root("ses_new")));
    await Effect.runPromise(source.attach);
  },
};
const added = ["start", "fork", "open", "import"] as const;
const turns = ["first", "later"] as const;

/** Refreshes a workspace, and runs the change after the runtime listed the links of one turn. */
const changeInTurn = async (
  native: ReturnType<typeof createNativeServer>,
  host: Host,
  turn: (typeof turns)[number],
  change: () => Promise<void>,
  heldRead = turn === "later" ? "b" : "fresh",
  linkedBefore = ["a", "b"],
) => {
  await host.refresh(linkedBefore);
  host.changes.length = 0;
  const before = turn === "later" ? native.hold("a") : undefined;
  const during = native.hold(heldRead);
  let refreshing: Promise<void> | undefined;
  if (before) {
    refreshing = host.refresh(["a", "b"]);
    await before.taken;
  }
  const signals = host.holdSignals();
  if (!before) await signals.taken;
  await Bun.sleep(5);
  before?.release();
  refreshing ??= host.refresh(["a", "b", "fresh"]);
  await during.taken;
  await signals.taken;
  const changing = change();
  await Bun.sleep(5);
  signals.release();
  await Bun.sleep(5);
  during.release();
  await Promise.all([refreshing, changing]);
  await host.settle();
};

test.each(added.flatMap((way) => turns.map((turn) => ({ way, turn }))))(
  "keeps a session that a $way adds during the $turn turn, also with a slow commit",
  async ({ way, turn }) => {
    const native = createNativeServer({
      a: { title: "A" },
      b: { title: "B" },
      fresh: { title: "Fresh" },
      ses_new: { title: "New" },
    });
    const host = await prepareHost(native);
    try {
      await changeInTurn(native, host, turn, () => additions[way](host));
      expect((await host.titles()).ses_new).toBe("New");
      expect(host.changes.filter((change) => change.type === "session_removed")).toEqual([]);
    } finally {
      await host.release();
    }
  },
);

test.each(turns)("keeps a child that starts during the %s turn", async (turn) => {
  const native = createNativeServer({
    a: { title: "A" },
    b: { title: "B" },
    fresh: { title: "Fresh" },
  });
  const host = await prepareHost(native);
  try {
    await changeInTurn(native, host, turn, async () => {
      native.sessions.child = { title: "Child", parentID: "a" };
      native.push({
        ...native.durable("child", 1),
        type: "session.created",
        data: {
          sessionID: "child",
          projectID: "project-1",
          parentID: "a",
          location: { directory: ref.workingDirectory },
          slug: "child",
          version: "2.0.24",
        },
      });
    });
    expect((await host.snapshots()).child?.parentExternalSessionId).toBe("a");
    expect(host.changes.filter((change) => change.type === "session_removed")).toEqual([]);
  } finally {
    await host.release();
  }
});

test.each(turns)(
  "removes a session that starts during the %s turn and is then released",
  async (turn) => {
    const native = createNativeServer({
      a: { title: "A" },
      b: { title: "B" },
      fresh: { title: "Fresh" },
      ses_new: { title: "New" },
    });
    const host = await prepareHost(native);
    try {
      await changeInTurn(native, host, turn, async () => {
        await additions.start(host);
        await Effect.runPromise(
          host.adapter.releaseSession({ ...ref, externalSessionId: "ses_new" }),
        );
      });
      expect((await host.titles()).ses_new).toBeUndefined();
      expect(host.changes.filter((change) => change.type === "session_removed")).toHaveLength(1);
    } finally {
      await host.release();
    }
  },
);

const commands = {
  "context load": async ({ adapter }: Host, native: ReturnType<typeof createNativeServer>) => {
    native.sessions.b!.tokens = 123;
    const loaded = await Effect.runPromise(adapter.loadContext(root("b")));
    expect(loaded?.totalTokens).toBe(123);
  },
  rename: async ({ adapter }: Host) => {
    const session = { ...ref, externalSessionId: "b" };
    await Effect.runPromise(adapter.updateSessionTitle({ ...session, title: "Renamed" }));
  },
  answer: async ({ adapter, snapshots }: Host) => {
    const [approval] = (await snapshots()).b!.pendingApprovals;
    const request = { ...ref, externalSessionId: "b", requestId: approval!.requestId };
    await Effect.runPromise(adapter.replyApproval({ ...request, outcome: "approve_once" }));
  },
};

test.each([
  {
    command: "context load",
    heldRead: "b/message",
    expected: { contextUsage: { totalTokens: 123 } },
  },
  { command: "rename", heldRead: "b", expected: { title: "Renamed" } },
  {
    command: "answer",
    heldRead: "b/message",
    expected: { activity: "running", pendingApprovals: [] },
  },
] as const)(
  "keeps the result of a $command that comes after the native read of its session",
  async ({ command, heldRead, expected }) => {
    const native = createNativeServer({
      a: { title: "A" },
      b: { title: "B", running: true, approvals: ["per_1"] },
    });
    const host = await prepareHost(native);
    try {
      // OpenCode already answered the read of the title or of the approvals.
      await changeInTurn(native, host, "later", () => commands[command](host, native), heldRead);
      expect((await host.snapshots()).b).toMatchObject(expected);
    } finally {
      await host.release();
    }
  },
);

test("keeps a session that is opened again without a change after its link is gone", async () => {
  const native = createNativeServer({
    a: { title: "A" },
    b: { title: "B" },
    fresh: { title: "Fresh" },
    ses_new: { title: "New" },
  });
  const host = await prepareHost(native);
  try {
    const open = () => additions.open(host);
    await changeInTurn(native, host, "first", open, "fresh", ["a", "b", "ses_new"]);
    expect((await host.titles()).ses_new).toBe("New");
    expect(host.changes.filter((change) => change.type === "session_removed")).toEqual([]);
  } finally {
    await host.release();
  }
});

test("reads a session again after a context load during its turn", async () => {
  const native = createNativeServer({ a: { title: "A" }, b: { title: "B" } });
  const host = await prepareHost(native);
  try {
    const load = async () => {
      await commands["context load"](host, native);
      native.sessions.b!.title = "Renamed elsewhere";
    };
    await changeInTurn(native, host, "later", load, "b/message");
    expect((await host.snapshots()).b).toMatchObject({
      title: "Renamed elsewhere",
      contextUsage: { totalTokens: 123 },
    });
  } finally {
    await host.release();
  }
});

test("reads a session tree again after a change of a child during its turn", async () => {
  const native = createNativeServer({
    b: { title: "B" },
    child: { title: "Child", parentID: "b" },
  });
  const host = await prepareHost(native);
  try {
    await host.refresh(["b"]);
    const held = native.hold("child/message");
    const refreshing = host.refresh(["b"]);
    await held.taken;
    native.sessions.child = { title: "Renamed elsewhere", parentID: "b", tokens: 123 };
    await Effect.runPromise(host.adapter.loadContext(root("child")));
    held.release();
    await refreshing;
    expect((await host.snapshots()).child).toMatchObject({
      title: "Renamed elsewhere",
      contextUsage: { totalTokens: 123 },
    });
  } finally {
    await host.release();
  }
});

test("applies the first read of a new child before the result of a later read", async () => {
  const native = createNativeServer({ b: { title: "B" }, fresh: { title: "Fresh" } });
  const host = await prepareHost(native);
  const add = (id: string) => {
    native.sessions[id] = { title: "New child", parentID: "b" };
    native.push(createdChild(id, "b"));
    return native.hold(`${id}/message`);
  };
  try {
    await host.refresh(["b"]);
    const first = native.hold("fresh");
    const refreshing = host.refresh(["b", "fresh"]);
    await first.taken;
    // The adapter reads each new child for its first event. The host is slow to apply the second.
    const early = add("early");
    const signals = host.holdSignals();
    const child = add("child");
    await Bun.sleep(5);
    first.release();
    await early.taken;
    await Bun.sleep(5);
    early.release();
    await child.taken;
    native.sessions.child!.title = "Renamed elsewhere";
    child.release();
    const turn = native.hold("child/message");
    await Promise.all([turn.taken, signals.taken]);
    turn.release();
    await Bun.sleep(5);
    signals.release();
    await refreshing;
    await host.settle();
    const titles = host.changes.flatMap((change) =>
      change.type === "session_upsert" && change.snapshot.ref.externalSessionId === "child"
        ? [change.snapshot.title]
        : [],
    );
    expect(titles).toEqual(["New child", "Renamed elsewhere"]);
  } finally {
    await host.release();
  }
});

test.each([
  { shown: "root", id: "fresh", type: "started" },
  { shown: "root", id: "fresh", type: "succeeded" },
  { shown: "child", id: "child", type: "started" },
  { shown: "child", id: "child", type: "succeeded" },
] as const)(
  "shows the status of a new $shown whose turn $type during its first read",
  async ({ id, type }) => {
    const running = type === "started";
    const native = createNativeServer({
      a: { title: "A" },
      fresh: { title: "Fresh", running: !running },
      child: { title: "Child", parentID: "fresh", running: !running },
    });
    const host = await prepareHost(native);
    try {
      await host.refresh(["a"]);
      const held = native.hold(`${id}/message`);
      const refreshing = host.refresh(["a", "fresh"]);
      await held.taken;
      // OpenCode already listed the running turns for this read.
      await Bun.sleep(5);
      Object.assign(native.sessions[id]!, { running, ended: !running });
      native.push(execution(id, type));
      await Bun.sleep(5);
      held.release();
      await refreshing;
      await host.settle();
      expect((await host.snapshots())[id]?.activity).toBe(running ? "running" : "idle");
    } finally {
      await host.release();
    }
  },
);

test("removes a new session that OpenCode deleted during its first read", async () => {
  const native = createNativeServer({ a: { title: "A" }, fresh: { title: "Fresh" } });
  const host = await prepareHost(native);
  try {
    await host.refresh(["a"]);
    const held = native.hold("fresh/message");
    const refreshing = host.refresh(["a", "fresh"]);
    await held.taken;
    delete native.sessions.fresh;
    native.push({
      ...native.durable("fresh", 1),
      durable: { aggregateID: "fresh", seq: 1, version: 2 },
      type: "session.deleted",
      data: { sessionID: "fresh" },
    });
    await Bun.sleep(5);
    held.release();
    await refreshing;
    await host.settle();
    expect(await host.titles()).toEqual({ a: "A" });
  } finally {
    await host.release();
  }
});

test("applies the later events after a refresh was canceled during its read", async () => {
  const native = createNativeServer({ a: { title: "A" }, fresh: { title: "Fresh" } });
  const host = await prepareHost(native);
  try {
    await host.refresh(["a"]);
    const held = native.hold("fresh");
    const roots = ["a", "fresh"].map(root);
    const refreshing = Effect.runFork(host.adapter.refreshSnapshots!(scope, roots));
    await held.taken;
    await Effect.runPromise(Fiber.interrupt(refreshing));
    native.push(execution("a", "started"));
    held.release();
    await host.settle();
    expect((await host.snapshots()).a?.activity).toBe("running");
  } finally {
    await host.release();
  }
});

test("reads a session that changes in each read twice at most", async () => {
  const native = createNativeServer({ a: { title: "A" }, b: { title: "B" } });
  const host = await prepareHost(native);
  try {
    await host.refresh(["a", "b"]);
    let held = native.hold("b/message");
    const refreshing = host.refresh(["a", "b"]);
    for (const title of ["First", "Second"]) {
      await held.taken;
      const session = { ...ref, externalSessionId: "b" };
      await Effect.runPromise(host.adapter.updateSessionTitle({ ...session, title }));
      held.release();
      // A third read would wait for ever.
      held = native.hold("b/message");
    }
    await refreshing;
    expect(await host.titles()).toEqual({ a: "A", b: "Second" });
  } finally {
    await host.release();
  }
});

test("removes a child that another process deleted after a live event of it", async () => {
  const native = createNativeServer({
    a: { title: "A" },
    b: { title: "B" },
    child: { title: "Child", parentID: "b" },
  });
  const host = await prepareHost(native);
  try {
    await host.refresh(["a", "b"]);
    const held = native.hold("a");
    const refreshing = host.refresh(["a", "b"]);
    await held.taken;
    // The approval needs a native read, so the turn of the parent waits behind both events.
    native.push({
      id: "evt_asked",
      created: 10,
      type: "permission.asked",
      data: { id: "per_a", sessionID: "a", action: "shell", resources: ["ls"] },
    });
    native.push(execution("child", "started"));
    delete native.sessions.child;
    await Bun.sleep(5);
    held.release();
    await refreshing;
    expect(Object.keys(await host.snapshots()).sort()).toEqual(["a", "b"]);
  } finally {
    await host.release();
  }
});

test("removes an unlinked session in a later turn when it changed before the first one", async () => {
  const native = createNativeServer({
    a: { title: "A" },
    b: { title: "B" },
    unlinked: { title: "Unlinked" },
  });
  const host = await prepareHost(native);
  try {
    await host.refresh(["a", "b", "unlinked"]);
    const signals = host.holdSignals();
    await signals.taken;
    native.push(execution("unlinked", "started"));
    await Bun.sleep(5);
    const refreshing = host.refresh(["a", "b"]);
    await Bun.sleep(5);
    signals.release();
    await refreshing;
    expect(await host.titles()).toEqual({ a: "A", b: "B" });
  } finally {
    await host.release();
  }
});

/** The sessions between the first one and the changed one. The turn after the event has its own case. */
const between = [
  { place: "in the next turn", middle: [] },
  { place: "in a later turn", middle: ["middle"] },
];

test.each(between)(
  "reads an approval that an interruption removed without an event, $place",
  async ({ middle }) => {
    const native = createNativeServer({
      a: { title: "A" },
      middle: { title: "Middle" },
      b: { title: "B", running: true, approvals: ["per_1"], tokens: 9_000 },
    });
    const roots = ["a", ...middle, "b"];
    const host = await prepareHost(native);
    try {
      await host.refresh(roots);
      expect((await host.snapshots()).b?.activity).toBe("waiting_for_permission");
      const held = native.hold("a");
      const refreshing = host.refresh(roots);
      await held.taken;
      native.sessions.b = { title: "Renamed elsewhere", tokens: 100, parked: "msg_parked" };
      // This event needs a native read, so the next turn waits behind it and the interruption.
      native.push({
        id: "evt_asked",
        created: 10,
        type: "permission.asked",
        data: { id: "per_a", sessionID: "a", action: "shell", resources: ["ls"] },
      });
      native.push({
        ...native.durable("b", 1),
        type: "session.execution.interrupted",
        data: { sessionID: "b", reason: "user" },
      });
      await Bun.sleep(5);
      held.release();
      await refreshing;
      const { b } = await host.snapshots();
      expect(b).toMatchObject({
        activity: "idle",
        pendingApprovals: [],
        title: "Renamed elsewhere",
      });
      expect(b?.contextUsage?.totalTokens).toBe(100);
      expect(
        host.changes.filter(
          (change) => change.type === "transcript_event" && change.event.type === "user_message",
        ),
      ).toHaveLength(1);
    } finally {
      await host.release();
    }
  },
);

test.each([
  { linked: ["parent", "child"], failing: false },
  { linked: ["child", "parent"], failing: false },
  { linked: ["parent", "child"], failing: true },
  { linked: ["child", "parent"], failing: true },
])(
  "reads a linked child once, listed as $linked, failing=$failing",
  async ({ linked, failing }) => {
    const native = createNativeServer({
      parent: { title: "Parent" },
      child: { title: "Child", parentID: "parent" },
    });
    const host = await prepareHost(native);
    try {
      await host.refresh(["parent"]);
      native.sessions.child = { title: "Child again", parentID: "parent", failing };
      host.changes.length = 0;
      native.reads.length = 0;
      await host.refresh(linked);
      expect(native.reads).toEqual(["parent", "child"]);
      expect((await host.snapshots()).child?.parentExternalSessionId).toBe("parent");
      expect(host.changes.filter((change) => change.type === "fault")).toHaveLength(
        failing ? 1 : 0,
      );
    } finally {
      await host.release();
    }
  },
);

test.each([{ linked: ["parent", "child"] }, { linked: ["child", "parent"] }])(
  "reads and publishes a linked child of a shown parent once when it is new, listed as $linked",
  async ({ linked }) => {
    const native = createNativeServer({ parent: { title: "Parent" } });
    const host = await prepareHost(native);
    try {
      await host.refresh(["parent"]);
      native.sessions.child = {
        title: "Child",
        parentID: "parent",
        parked: "msg_parked",
        failsAgain: true,
      };
      host.changes.length = 0;
      native.reads.length = 0;
      await host.refresh(linked);
      expect(native.reads).toEqual(["child", "parent"]);
      expect(host.changes).toMatchObject([
        {
          type: "session_upsert",
          snapshot: { ref: { externalSessionId: "child" }, parentExternalSessionId: "parent" },
        },
        { type: "transcript_event", event: { type: "user_message", messageId: "msg_parked" } },
      ]);
      expect((await host.snapshots()).child?.statusUnavailableReason).toBeUndefined();
    } finally {
      await host.release();
    }
  },
);

test("reports a linked child once at each refresh when no read of it succeeds", async () => {
  const native = createNativeServer({
    parent: { title: "Parent" },
    child: { title: "Child", parentID: "parent" },
  });
  const host = await prepareHost(native);
  try {
    await host.refresh(["parent"]);
    await Effect.runPromise(host.adapter.releaseSession({ ...ref, externalSessionId: "child" }));
    native.sessions.child!.failing = true;
    for (let count = 0; count < 2; count++) {
      host.changes.length = 0;
      native.reads.length = 0;
      await host.refresh(["child", "parent"]);
      expect(native.reads).toEqual(["child", "parent"]);
      expect(host.changes.filter((change) => change.type === "fault")).toHaveLength(1);
    }
  } finally {
    await host.release();
  }
});

test.each([{ linked: ["parent", "child"] }, { linked: ["child", "parent"] }])(
  "reports a missing linked child once, listed as $linked",
  async ({ linked }) => {
    const native = createNativeServer({
      parent: { title: "Parent" },
      child: { title: "Child", parentID: "parent" },
    });
    const host = await prepareHost(native);
    try {
      await host.refresh(linked);
      delete native.sessions.child;
      host.changes.length = 0;
      native.reads.length = 0;
      await host.refresh(linked);
      expect(native.reads).toEqual(["parent", "child"]);
      expect(host.changes.filter((change) => change.type === "fault")).toMatchObject([
        { ref: { externalSessionId: "child" } },
      ]);
    } finally {
      await host.release();
    }
  },
);

test("reads the other sessions when the publication of one fails, and returns the error", async () => {
  const native = createNativeServer({ a: { title: "A" }, b: { title: "B" }, c: { title: "C" } });
  const host = await prepareHost(native);
  try {
    await host.refresh(["a", "b", "c"]);
    for (const session of Object.values(native.sessions)) session.title += " again";
    host.publication.fails = (change) =>
      change.type === "session_upsert" && change.snapshot.ref.externalSessionId === "a";
    const failure = await host.refresh(["a", "b", "c"]).catch(String);
    expect(failure).toContain("Cannot publish");
    expect(await host.titles()).toEqual({ a: "A again", b: "B again", c: "C again" });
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
