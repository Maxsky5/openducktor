import type { SessionInboxInfo, SessionInfo, V2Event } from "@opencode/client";
import { AgentSessionTurnActiveError } from "@openducktor/core";
import { expect, test } from "bun:test";
import type { OpencodeSessionRuntimeSignal } from "./opencode-session-runtime-signals";
import { type FixtureDirectories, prepareFixture } from "./opencode-v2-live.test-support";
import { location, ref, response, session, type NativeRequest } from "./opencode-v2.test-support";

const sessionScope = { kind: "repository" as const, workspaceId: "repo" };
const root = (externalSessionId: string) => ({ ...ref, externalSessionId, sessionScope });
const idle = { running: false, approvals: [] };
const running = { running: true, approvals: [] };
/** The conversations that the caller shows as idle. */
const current = (...ids: string[]) => new Map(ids.map((id) => [id, idle] as const));

/** A native server with the listed conversations. A test changes them between reads. */
const createNative = (
  details: SessionInfo[],
  override?: (request: NativeRequest) => Response | Promise<Response> | undefined,
  directories?: FixtureDirectories,
) => {
  const sessions = new Map(details.map((detail) => [detail.id, detail] as const));
  const inboxes = new Map<string, SessionInboxInfo[]>();
  const fixture = prepareFixture(
    (request) => {
      const overridden = override?.(request);
      if (overridden) return overridden;
      const { url, method } = request;
      if (method !== "GET") return undefined;
      if (url.pathname === "/api/session")
        return Response.json({
          data: [...sessions.values()].filter(
            (detail) => detail.parentID === url.searchParams.get("parentID"),
          ),
          cursor: { next: null, prev: null },
        });
      const inbox = /^\/api\/session\/([^/]+)\/inbox$/.exec(url.pathname)?.[1];
      if (inbox) return response(inboxes.get(inbox) ?? []);
      const detail = sessions.get(/^\/api\/session\/([^/]+)$/.exec(url.pathname)?.[1] ?? "");
      return detail ? response(detail) : undefined;
    },
    undefined,
    directories,
  );
  /** The conversations that the requests since the last call read. */
  const readSessions = () => {
    const ids = fixture.requests.splice(0).flatMap(({ url }) => {
      const id = /^\/api\/session\/([^/]+)$/.exec(url.pathname)?.[1];
      return id && id !== "active" ? [id] : [];
    });
    return [...new Set(ids)];
  };
  return { ...fixture, sessions, inboxes, readSessions };
};

/** Collects the signals, and waits until the runtime handled every earlier native event. */
const observe = async (
  native: ReturnType<typeof createNative>,
  runtime: Awaited<ReturnType<ReturnType<typeof createNative>["prepare"]>>,
) => {
  const signals: OpencodeSessionRuntimeSignal[] = [];
  const notices = new Map<string, () => void>();
  await runtime.startForwarding((signal) => {
    if (signal.type === "runtime_notice") notices.get(signal.message)?.();
    else signals.push(signal);
  });
  let count = 0;
  const settle = async () => {
    const message = `settled ${++count}`;
    const settled = Promise.withResolvers<void>();
    notices.set(message, settled.resolve);
    native.channel.push({
      id: message,
      type: "tui.toast.show",
      data: { message, variant: "warning" },
    });
    await settled.promise;
  };
  return { signals, settle };
};

const parkedInput = (sessionID: string): SessionInboxInfo => ({
  id: "msg_parked",
  sessionID,
  type: "user",
  delivery: "queue",
  payload: { text: "Keep parked" },
  time: { created: 4 },
});

const created = (detail: SessionInfo): V2Event => {
  const data: Extract<V2Event, { type: "session.created" }>["data"] = {
    sessionID: detail.id,
    projectID: detail.projectID,
    parentID: detail.parentID,
    location: detail.location,
    slug: detail.id,
    version: "2.0.24",
  };
  return {
    id: `evt_created_${detail.id}`,
    created: 5,
    type: "session.created",
    durable: { aggregateID: detail.id, seq: 1, version: 1 },
    data,
  };
};

const wrongDirectory = (sessionID: string): V2Event => ({
  id: `evt_moved_${sessionID}`,
  created: 6,
  type: "session.moved",
  durable: { aggregateID: sessionID, seq: 1, version: 1 },
  data: { sessionID, projectID: "project-2", location: { directory: "/wrong" } },
});

test("reads only the new root and keeps the trees that native events keep current", async () => {
  const native = createNative([
    session({ id: "ses_a" }),
    session({ id: "ses_a_child", parentID: "ses_a" }),
    session({ id: "ses_b" }),
    session({ id: "ses_new" }),
  ]);
  native.inboxes.set("ses_a_child", [parkedInput("ses_a_child")]);
  const runtime = await native.prepare();
  try {
    const { settle } = await observe(native, runtime);
    const roots = [root("ses_a"), root("ses_b")];
    const first = await runtime.connection.readSessionSources(ref, roots);
    expect(first.kept).toBeUndefined();
    native.readSessions();

    const refreshed = await runtime.connection.readSessionSources(
      ref,
      [...roots, root("ses_new")],
      current("ses_a", "ses_a_child", "ses_b"),
    );
    expect(native.readSessions()).toEqual(["ses_new"]);
    expect(refreshed.failures).toEqual([]);
    expect(refreshed.sources.map((source) => source.externalSessionId)).toEqual(["ses_new"]);
    expect(
      refreshed.kept?.map((kept) => [
        kept.externalSessionId,
        kept.queuedMessages.map((message) => message.messageId),
      ]),
    ).toEqual([
      ["ses_a", []],
      ["ses_a_child", ["msg_parked"]],
      ["ses_b", []],
    ]);

    // The kept queue follows the native events, as the native inbox does.
    native.channel.push({
      id: "evt_delivered",
      created: 7,
      type: "session.inbox.delivered",
      durable: { aggregateID: "ses_a_child", seq: 1, version: 1 },
      data: { sessionID: "ses_a_child", inboxID: "msg_parked" },
    });
    await settle();
    const later = await runtime.connection.readSessionSources(
      ref,
      [root("ses_a")],
      current("ses_a", "ses_a_child", "ses_b"),
    );
    expect(native.readSessions()).toEqual([]);
    expect(later.sources).toEqual([]);
    expect(later.kept).toMatchObject([
      { externalSessionId: "ses_a", queuedMessages: [] },
      { externalSessionId: "ses_a_child", queuedMessages: [] },
    ]);
  } finally {
    await runtime.release();
  }
});

test("reads a root that the caller does not hold as current", async () => {
  const native = createNative([session({ id: "ses_a" }), session({ id: "ses_b" })]);
  const runtime = await native.prepare();
  try {
    const roots = [root("ses_a"), root("ses_b")];
    await runtime.connection.readSessionSources(ref, roots);
    native.readSessions();
    const read = await runtime.connection.readSessionSources(ref, roots, current("ses_b"));
    expect(native.readSessions()).toEqual(["ses_a"]);
    expect(read.sources.map((source) => source.externalSessionId)).toEqual(["ses_a"]);
    expect(read.kept?.map((kept) => kept.externalSessionId)).toEqual(["ses_b"]);
  } finally {
    await runtime.release();
  }
});

test("reads a root again when its saved role changed, and reports the conflict", async () => {
  const native = createNative([session({ id: "ses_a" }), session({ id: "ses_b" })]);
  const runtime = await native.prepare();
  const workflowRoot = (role: string) => ({
    ...ref,
    externalSessionId: "ses_a",
    sessionScope: { kind: "workflow" as const, workspaceId: "repo", taskId: "task-1", role },
  });
  try {
    await runtime.connection.readSessionSources(ref, [workflowRoot("build"), root("ses_b")]);
    native.readSessions();
    const read = await runtime.connection.readSessionSources(
      ref,
      [workflowRoot("planner"), root("ses_b")],
      current("ses_a", "ses_b"),
    );
    expect(native.readSessions()).toEqual(["ses_a"]);
    expect(read.failures).toMatchObject([
      {
        externalSessionId: "ses_a",
        runtimeOperationFailure: { code: "identity_mismatch" },
      },
    ]);
    expect(read.kept?.map((kept) => kept.externalSessionId)).toEqual(["ses_b"]);
  } finally {
    await runtime.release();
  }
});

test.each(["ses_a", "ses_a_child"])(
  "reads the whole tree again after the observation of %s failed",
  async (faulted) => {
    const native = createNative([
      session({ id: "ses_a" }),
      session({ id: "ses_a_child", parentID: "ses_a" }),
      session({ id: "ses_b" }),
    ]);
    const runtime = await native.prepare();
    try {
      const { signals, settle } = await observe(native, runtime);
      const roots = [root("ses_a"), root("ses_b")];
      const held = current("ses_a", "ses_a_child", "ses_b");
      await runtime.connection.readSessionSources(ref, roots);
      native.channel.push(wrongDirectory(faulted));
      await settle();
      expect(signals).toMatchObject([{ type: "session_fault", externalSessionId: faulted }]);
      native.readSessions();

      const recovered = await runtime.connection.readSessionSources(ref, roots, held);
      expect(native.readSessions()).toEqual(["ses_a", "ses_a_child"]);
      expect(recovered.sources.map((source) => source.externalSessionId)).toEqual([
        "ses_a",
        "ses_a_child",
      ]);
      await runtime.connection.readSessionSources(ref, roots, held);
      expect(native.readSessions()).toEqual([]);
    } finally {
      await runtime.release();
    }
  },
);

test("reads a root again after its read or the read of its child failed", async () => {
  let failing = true;
  const native = createNative(
    [session({ id: "ses_a" }), session({ id: "ses_a_child", parentID: "ses_a" })],
    ({ url }) =>
      failing && url.pathname === "/api/session/ses_a_child/form"
        ? Response.json({ message: "Form read failed" }, { status: 503 })
        : undefined,
  );
  const runtime = await native.prepare();
  try {
    const roots = [root("ses_a")];
    const first = await runtime.connection.readSessionSources(ref, roots);
    expect(first.failures.map((failure) => failure.externalSessionId)).toEqual(["ses_a_child"]);
    native.readSessions();
    failing = false;
    const held = current("ses_a", "ses_a_child");
    const second = await runtime.connection.readSessionSources(ref, roots, held);
    expect(second.failures).toEqual([]);
    expect(native.readSessions()).toEqual(["ses_a", "ses_a_child"]);
    await runtime.connection.readSessionSources(ref, roots, held);
    expect(native.readSessions()).toEqual([]);
  } finally {
    await runtime.release();
  }
});

test("reports a root whose linked directory is gone", async () => {
  let linked = true;
  const native = createNative([session({ id: "ses_a" })], undefined, {
    readDirectory: async (_directory, read) => (linked ? read() : null),
    directoryExists: async () => linked,
  });
  const runtime = await native.prepare();
  try {
    const roots = [root("ses_a")];
    await runtime.connection.readSessionSources(ref, roots);
    linked = false;
    const read = await runtime.connection.readSessionSources(ref, roots, current("ses_a"));
    expect(read.kept).toBeUndefined();
    expect(read.failures).toMatchObject([
      { externalSessionId: "ses_a", runtimeOperationFailure: { code: "runtime_unavailable" } },
    ]);
  } finally {
    await runtime.release();
  }
});

test("reads every root after a native stream reconnect, then keeps them again", async () => {
  const native = createNative([session({ id: "ses_a" }), session({ id: "ses_b" })]);
  const runtime = await native.prepare();
  try {
    const { signals, settle } = await observe(native, runtime);
    const roots = [root("ses_a"), root("ses_b")];
    await runtime.connection.readSessionSources(ref, roots);
    native.readSessions();
    native.channel.push({ id: "connected-2", type: "server.connected", data: {} });
    await settle();
    expect(native.readSessions()).toEqual(["ses_a", "ses_b"]);
    expect(
      signals.flatMap((signal) =>
        signal.type === "session_source" ? [signal.source.externalSessionId] : [],
      ),
    ).toEqual(["ses_a", "ses_b"]);
    await runtime.connection.readSessionSources(ref, roots, current("ses_a", "ses_b"));
    expect(native.readSessions()).toEqual([]);
  } finally {
    await runtime.release();
  }
});

test("reads a root that a reconnect could not restore", async () => {
  let failing = false;
  const native = createNative([session({ id: "ses_a" }), session({ id: "ses_b" })], ({ url }) =>
    failing && url.pathname === "/api/session/ses_a/permission"
      ? Response.json({ message: "Permission read failed" }, { status: 503 })
      : undefined,
  );
  const runtime = await native.prepare();
  try {
    const { settle } = await observe(native, runtime);
    const roots = [root("ses_a"), root("ses_b")];
    await runtime.connection.readSessionSources(ref, roots);
    failing = true;
    native.channel.push({ id: "connected-2", type: "server.connected", data: {} });
    await settle();
    failing = false;
    native.readSessions();
    await runtime.connection.readSessionSources(ref, roots, current("ses_a", "ses_b"));
    expect(native.readSessions()).toEqual(["ses_a"]);
  } finally {
    await runtime.release();
  }
});

test("keeps a tree with a child that started after its read", async () => {
  const native = createNative([session({ id: "ses_a" })]);
  const runtime = await native.prepare();
  try {
    const { signals, settle } = await observe(native, runtime);
    await runtime.connection.readSessionSources(ref, [root("ses_a")]);
    const child = session({ id: "ses_a_child", parentID: "ses_a" });
    native.sessions.set(child.id, child);
    native.channel.push(created(child));
    await settle();
    expect(signals).toMatchObject([
      {
        type: "session_source",
        source: { externalSessionId: "ses_a_child", parentExternalSessionId: "ses_a" },
      },
    ]);
    native.readSessions();
    const roots = [root("ses_a")];
    const read = await runtime.connection.readSessionSources(
      ref,
      roots,
      current("ses_a", "ses_a_child"),
    );
    expect(native.readSessions()).toEqual([]);
    expect(read.kept?.map((kept) => kept.externalSessionId)).toEqual(["ses_a", "ses_a_child"]);
    // A caller that does not have the child, such as after a release of it, needs its source.
    await runtime.connection.readSessionSources(ref, roots, current("ses_a"));
    expect(native.readSessions()).toEqual(["ses_a", "ses_a_child"]);
  } finally {
    await runtime.release();
  }
});

test.each(["failed child read", "stop during the child read"] as const)(
  "reads a child that did not attach live after a %s",
  async (cause) => {
    const child = session({ id: "ses_a_child", parentID: "ses_a" });
    const reading = Promise.withResolvers<void>();
    const finishRead = Promise.withResolvers<void>();
    let attaching = false;
    const native = createNative([session({ id: "ses_a" })], ({ url, method }) => {
      if (url.pathname.endsWith("/interrupt")) return Response.json({ interrupted: false });
      if (!attaching || method !== "GET" || url.pathname !== `/api/session/${child.id}`)
        return undefined;
      attaching = false;
      if (cause === "failed child read")
        return Response.json({ message: "Child read failed" }, { status: 503 });
      reading.resolve();
      return finishRead.promise.then(() => response(child));
    });
    const runtime = await native.prepare();
    try {
      const { signals, settle } = await observe(native, runtime);
      await runtime.connection.readSessionSources(ref, [root("ses_a")]);
      native.sessions.set(child.id, child);
      attaching = true;
      native.channel.push(created(child));
      if (cause === "stop during the child read") {
        await reading.promise;
        await runtime.connection.stopSession(root("ses_a"));
        finishRead.resolve();
      }
      await settle();
      expect(signals.some((signal) => signal.type === "session_source")).toBe(false);
      const read = await runtime.connection.readSessionSources(
        ref,
        [root("ses_a")],
        current("ses_a"),
      );
      expect(read.sources.map((source) => source.externalSessionId)).toEqual([
        "ses_a",
        "ses_a_child",
      ]);
    } finally {
      finishRead.resolve();
      await runtime.release();
    }
  },
);

test("reads a root that was released and linked again during a refresh", async () => {
  const reading = Promise.withResolvers<void>();
  const finishRead = Promise.withResolvers<void>();
  let gated = false;
  const native = createNative([session({ id: "ses_a" }), session({ id: "ses_b" })], ({ url }) => {
    if (!gated || url.pathname !== "/api/session" || url.searchParams.get("parentID") !== "ses_a")
      return undefined;
    gated = false;
    reading.resolve();
    return finishRead.promise.then(() =>
      Response.json({ data: [], cursor: { next: null, prev: null } }),
    );
  });
  const runtime = await native.prepare();
  try {
    const roots = [root("ses_a"), root("ses_b")];
    gated = true;
    const first = runtime.connection.readSessionSources(ref, roots);
    await reading.promise;
    await runtime.connection.releaseSession(root("ses_a"));
    finishRead.resolve();
    await first;
    native.readSessions();
    const second = await runtime.connection.readSessionSources(
      ref,
      roots,
      current("ses_a", "ses_b"),
    );
    expect(native.readSessions()).toEqual(["ses_a"]);
    expect(second.sources.map((source) => source.externalSessionId)).toEqual(["ses_a"]);
  } finally {
    finishRead.resolve();
    await runtime.release();
  }
});

test("serves two refreshes at once in order", async () => {
  const native = createNative([
    session({ id: "ses_a" }),
    session({ id: "ses_b" }),
    session({ id: "ses_c" }),
  ]);
  const runtime = await native.prepare();
  try {
    await runtime.connection.readSessionSources(ref, [root("ses_a")]);
    native.readSessions();
    const held = current("ses_a");
    const [second, third] = await Promise.all([
      runtime.connection.readSessionSources(ref, [root("ses_a"), root("ses_b")], held),
      runtime.connection.readSessionSources(
        ref,
        [root("ses_a"), root("ses_b"), root("ses_c")],
        held,
      ),
    ]);
    expect(second.sources.map((source) => source.externalSessionId)).toEqual(["ses_b"]);
    // The caller of the third read did not have the source of the second read yet.
    expect(third.sources.map((source) => source.externalSessionId)).toEqual(["ses_b", "ses_c"]);
    expect(third.kept?.map((kept) => kept.externalSessionId)).toEqual(["ses_a"]);
  } finally {
    await runtime.release();
  }
});

test("applies the events and the send of a kept session after a partial read", async () => {
  const reading = Promise.withResolvers<void>();
  const finishRead = Promise.withResolvers<void>();
  const native = createNative(
    [session({ id: "ses_a" }), session({ id: "ses_new" })],
    ({ url, method, body }) => {
      if (url.pathname === "/api/session/ses_new/message") {
        reading.resolve();
        return finishRead.promise.then(() =>
          Response.json({ data: [], cursor: { next: null, prev: null } }),
        );
      }
      if (method === "POST" && url.pathname === "/api/session/ses_a/prompt")
        return response({
          id: body.id,
          sessionID: "ses_a",
          type: "user",
          payload: { text: body.text },
          delivery: body.delivery,
          time: { created: 20 },
        });
      return undefined;
    },
  );
  const runtime = await native.prepare();
  try {
    const { signals, settle } = await observe(native, runtime);
    await runtime.connection.resumeSession({
      ...root("ses_a"),
      runtimePolicy: { kind: "opencode" },
    });
    await runtime.connection.readSessionSources(ref, [root("ses_a")]);
    const refreshing = runtime.connection.readSessionSources(
      ref,
      [root("ses_a"), root("ses_new")],
      current("ses_a"),
    );
    await reading.promise;
    native.channel.push({
      id: "evt_started_new",
      created: 8,
      type: "session.execution.started",
      durable: { aggregateID: "ses_new", seq: 1, version: 1 },
      data: { sessionID: "ses_new" },
    });
    native.channel.push({
      id: "evt_question",
      created: 9,
      type: "form.created",
      data: {
        form: {
          id: "form_1",
          sessionID: "ses_a",
          title: "Continue?",
          fields: [{ key: "answer", type: "string", title: "Answer" }],
        },
      },
    });
    const sending = runtime.connection.sendUserMessage({
      ...root("ses_a"),
      runtimePolicy: { kind: "opencode" },
      parts: [{ kind: "text", text: "Send during the refresh" }],
    });
    expect(native.requests.some(({ url }) => url.pathname.endsWith("/prompt"))).toBe(false);
    finishRead.resolve();
    const read = await refreshing;
    expect(read.sources).toMatchObject([{ externalSessionId: "ses_new", runtimeActivity: "idle" }]);
    expect(read.kept?.map((kept) => kept.externalSessionId)).toEqual(["ses_a"]);
    await sending;
    await settle();
    const events = signals.flatMap((signal) =>
      signal.type === "session_event" ? [[signal.externalSessionId, signal.event.type]] : [],
    );
    expect(events).toContainEqual(["ses_new", "session_status"]);
    expect(events).toContainEqual(["ses_a", "question_required"]);
    expect(native.requests.filter(({ url }) => url.pathname.endsWith("/prompt"))).toHaveLength(1);
  } finally {
    finishRead.resolve();
    await runtime.release();
  }
});

test("forgets the child and the input that OpenCode removed while the stream was down", async () => {
  const native = createNative([
    session({ id: "ses_a" }),
    session({ id: "ses_a_child", parentID: "ses_a" }),
  ]);
  native.inboxes.set("ses_a", [parkedInput("ses_a")]);
  const runtime = await native.prepare();
  try {
    const { settle } = await observe(native, runtime);
    const roots = [root("ses_a")];
    const first = await runtime.connection.readSessionSources(ref, roots);
    expect(first.sources[0]?.queuedMessages).toMatchObject([{ messageId: "msg_parked" }]);
    native.sessions.delete("ses_a_child");
    native.inboxes.delete("ses_a");
    native.channel.push({ id: "connected-2", type: "server.connected", data: {} });
    await settle();
    const read = await runtime.connection.readSessionSources(ref, roots, current("ses_a"));
    expect(read.kept).toMatchObject([{ externalSessionId: "ses_a", queuedMessages: [] }]);
    expect(read.kept).toHaveLength(1);
  } finally {
    await runtime.release();
  }
});

test("gives a kept conversation the title of a native rename", async () => {
  const native = createNative([session({ id: "ses_a", title: "Old title" })]);
  const runtime = await native.prepare();
  try {
    const { settle } = await observe(native, runtime);
    const roots = [root("ses_a")];
    const first = await runtime.connection.readSessionSources(ref, roots);
    expect(first.sources[0]?.title).toBe("Old title");
    native.readSessions();
    native.channel.push({
      id: "evt_renamed",
      created: 5,
      type: "session.renamed",
      durable: { aggregateID: "ses_a", seq: 1, version: 1 },
      data: { sessionID: "ses_a", title: "Generated title" },
    });
    await settle();
    const read = await runtime.connection.readSessionSources(ref, roots, current("ses_a"));
    expect(native.readSessions()).toEqual([]);
    expect(read.kept?.map((kept) => kept.title)).toEqual(["Generated title"]);
  } finally {
    await runtime.release();
  }
});

test("reports one failed check of a linked directory without a second read", async () => {
  let failing = false;
  let reads = 0;
  const native = createNative([session({ id: "ses_a" }), session({ id: "ses_b" })], undefined, {
    readDirectory: async (_directory, read) => {
      reads++;
      return read();
    },
    directoryExists: async () => {
      if (!failing) return true;
      failing = false;
      throw new Error("EIO: the directory is unreadable");
    },
  });
  const runtime = await native.prepare();
  const held = current("ses_a", "ses_b");
  try {
    const roots = [root("ses_a"), root("ses_b")];
    await runtime.connection.readSessionSources(ref, roots);
    failing = true;
    reads = 0;
    const read = await runtime.connection.readSessionSources(ref, roots, held);
    expect(reads).toBe(0);
    expect(read.sources).toEqual([]);
    expect(read.kept?.map((kept) => kept.externalSessionId)).toEqual(["ses_b"]);
    // The read of a new root gives the same failure.
    expect(read.failures).toMatchObject([
      {
        externalSessionId: "ses_a",
        runtimeOperationFailure: {
          operation: "restore the linked conversation",
          code: "request_failed",
          nativeReason: "EIO: the directory is unreadable",
        },
      },
    ]);
    const recovered = await runtime.connection.readSessionSources(ref, roots, held);
    expect(recovered.sources.map((source) => source.externalSessionId)).toEqual(["ses_a"]);
  } finally {
    await runtime.release();
  }
});

test.each(["live", "while the stream was down"] as const)(
  "shows an input that OpenCode queued again with its earlier ID %s",
  async (moment) => {
    const native = createNative([session({ id: "ses_a" })]);
    native.inboxes.set("ses_a", [parkedInput("ses_a")]);
    const runtime = await native.prepare();
    try {
      const { settle } = await observe(native, runtime);
      const roots = [root("ses_a")];
      await runtime.connection.readSessionSources(ref, roots);
      native.inboxes.delete("ses_a");
      native.channel.push({ id: "connected-2", type: "server.connected", data: {} });
      await settle();
      native.inboxes.set("ses_a", [parkedInput("ses_a")]);
      native.channel.push(
        moment === "live"
          ? {
              id: "evt_enqueued",
              created: 7,
              type: "session.inbox.enqueued",
              durable: { aggregateID: "ses_a", seq: 1, version: 1 },
              data: {
                sessionID: "ses_a",
                inboxID: "msg_parked",
                item: { type: "user", payload: { text: "Keep parked" }, delivery: "queue" },
              },
            }
          : { id: "connected-3", type: "server.connected", data: {} },
      );
      await settle();
      const read = await runtime.connection.readSessionSources(ref, roots, current("ses_a"));
      expect(read.kept).toMatchObject([{ queuedMessages: [{ messageId: "msg_parked" }] }]);
    } finally {
      await runtime.release();
    }
  },
);

const execution = (
  sessionID: string,
  type: "session.execution.started" | "session.execution.succeeded",
  seq: number,
): V2Event => ({
  id: `evt_execution_${sessionID}_${seq}`,
  created: 10 + seq,
  type,
  durable: { aggregateID: sessionID, seq, version: 1 },
  data: { sessionID },
});

/** An answer that the server made, but that the client gets later. */
type HeldAnswer = { taken: () => void; until: Promise<void> };

/** A server whose `active` list a test changes on its own. OpenCode clears it after the end event. */
const createActiveNative = (details: SessionInfo[], directories?: FixtureDirectories) => {
  const active = new Set<string>();
  const held = new Map<string, HeldAnswer>();
  const sessions = new Map(details.map((detail) => [detail.id, detail] as const));
  const answer = ({ url, method }: NativeRequest): Response | undefined => {
    if (url.pathname.endsWith("/interrupt")) return Response.json({ interrupted: false });
    if (url.pathname === "/api/session/active")
      return response(Object.fromEntries([...active].map((id) => [id, {}])));
    const detail = sessions.get(/^\/api\/session\/([^/]+)$/.exec(url.pathname)?.[1] ?? "");
    return method === "GET" && detail ? response(detail) : undefined;
  };
  const native = createNative(
    details,
    (request) => {
      const result = answer(request);
      const hold = held.get(request.url.pathname);
      if (!result || !hold) return result;
      hold.taken();
      return hold.until.then(() => result);
    },
    directories,
  );
  return { ...native, sessions, active, held };
};

test.each(["resume", "resume and stop"] as const)(
  "reads a root again after a %s took the ended turn for a running one",
  async (control) => {
    const native = createActiveNative([session({ id: "ses_a" })]);
    const runtime = await native.prepare();
    try {
      const { settle } = await observe(native, runtime);
      const roots = [root("ses_a")];
      const input = { ...root("ses_a"), runtimePolicy: { kind: "opencode" as const } };
      await runtime.connection.resumeSession(input);
      await runtime.connection.readSessionSources(ref, roots);
      native.active.add("ses_a");
      native.channel.push(execution("ses_a", "session.execution.started", 1));
      native.channel.push(execution("ses_a", "session.execution.succeeded", 2));
      await settle();
      // OpenCode published the end of the turn, but the conversation is still in its active list.
      expect(await runtime.connection.resumeSession(input)).toMatchObject({ status: "running" });
      if (control === "resume and stop") await runtime.connection.stopSession(root("ses_a"));
      native.active.clear();
      native.readSessions();

      const read = await runtime.connection.readSessionSources(
        ref,
        roots,
        new Map([["ses_a", running]]),
      );
      expect(read.sources).toMatchObject([{ externalSessionId: "ses_a", runtimeActivity: "idle" }]);
      native.readSessions();
      await runtime.connection.readSessionSources(ref, roots, current("ses_a"));
      expect(native.readSessions()).toEqual([]);
    } finally {
      await runtime.release();
    }
  },
);

test("reads a root again after a resume missed the start of a turn", async () => {
  const native = createActiveNative([session({ id: "ses_a" })]);
  const runtime = await native.prepare();
  try {
    const { settle } = await observe(native, runtime);
    const roots = [root("ses_a")];
    const input = { ...root("ses_a"), runtimePolicy: { kind: "opencode" as const } };
    await runtime.connection.resumeSession(input);
    await runtime.connection.readSessionSources(ref, roots);
    const taken = Promise.withResolvers<void>();
    const hold = Promise.withResolvers<void>();
    native.held.set("/api/session/active", { taken: taken.resolve, until: hold.promise });
    const resuming = runtime.connection.resumeSession(input);
    await taken.promise;
    native.active.add("ses_a");
    native.channel.push(execution("ses_a", "session.execution.started", 1));
    await settle();
    native.held.clear();
    hold.resolve();
    expect(await resuming).toMatchObject({ status: "idle" });
    const read = await runtime.connection.readSessionSources(ref, roots, current("ses_a"));
    expect(read.sources).toMatchObject([{ runtimeActivity: "running" }]);
  } finally {
    await runtime.release();
  }
});

test.each([
  { name: "a running turn", state: running, active: true, kept: true },
  { name: "a missed end event", state: running, active: false, kept: false },
  { name: "a missed start event", state: idle, active: true, kept: false },
])("compares $name of a child with the active list", async ({ state, active, kept }) => {
  const native = createActiveNative([
    session({ id: "ses_a" }),
    session({ id: "ses_a_child", parentID: "ses_a" }),
  ]);
  const runtime = await native.prepare();
  try {
    const roots = [root("ses_a")];
    await runtime.connection.readSessionSources(ref, roots);
    if (active) native.active.add("ses_a_child");
    const shown = new Map([
      ["ses_a", idle],
      ["ses_a_child", state],
    ]);
    const read = await runtime.connection.readSessionSources(ref, roots, shown);
    expect(read.kept !== undefined).toBe(kept);
    expect(read.sources).toHaveLength(kept ? 0 : 2);
  } finally {
    await runtime.release();
  }
});

test("lists the approvals of a directory once, and reads a root with an approval that ended", async () => {
  const ids = ["ses_a", "ses_b", "ses_c"];
  let pending = ids;
  const native = createNative(
    ids.map((id) => session({ id })),
    ({ url }) =>
      url.pathname === "/api/permission/request"
        ? Response.json({
            location,
            data: pending.map((sessionID) => ({
              id: `per_${sessionID}`,
              sessionID,
              action: "shell",
              resources: ["ls"],
            })),
          })
        : undefined,
  );
  const runtime = await native.prepare();
  try {
    const roots = ids.map(root);
    await runtime.connection.readSessionSources(ref, roots);
    const shown = new Map([
      ["ses_a", { running: false, approvals: ["per_ses_a"] }],
      ["ses_b", { running: false, approvals: ["per_ses_b"] }],
      ["ses_c", { running: false, approvals: [] }],
    ]);
    native.requests.length = 0;
    const waiting = await runtime.connection.readSessionSources(ref, roots, shown);
    expect(waiting.kept).toHaveLength(3);
    expect(native.requests.map(({ url }) => url.pathname)).toEqual([
      "/api/session/active",
      "/api/permission/request",
    ]);
    // The script or the plugin that asked can end without an event of the approval.
    pending = ["ses_b"];
    const ended = await runtime.connection.readSessionSources(ref, roots, shown);
    expect(ended.sources.map((source) => source.externalSessionId)).toEqual(["ses_a"]);
    expect(ended.kept?.map((kept) => kept.externalSessionId)).toEqual(["ses_b", "ses_c"]);
  } finally {
    await runtime.release();
  }
});

test("reads the active list once for any number of kept roots", async () => {
  const ids = Array.from({ length: 20 }, (_, index) => `ses_${index}`);
  const native = createNative(ids.map((id) => session({ id })));
  const runtime = await native.prepare();
  try {
    await runtime.connection.readSessionSources(ref, ids.map(root));
    native.requests.length = 0;
    const read = await runtime.connection.readSessionSources(ref, ids.map(root), current(...ids));
    expect(read.kept).toHaveLength(ids.length);
    expect(native.requests.map(({ url }) => url.pathname)).toEqual(["/api/session/active"]);
  } finally {
    await runtime.release();
  }
});

test("reports a failed active list for each root that needs it", async () => {
  let failures = 0;
  const native = createNative(
    ["ses_a", "ses_b", "ses_new"].map((id) => session({ id })),
    ({ url }) =>
      url.pathname === "/api/session/active" && failures-- > 0
        ? Response.json({ message: "Active list failed" }, { status: 503 })
        : undefined,
  );
  const runtime = await native.prepare();
  try {
    const roots = [root("ses_a"), root("ses_b")];
    const held = current("ses_a", "ses_b");
    await runtime.connection.readSessionSources(ref, roots);
    failures = 1;
    const read = await runtime.connection.readSessionSources(
      ref,
      [...roots, root("ses_new")],
      held,
    );
    expect(read.kept).toBeUndefined();
    expect(read.sources.map((source) => source.externalSessionId)).toEqual(["ses_new"]);
    expect(
      read.failures.map((failure) => [
        failure.externalSessionId,
        failure.runtimeOperationFailure?.operation,
        failure.runtimeOperationFailure?.code,
      ]),
    ).toEqual([
      ["ses_a", "read the conversation", "request_failed"],
      ["ses_b", "read the conversation", "request_failed"],
    ]);
    const recovered = await runtime.connection.readSessionSources(ref, roots, held);
    expect(recovered.failures).toEqual([]);
    expect(recovered.sources).toHaveLength(2);
  } finally {
    await runtime.release();
  }
});

test("keeps a root while OpenCode has not started the turn of a sent message", async () => {
  const native = createNative([session({ id: "ses_a" })], ({ url, method, body }) =>
    method === "POST" && url.pathname === "/api/session/ses_a/prompt"
      ? response({
          id: body.id,
          sessionID: "ses_a",
          type: "user",
          payload: { text: body.text },
          delivery: body.delivery,
          time: { created: 20 },
        })
      : undefined,
  );
  const runtime = await native.prepare();
  try {
    const roots = [root("ses_a")];
    const input = { ...root("ses_a"), runtimePolicy: { kind: "opencode" as const } };
    await runtime.connection.resumeSession(input);
    await runtime.connection.readSessionSources(ref, roots);
    await runtime.connection.sendUserMessage({ ...input, parts: [{ kind: "text", text: "Go" }] });
    const read = await runtime.connection.readSessionSources(
      ref,
      roots,
      new Map([["ses_a", running]]),
    );
    expect(read.kept).toHaveLength(1);
  } finally {
    await runtime.release();
  }
});

test("keeps a root whose message is sent while the refresh checks the active list", async () => {
  const native = createActiveNative([session({ id: "ses_a" })]);
  const runtime = await native.prepare();
  try {
    const roots = [root("ses_a")];
    const input = { ...root("ses_a"), runtimePolicy: { kind: "opencode" as const } };
    await runtime.connection.resumeSession(input);
    await runtime.connection.readSessionSources(ref, roots);
    const taken = Promise.withResolvers<void>();
    const hold = Promise.withResolvers<void>();
    native.held.set("/api/session/active", { taken: taken.resolve, until: hold.promise });
    const refreshing = runtime.connection.readSessionSources(ref, roots, current("ses_a"));
    await taken.promise;
    const sending = runtime.connection
      .sendUserMessage({ ...input, parts: [{ kind: "text", text: "Go" }] })
      .catch(() => undefined);
    hold.resolve();
    expect((await refreshing).kept).toHaveLength(1);
    await sending;
  } finally {
    await runtime.release();
  }
});

test("takes a new turn after a refresh when a resume brought an ended turn back", async () => {
  const native = createActiveNative([session({ id: "ses_a" })]);
  const runtime = await native.prepare();
  try {
    const { settle } = await observe(native, runtime);
    const roots = [root("ses_a")];
    const input = { ...root("ses_a"), runtimePolicy: { kind: "opencode" as const } };
    await runtime.connection.resumeSession(input);
    await runtime.connection.readSessionSources(ref, roots);
    native.active.add("ses_a");
    await runtime.connection.resumeSession(input);
    native.active.clear();
    // The end event reached the caller after the resume, so the caller already shows the truth.
    const read = await runtime.connection.readSessionSources(ref, roots, current("ses_a"));
    expect(read.kept).toHaveLength(1);
    await settle();
    const refusal = await runtime.connection
      .sendUserMessage({ ...input, delivery: "new_turn", parts: [{ kind: "text", text: "Next" }] })
      .catch((cause: unknown) => cause);
    expect(refusal).not.toBeInstanceOf(AgentSessionTurnActiveError);
  } finally {
    await runtime.release();
  }
});

test.each([
  { change: "a rename", title: "New title", kept: false },
  { change: "its new permissions", title: "Old title", kept: true },
])("compares a resume with $change during it", async ({ title, kept }) => {
  const native = createActiveNative([session({ id: "ses_a", title: "Old title" })]);
  const runtime = await native.prepare();
  try {
    const { settle } = await observe(native, runtime);
    const roots = [root("ses_a")];
    const input = { ...root("ses_a"), runtimePolicy: { kind: "opencode" as const } };
    await runtime.connection.resumeSession(input);
    await runtime.connection.readSessionSources(ref, roots);
    const taken = Promise.withResolvers<void>();
    const hold = Promise.withResolvers<void>();
    native.held.set("/api/session/ses_a", { taken: taken.resolve, until: hold.promise });
    const resuming = runtime.connection.resumeSession(input);
    await taken.promise;
    native.sessions.set("ses_a", session({ id: "ses_a", title }));
    const envelope = {
      id: "evt_changed",
      created: 5,
      durable: { aggregateID: "ses_a", seq: 1, version: 1 as const },
    };
    native.channel.push(
      kept
        ? {
            ...envelope,
            type: "session.permissions",
            data: { sessionID: "ses_a", permissions: [] },
          }
        : { ...envelope, type: "session.renamed", data: { sessionID: "ses_a", title } },
    );
    await settle();
    native.held.clear();
    hold.resolve();
    expect(await resuming).toMatchObject({ title: "Old title" });
    const read = await runtime.connection.readSessionSources(ref, roots, current("ses_a"));
    expect(read.kept ?? []).toHaveLength(kept ? 1 : 0);
    expect(read.sources.map((source) => source.title)).toEqual(kept ? [] : ["New title"]);
  } finally {
    await runtime.release();
  }
});

test("corrects a continuation that stopped before its turn started", async () => {
  const native = createNative([session({ id: "ses_a" })], ({ url, method, body }) => {
    if (url.pathname === "/api/session/ses_a/message")
      return Response.json({
        data: [{ id: "msg_user", type: "user", text: "Continue", time: { created: 1 } }],
        cursor: { next: null, prev: null },
      });
    if (method === "POST" && url.pathname === "/api/session/ses_a/prompt")
      return response({
        id: "msg_continue",
        sessionID: "ses_a",
        type: "user",
        payload: { text: body.text },
        delivery: "queue",
        time: { created: 20 },
      });
    return undefined;
  });
  const runtime = await native.prepare();
  try {
    const roots = [root("ses_a")];
    const input = { ...root("ses_a"), runtimePolicy: { kind: "opencode" as const } };
    await runtime.connection.resumeSession(input);
    await runtime.connection.readSessionSources(ref, roots);
    expect(await runtime.connection.continueInterruptedTurn(input)).toMatchObject({
      status: "running",
    });
    const read = await runtime.connection.readSessionSources(
      ref,
      roots,
      new Map([["ses_a", running]]),
    );
    expect(read.sources).toMatchObject([{ externalSessionId: "ses_a", runtimeActivity: "idle" }]);
  } finally {
    await runtime.release();
  }
});

test("takes a new turn after a refresh whose directory check failed before the active list", async () => {
  let failing = false;
  const native = createActiveNative([session({ id: "ses_a" })], {
    directoryExists: async () => {
      if (failing) throw new Error("EIO: the directory is unreadable");
      return true;
    },
  });
  const runtime = await native.prepare();
  const hold = Promise.withResolvers<void>();
  try {
    const { settle } = await observe(native, runtime);
    const roots = [root("ses_a")];
    const input = { ...root("ses_a"), runtimePolicy: { kind: "opencode" as const } };
    await runtime.connection.resumeSession(input);
    await runtime.connection.readSessionSources(ref, roots);
    native.active.add("ses_a");
    native.channel.push(execution("ses_a", "session.execution.started", 1));
    await settle();
    failing = true;
    native.held.set("/api/session/active", { taken: () => undefined, until: hold.promise });
    const shown = new Map([["ses_a", running]]);
    expect((await runtime.connection.readSessionSources(ref, roots, shown)).failures).toHaveLength(
      1,
    );
    native.active.clear();
    native.channel.push(execution("ses_a", "session.execution.succeeded", 2));
    await settle();
    // An answer from before the end event must not bring the ended turn back.
    hold.resolve();
    await Bun.sleep(10);
    const refusal = await runtime.connection
      .sendUserMessage({ ...input, delivery: "new_turn", parts: [{ kind: "text", text: "Next" }] })
      .catch((cause: unknown) => cause);
    expect(refusal).not.toBeInstanceOf(AgentSessionTurnActiveError);
  } finally {
    hold.resolve();
    await runtime.release();
  }
});

test.each(["an error answer", "a lost connection"] as const)(
  "reads a tree at each refresh after an approval reply of a child with %s, until its release",
  async (failure) => {
    const native = createNative(
      [
        session({ id: "ses_a" }),
        session({ id: "ses_a_child", parentID: "ses_a" }),
        session({ id: "ses_b" }),
      ],
      ({ url, method }) => {
        if (method !== "POST" || !url.pathname.endsWith("/reply")) return undefined;
        if (failure === "a lost connection") throw new TypeError("fetch failed");
        return Response.json({ message: "The grant is not saved" }, { status: 500 });
      },
    );
    const runtime = await native.prepare();
    const roots = [root("ses_a"), root("ses_b")];
    const held = current("ses_a", "ses_a_child", "ses_b");
    const refresh = async () => {
      native.readSessions();
      await runtime.connection.readSessionSources(ref, roots, held);
      return native.readSessions();
    };
    try {
      const { settle } = await observe(native, runtime);
      await runtime.connection.readSessionSources(ref, roots);
      await expect(
        runtime.connection.replyApproval({
          ref: root("ses_a_child"),
          nativeRequestId: "per_1",
          outcome: "approve_always",
        }),
      ).rejects.toThrow("OpenCode could not answer approval");
      expect(await refresh()).toEqual(["ses_a", "ses_a_child"]);
      expect(await refresh()).toEqual(["ses_a", "ses_a_child"]);
      // After a lost connection, OpenCode can still publish the reply on the next stream.
      native.channel.push({ id: "connected-2", type: "server.connected", data: {} });
      await settle();
      expect(await refresh()).toEqual(["ses_a", "ses_a_child"]);

      await runtime.connection.releaseSession(root("ses_a"));
      expect(await refresh()).toEqual(["ses_a", "ses_a_child"]);
      expect(await refresh()).toEqual([]);
    } finally {
      await runtime.release();
    }
  },
);
