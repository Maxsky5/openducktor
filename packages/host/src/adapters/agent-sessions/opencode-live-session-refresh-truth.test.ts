import { expect, test } from "bun:test";
import {
  createPrepareOpencodeSessionRuntime,
  type OpencodeStreamEventLog,
} from "@openducktor/adapters-opencode-sdk";
import type { AgentSessionActivity } from "@openducktor/contracts";
import { Effect } from "effect";
import { z } from "zod";
import type { AgentSessionLiveAdapterChange } from "../../ports/agent-session-live-adapter-port";
import { builtinWorkflowRolePolicy } from "../../test-support/workflow-role-policy";
import {
  createLifecycle,
  createTestOpenCodeLiveSessionAdapterPreparer,
  ref,
  runtime,
} from "./opencode-live-session-adapter.test-support";

type NativeEvent = OpencodeStreamEventLog["event"];

const model = { providerID: "test", id: "test-model" };
const childCard = (childID: string) => ({
  type: "tool",
  id: `call_${childID}`,
  name: "subagent",
  time: { created: 3, ran: 3, completed: 4 },
  state: {
    status: "completed",
    input: { agent: "research", description: childID, prompt: "Look", background: true },
    content: [{ type: "text", text: "Started" }],
    metadata: { sessionID: childID, status: "running" },
  },
});

/** The native state of a server. A test changes it, and publishes the native events that it wants. */
const createNativeServer = (ids: string[]) => {
  const parents = new Map<string, string>();
  const messages = new Map<string, unknown[]>();
  const forms = new Map<string, unknown[]>();
  const approvals = new Map<string, unknown[]>();
  const inboxes = new Map<string, unknown[]>();
  const titles = new Map<string, string>();
  const active = new Set<string>();
  const requests: string[] = [];
  let stream: ReadableStreamDefaultController<Uint8Array> | undefined;
  const push = (event: NativeEvent): void => {
    stream?.enqueue(new TextEncoder().encode(`data: ${JSON.stringify(event)}\n\n`));
  };
  const page = (data: unknown[]) => Response.json({ data, cursor: { next: null, prev: null } });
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
      requests.push(path);
      if (path.endsWith("/reply"))
        return Response.json({ message: "The grant is not saved" }, { status: 500 });
      if (path.endsWith("/migration/v1")) return Response.json({ status: "completed" });
      if (path === "/api/location")
        return Response.json({
          directory: ref.workingDirectory,
          project: { id: "project-1", directory: "/repo", canonical: "/repo" },
        });
      if (path === "/api/permission/request")
        return Response.json({
          location: { directory: ref.workingDirectory },
          data: [...approvals.values()].flat(),
        });
      if (path === "/api/session/active")
        return Response.json({ data: Object.fromEntries([...active].map((id) => [id, {}])) });
      if (path === "/api/session")
        return page(
          [...parents]
            .filter(([, parent]) => parent === url.searchParams.get("parentID"))
            .map(([id]) => detail(id)),
        );
      const [, id = "", rest] = /^\/api\/session\/([^/]+)(?:\/(.+))?$/.exec(path) ?? [];
      if (request.method === "PATCH") {
        titles.set(id, z.object({ title: z.string() }).parse(await request.json()).title);
        return new Response(null, { status: 204 });
      }
      if (rest === "inbox") return Response.json({ data: inboxes.get(id) ?? [] });
      if (rest === "message") return page(messages.get(id) ?? []);
      if (rest === "form") return Response.json({ data: forms.get(id) ?? [] });
      if (rest === "permission") return Response.json({ data: approvals.get(id) ?? [] });
      if (rest === undefined && (ids.includes(id) || parents.has(id)))
        return Response.json({ data: detail(id) });
      if (path.endsWith("/log"))
        return new Response(
          `data: ${JSON.stringify({ type: "log.synced", aggregateID: id })}\n\n`,
          {
            headers: { "Content-Type": "text/event-stream" },
          },
        );
      return Response.json({ data: [] });
    },
  });
  const detail = (id: string) => ({
    id,
    title: titles.get(id) ?? `Title of ${id}`,
    projectID: "project-1",
    parentID: parents.get(id),
    location: { directory: ref.workingDirectory },
    time: { created: 1, updated: 2 },
    cost: 0,
    tokens: { input: 0, output: 0, reasoning: 0, cache: { read: 0, write: 0 } },
    model,
  });
  return { server, push, parents, messages, forms, approvals, inboxes, active, requests };
};

const prepareHost = async (native: ReturnType<typeof createNativeServer>, ids: string[]) => {
  let settled: (() => void) | undefined;
  let afterRead: (() => Promise<void>) | undefined;
  const changes: AgentSessionLiveAdapterChange[] = [];
  const prepareRuntime = createPrepareOpencodeSessionRuntime({
    resolveWorkflowRolePolicy: builtinWorkflowRolePolicy,
    resolveCreationSettings: async () => ({ defaults: [], role: [] }),
    globalConfigDirectory: "/home/user/.config/opencode",
    resolveMcpServerConfig: async () => ({ command: ["test-bridge"], environment: {} }),
    readDirectory: async (_directory, read) => read(),
    directoryExists: async () => true,
  });
  const prepared = await Effect.runPromise(
    createTestOpenCodeLiveSessionAdapterPreparer({
      resolveWorkflowRolePolicy: builtinWorkflowRolePolicy,
      liveSessionLifecycle: createLifecycle(changes),
      prepareRuntime: async (input) => {
        const native = await prepareRuntime(input);
        return {
          ...native,
          connection: {
            ...native.connection,
            readSessionSources: async (...read) => {
              const result = await native.connection.readSessionSources(...read);
              await afterRead?.();
              return result;
            },
          },
          startForwarding: (listener) =>
            native.startForwarding(async (signal) => {
              await listener(signal);
              if (signal.type === "runtime_notice") settled?.();
            }),
        };
      },
    })({ ...runtime, runtimeRoute: { type: "local_http", endpoint: native.server.url.origin } }),
  );
  await Effect.runPromise(prepared.startForwarding());
  let notices = 0;
  return {
    /** Refreshes the saved roots, and returns the native requests of the refresh. */
    refresh: async () => {
      native.requests.length = 0;
      await Effect.runPromise(
        prepared.adapter.refreshSnapshots!(
          { runnerId: ref.runnerId, workspaceId: ref.workspaceId },
          ids.map((externalSessionId) => ({
            ...ref,
            externalSessionId,
            sessionScope: { kind: "repository", workspaceId: ref.workspaceId },
          })),
        ),
      );
      return [...native.requests];
    },
    /** Refreshes as an import does. The change commits between its read and its commit. */
    refreshAfterImport: async (change: () => Promise<void>) => {
      afterRead = change;
      await Effect.runPromise(
        prepared.adapter.refreshSnapshots!({
          runnerId: ref.runnerId,
          workspaceId: ref.workspaceId,
        }),
      );
      afterRead = undefined;
    },
    rename: async (externalSessionId: string, title: string) => {
      await Effect.runPromise(
        prepared.adapter.updateSessionTitle({ ...ref, externalSessionId, title }),
      );
    },
    title: async (externalSessionId: string) => {
      const read = await Effect.runPromise(
        prepared.adapter.readSnapshot({ ...ref, externalSessionId }),
      );
      return read.type === "live" ? read.session.title : undefined;
    },
    /** What the published events say last about a message. */
    message: (messageId: string) =>
      changes.reduce<string | undefined>((state, change) => {
        if (change.type !== "transcript_event") return state;
        const { event } = change;
        if (event.type === "user_message" && event.messageId === messageId) return event.state;
        if (event.type === "transcript_retracted" && event.messageIds.includes(messageId))
          return "retracted";
        return state;
      }, undefined),
    /** Allows the first approval of the session for the project. */
    allowForProject: async (externalSessionId: string) => {
      const session = { ...ref, externalSessionId };
      const read = await Effect.runPromise(prepared.adapter.readSnapshot(session));
      if (read.type !== "live") throw new Error("Expected a live session");
      await Effect.runPromise(
        prepared.adapter.replyApproval({
          ...session,
          requestId: read.session.pendingApprovals[0]!.requestId,
          outcome: "approve_always",
        }),
      );
    },
    activities: async (): Promise<Record<string, AgentSessionActivity>> =>
      Object.fromEntries(
        (await Effect.runPromise(prepared.adapter.listSnapshots())).map((snapshot) => [
          snapshot.ref.externalSessionId,
          snapshot.activity,
        ]),
      ),
    /** Waits until the host applied every earlier event. */
    settle: async () => {
      const done = Promise.withResolvers<void>();
      settled = done.resolve;
      native.push({
        id: `settled_${++notices}`,
        created: 1,
        type: "tui.toast.show",
        data: { message: "Settled", variant: "warning" },
      });
      await done.promise;
    },
    release: async () => {
      await Effect.runPromise(prepared.discard());
      await native.server.stop(true);
    },
  };
};

const execution = (sessionID: string, type: "started" | "succeeded", seq: number): NativeEvent => ({
  id: `evt_${sessionID}_${seq}`,
  created: 10 + seq,
  type: `session.execution.${type}`,
  durable: { aggregateID: sessionID, seq, version: 1 },
  data: { sessionID },
});
/** The completion notice of a background child in the inbox of its parent. */
const childNotice = (childID: string, seq: number): NativeEvent => ({
  id: `evt_notice_${childID}`,
  created: 20 + seq,
  type: "session.inbox.enqueued",
  durable: { aggregateID: "root", seq, version: 1 },
  data: {
    sessionID: "root",
    inboxID: `msg_notice_${childID}`,
    item: {
      type: "synthetic",
      delivery: "steer",
      payload: {
        text: `<background-result kind="subagent" sessionID="${childID}" state="completed" description="${childID}">\nDone\n</background-result>`,
        description: childID,
        metadata: { source: "subagent", childID, state: "completed" },
      },
    },
  },
});

test("corrects a running child that a repeated card of its parent shows as idle", async () => {
  const native = createNativeServer(["root"]);
  native.parents.set("child_a", "root").set("child_b", "root");
  native.messages.set("root", [
    {
      id: "msg_launch",
      type: "assistant",
      time: { created: 2, completed: 5 },
      agent: "build",
      model,
      content: [childCard("child_a"), childCard("child_b")],
    },
  ]);
  for (const id of ["child_a", "child_b"]) native.active.add(id);
  const host = await prepareHost(native, ["root"]);
  try {
    await host.refresh();
    native.push(execution("child_a", "succeeded", 1));
    native.push(childNotice("child_a", 1));
    // The child starts another round. Then the notice of the other child publishes both cards again.
    native.push(execution("child_a", "started", 2));
    native.active.delete("child_b");
    native.push(execution("child_b", "succeeded", 1));
    native.push(childNotice("child_b", 2));
    await host.settle();
    expect(await host.activities()).toMatchObject({ child_a: "idle", child_b: "idle" });

    await host.refresh();
    expect(await host.activities()).toMatchObject({ child_a: "running", child_b: "idle" });
    expect(await host.refresh()).toEqual(["/api/session/active"]);
  } finally {
    await host.release();
  }
});

test("reads a session once after the end event of its turn is missing", async () => {
  const native = createNativeServer(["root"]);
  const host = await prepareHost(native, ["root"]);
  try {
    await host.refresh();
    native.active.add("root");
    native.push(execution("root", "started", 1));
    await host.settle();
    native.active.delete("root");
    expect(await host.activities()).toEqual({ root: "running" });

    await host.refresh();
    expect(await host.activities()).toEqual({ root: "idle" });
    expect(await host.refresh()).toEqual(["/api/session/active"]);
  } finally {
    await host.release();
  }
});

test("costs the same two requests for each refresh of a stable workspace", async () => {
  const ids = Array.from({ length: 55 }, (_, index) => `root_${index}`);
  const native = createNativeServer(ids);
  const expected: Record<string, AgentSessionActivity> = {};
  for (const [index, id] of ids.entries()) {
    expected[id] = "idle";
    if (index % 5 !== 0) continue;
    native.active.add(id);
    expected[id] = "running";
    if (index % 15 === 5) {
      native.approvals.set(id, [
        { id: `per_${id}`, sessionID: id, action: "shell", resources: ["ls"] },
      ]);
      expected[id] = "waiting_for_permission";
    }
    if (index % 15 === 10) {
      native.forms.set(id, [
        {
          id: `frm_${id}`,
          sessionID: id,
          title: "Continue?",
          fields: [{ key: "answer", type: "string", title: "Answer" }],
        },
      ]);
      expected[id] = "waiting_for_question";
    }
  }
  const host = await prepareHost(native, ids);
  try {
    await host.refresh();
    expect(new Set(Object.values(expected)).size).toBe(4);
    for (let count = 0; count < 10; count++) {
      // The second one lists the approvals of the only directory with a waiting session.
      expect(await host.refresh()).toEqual(["/api/session/active", "/api/permission/request"]);
      expect(await host.activities()).toEqual(expected);
    }
  } finally {
    await host.release();
  }
});

/** OpenCode publishes the reply before it fails to save the grant for the project. */
const replied: NativeEvent = {
  id: "evt_replied",
  created: 30,
  type: "permission.replied",
  data: { sessionID: "root", requestID: "per_1", reply: "always" },
};

test.each(["before", "after"] as const)(
  "shows an unsaved approval again when its reply event comes %s the next refresh",
  async (moment) => {
    const native = createNativeServer(["root"]);
    native.active.add("root");
    native.approvals.set("root", [
      { id: "per_1", sessionID: "root", action: "shell", resources: ["ls"], save: ["ls"] },
    ]);
    const host = await prepareHost(native, ["root"]);
    try {
      await host.refresh();
      expect(await host.activities()).toEqual({ root: "waiting_for_permission" });
      await expect(host.allowForProject("root")).rejects.toThrow(
        "OpenCode could not answer approval",
      );
      if (moment === "after") {
        await host.refresh();
        expect(await host.activities()).toEqual({ root: "waiting_for_permission" });
      }
      native.push(replied);
      await host.settle();
      expect(await host.activities()).toEqual({ root: "running" });

      for (let count = 0; count < 2; count++) {
        await host.refresh();
        expect(await host.activities()).toEqual({ root: "waiting_for_permission" });
      }
    } finally {
      await host.release();
    }
  },
);

test("keeps a rename that commits during the read of an import", async () => {
  const native = createNativeServer(["root"]);
  const host = await prepareHost(native, ["root"]);
  try {
    await host.refresh();
    await host.refreshAfterImport(() => host.rename("root", "Renamed by the user"));
    expect(await host.title("root")).toBe("Renamed by the user");
  } finally {
    await host.release();
  }
});

const inboxEvent = (type: "delivered" | "cancelled", seq: number): NativeEvent => ({
  id: `evt_inbox_${seq}`,
  created: 20 + seq,
  type: `session.inbox.${type}`,
  durable: { aggregateID: "root", seq, version: 1 },
  data: { sessionID: "root", inboxID: "msg_parked" },
});

test.each([
  { settle: "delivered", turn: "started", state: "read" },
  { settle: "cancelled", turn: "succeeded", state: "retracted" },
] as const)(
  "does not queue a message again that was $settle during the read of an import",
  async ({ settle, turn, state }) => {
    const native = createNativeServer(["root"]);
    native.inboxes.set("root", [
      {
        id: "msg_parked",
        sessionID: "root",
        type: "user",
        delivery: "queue",
        payload: { text: "Parked" },
        time: { created: 4 },
      },
    ]);
    if (turn === "succeeded") native.active.add("root");
    const host = await prepareHost(native, ["root"]);
    try {
      await host.refresh();
      expect(host.message("msg_parked")).toBe("queued");
      await host.refreshAfterImport(async () => {
        native.inboxes.delete("root");
        native.push(inboxEvent(settle, 1));
        native.push(execution("root", turn, 2));
        await host.settle();
        expect(host.message("msg_parked")).toBe(state);
      });
      expect(host.message("msg_parked")).toBe(state);
    } finally {
      await host.release();
    }
  },
);
