import { describe, expect, spyOn, test } from "bun:test";
import {
  ODT_MCP_BRIDGE_VERSION,
  ODT_MCP_TOOL_NAMES,
  ODT_MCP_WORKFLOWS_SERVER_MODE,
  ODT_WORKFLOW_DESIGNER_TOOL_NAMES,
} from "@openducktor/contracts";
import { RelayTransport } from "@openducktor/mcp-server";
import { Effect } from "effect";
import type { JSONType } from "zod";
import {
  claudeEnv,
  echoedBody,
  echoSessionTool,
  failureOf,
  unusedWorkflows,
  withMcpBridge,
} from "./test-support/mcp-connection-bridge";
import {
  connectMcpProcess,
  initializeMcpProcess,
  type McpProcessConnection,
} from "./test-support/mcp-process-connection";

const callListSessions = (connection: McpProcessConnection, id: number, extra: JSONType = {}) =>
  connection.request(id, "tools/call", {
    name: "odt_list_sessions",
    arguments: {},
    ...Object(extra),
  });

describe("MCP connection endpoint", () => {
  test("serves the tools of a process and calls the bridge without the network", async () => {
    const fetchSpy = spyOn(globalThis, "fetch");
    try {
      await withMcpBridge(async (hostUrl) => {
        const connection = await connectMcpProcess(hostUrl, { env: claudeEnv("session-1") });
        expect(connection.status).toBe(101);
        await initializeMcpProcess(connection);
        const { result } = await connection.request(1, "tools/list");
        expect(Object(result).tools.map(({ name }: { name: string }) => name)).toEqual([
          ...ODT_MCP_TOOL_NAMES,
        ]);
        const call = await connection.request(2, "tools/call", {
          name: "odt_list_workspaces",
          arguments: {},
        });
        expect(call.result).toMatchObject({
          structuredContent: { workspaces: [{ workspaceId: "repo", name: "Repo" }] },
        });
      });
      expect(fetchSpy).not.toHaveBeenCalled();
    } finally {
      fetchSpy.mockRestore();
    }
  });

  test("takes the caller from the environment of each process and never from a message", async () => {
    await withMcpBridge(async (hostUrl) => {
      const connections = await Promise.all(
        ["session-1", "session-2"].map((id) => connectMcpProcess(hostUrl, { env: claudeEnv(id) })),
      );
      await Promise.all(connections.map(initializeMcpProcess));
      const [first, second] = await Promise.all(
        connections.map((connection) =>
          callListSessions(connection, 1, {
            _meta: { "claudecode/sessionId": "session-3", threadId: "session-3" },
          }),
        ),
      );
      expect(echoedBody(first?.result).caller).toEqual({
        runtime: "claude",
        runtimeSessionId: "session-1",
      });
      expect(echoedBody(second?.result).caller).toEqual({
        runtime: "claude",
        runtimeSessionId: "session-2",
      });
    });
  });

  test("refuses a process with the reason, and starts no server for it", async () => {
    await withMcpBridge(async (hostUrl) => {
      const env = claudeEnv("session-1");
      const refusals = [
        [{ env, path: "/other" }, 404, "MCP host bridge endpoint not found."],
        [{ env, protocol: "websocket" }, 404, "MCP host bridge endpoint not found."],
        [{ env, token: null }, 401, "Missing OpenDucktor web host app token."],
        [{ env, token: "wrong" }, 403, "Invalid OpenDucktor web host app token."],
        [
          { env: { ...env, ODT_WORKSPACE_ID: "gone" } },
          503,
          "Configured default workspace 'gone' was not found on the running OpenDucktor host.",
        ],
        [
          { env: { ...env, ODT_RUNTIME_SESSION_ID: "" } },
          503,
          "ODT_RUNTIME_SESSION_ID must name the calling session when ODT_RUNTIME_KIND is claude.",
        ],
        [
          { env: { ...env, ODT_ALLOWED_TOOLS: "odt_unknown\r\nx-odt-workspace-id: gone" } },
          503,
          "ODT_ALLOWED_TOOLS contains unknown OpenDucktor MCP tool",
        ],
      ] as const;
      for (const [options, status, reason] of refusals) {
        const connection = await connectMcpProcess(hostUrl, options);
        expect(connection.status).toBe(status);
        expect(await connection.refusal()).toContain(reason);
      }
    });
  });

  test("answers the open calls after the end of the input, then closes the connection", async () => {
    const release = Promise.withResolvers<void>();
    const started = Promise.withResolvers<void>();
    await withMcpBridge(
      async (hostUrl) => {
        const connection = await connectMcpProcess(hostUrl, { env: claudeEnv("session-1") });
        await initializeMcpProcess(connection);
        const answer = callListSessions(connection, 1);
        await started.promise;
        connection.endInput();
        release.resolve();
        expect(Object((await answer).result).isError).toBe(true);
        await connection.ended;

        const cancelling = await connectMcpProcess(hostUrl, { env: claudeEnv("session-3") });
        await initializeMcpProcess(cancelling);
        cancelling.send({
          id: 1,
          method: "tools/call",
          params: { name: "odt_list_sessions", arguments: {} },
        });
        cancelling.send({ method: "notifications/cancelled", params: { requestId: 1 } });
        cancelling.endInput();
        await cancelling.ended;

        const idle = await connectMcpProcess(hostUrl, { env: claudeEnv("session-2") });
        idle.endInput();
        await idle.ended;
      },
      {
        invokeSessionTool: (name, body) =>
          Effect.promise(() => {
            started.resolve();
            return release.promise;
          }).pipe(Effect.andThen(echoSessionTool(name, body))),
      },
    );
  });

  test("stops the host work of a process that is gone", async () => {
    const started = Promise.withResolvers<void>();
    const interrupted = Promise.withResolvers<void>();
    await withMcpBridge(
      async (hostUrl) => {
        const connection = await connectMcpProcess(hostUrl, { env: claudeEnv("session-1") });
        await initializeMcpProcess(connection);
        connection.send({
          id: 1,
          method: "tools/call",
          params: { name: "odt_list_sessions", arguments: {} },
        });
        await started.promise;
        connection.kill();
        await interrupted.promise;
      },
      {
        invokeSessionTool: () =>
          Effect.sync(() => started.resolve()).pipe(
            Effect.andThen(Effect.never),
            Effect.onInterrupt(() => Effect.sync(() => interrupted.resolve())),
          ),
      },
    );
  });

  test("reads messages in parts and more than one message in a part", async () => {
    await withMcpBridge(async (hostUrl) => {
      const connection = await connectMcpProcess(hostUrl, { env: claudeEnv("session-1") });
      await initializeMcpProcess(connection);
      const message = (id: number) =>
        Buffer.from(
          `${JSON.stringify({
            jsonrpc: "2.0",
            id,
            method: "tools/call",
            params: { name: "odt_list_sessions", arguments: { query: "é\u2028🦆" } },
          })}\n`,
        );
      for (const byte of message(1)) {
        connection.write(Uint8Array.of(byte));
        await new Promise(setImmediate);
      }
      connection.write(Buffer.concat([message(2), message(3), message(4).subarray(0, 40)]));
      connection.write(message(4).subarray(40));
      for (const id of [1, 2, 3, 4]) {
        const { result } = await connection.reply(id);
        expect(echoedBody(result).query).toBe("é\u2028🦆");
      }
    });
  });

  test("starts no server for a process that is gone before the server is ready", async () => {
    const start = spyOn(RelayTransport.prototype, "start");
    const checked = Promise.withResolvers<void>();
    const interrupted = Promise.withResolvers<void>();
    try {
      await withMcpBridge(
        async (hostUrl) => {
          const connecting = connectMcpProcess(hostUrl, {
            env: claudeEnv("session-1"),
            onConnect: (socket) => void checked.promise.then(() => socket.destroy()),
          });
          expect(await failureOf(connecting)).toContain("The host closed the connection.");
          await interrupted.promise;
        },
        {
          beforeReady: Effect.sync(() => checked.resolve()).pipe(
            Effect.andThen(Effect.never),
            Effect.onInterrupt(() => Effect.sync(() => interrupted.resolve())),
          ),
        },
      );
      expect(start).not.toHaveBeenCalled();
    } finally {
      start.mockRestore();
    }
  });

  test("runs 100 calls at once and answers all later calls", async () => {
    const release = Promise.withResolvers<void>();
    const full = Promise.withResolvers<void>();
    let started = 0;
    await withMcpBridge(
      async (hostUrl) => {
        const connection = await connectMcpProcess(hostUrl, { env: claudeEnv("session-1") });
        await initializeMcpProcess(connection);
        const answers = Array.from({ length: 250 }, (_, index) =>
          callListSessions(connection, index + 1),
        );
        await full.promise;
        // Another process still gets its answers.
        const other = await connectMcpProcess(hostUrl, { env: claudeEnv("session-2") });
        await initializeMcpProcess(other);
        expect(started).toBe(100);
        release.resolve();
        for (const { result } of await Promise.all(answers))
          expect(echoedBody(result).caller.runtimeSessionId).toBe("session-1");
      },
      {
        invokeSessionTool: (name, body) =>
          Effect.promise(() => {
            started += 1;
            if (started === 100) full.resolve();
            return release.promise;
          }).pipe(Effect.andThen(echoSessionTool(name, body))),
      },
    );
    expect(started).toBe(250);
  });

  test("handles each other message at once while calls wait", async () => {
    const release = Promise.withResolvers<void>();
    const full = Promise.withResolvers<void>();
    const queries: string[] = [];
    await withMcpBridge(
      async (hostUrl) => {
        const connection = await connectMcpProcess(hostUrl, { env: claudeEnv("session-1") });
        await initializeMcpProcess(connection);
        const call = (id: number) =>
          connection.send({
            id,
            method: "tools/call",
            params: { name: "odt_list_sessions", arguments: { query: `call ${id}` } },
          });
        for (let id = 1; id <= 103; id += 1) call(id);
        await full.promise;
        for (const requestId of [1, 102])
          connection.send({ method: "notifications/cancelled", params: { requestId } });
        expect((await connection.request(200, "ping")).result).toEqual({});
        connection.endInput();
        release.resolve();
        await connection.ended;

        const waited = queries.slice(100);
        expect(waited.toSorted()).toEqual(["call 101", "call 103"]);
        for (const id of [1, 102])
          expect(await failureOf(connection.reply(id))).toContain(
            "The host closed the connection.",
          );
        expect(echoedBody((await connection.reply(103)).result).query).toBe("call 103");
      },
      {
        invokeSessionTool: (name, body) =>
          Effect.promise(() => {
            queries.push(Object(body).query);
            if (queries.length === 100) full.resolve();
            return release.promise;
          }).pipe(Effect.andThen(echoSessionTool(name, body))),
      },
    );
  });

  test("closes the connections with the bridge", async () => {
    await withMcpBridge(async (hostUrl, close) => {
      const connection = await connectMcpProcess(hostUrl, { env: claudeEnv("session-1") });
      await initializeMcpProcess(connection);
      await close();
      await connection.ended;
    });
  });

  test("serves the workflows server and reports its caller binding as connected", async () => {
    const connected = Promise.withResolvers<JSONType | undefined>();
    await withMcpBridge(
      async (hostUrl) => {
        const connection = await connectMcpProcess(hostUrl, {
          env: {
            ODT_WORKSPACE_ID: "repo",
            ODT_RUNTIME_KIND: "antigravity",
            ODT_RUNTIME_CALLER_BINDING_ID: "binding-1",
            ODT_MCP_SERVER_MODE: ODT_MCP_WORKFLOWS_SERVER_MODE,
          },
        });
        await initializeMcpProcess(connection);
        expect(await connected.promise).toEqual({
          caller: { runtime: "antigravity", callerBindingId: "binding-1" },
        });
        const { result } = await connection.request(1, "tools/list");
        expect(Object(result).tools.map(({ name }: { name: string }) => name)).toEqual([
          ...ODT_WORKFLOW_DESIGNER_TOOL_NAMES,
        ]);
      },
      {
        workflowsService: {
          ...unusedWorkflows,
          ready: () =>
            Effect.succeed({
              bridgeVersion: ODT_MCP_BRIDGE_VERSION,
              toolNames: [...ODT_WORKFLOW_DESIGNER_TOOL_NAMES],
            }),
          connected: (input) =>
            Effect.sync(() => {
              connected.resolve(input);
              return { ok: true } as const;
            }),
        },
      },
    );
  });
});
