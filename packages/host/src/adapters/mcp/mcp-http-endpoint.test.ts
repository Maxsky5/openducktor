import { describe, expect, spyOn, test } from "bun:test";
import { Agent, type ClientRequest } from "node:http";
import {
  ODT_MCP_BRIDGE_VERSION,
  ODT_MCP_TOOL_NAMES,
  ODT_MCP_WORKFLOWS_SERVER_MODE,
  ODT_WORKFLOW_DESIGNER_TOOL_NAMES,
} from "@openducktor/contracts";
import { Effect } from "effect";
import type { JSONType } from "zod";
import {
  claudeEnv,
  echoedBody,
  failureOf,
  unusedWorkflows,
  withMcpBridge,
} from "./test-support/mcp-bridge";
import { callMcp, sendMcpRequest } from "./test-support/mcp-http-client";

const listSessions = { name: "odt_list_sessions", arguments: {} };
const toolCall = { jsonrpc: "2.0", id: 1, method: "tools/call", params: listSessions };
const initialize = {
  protocolVersion: "2025-06-18",
  capabilities: {},
  clientInfo: { name: "test", version: "1" },
};

describe("MCP HTTP endpoint", () => {
  test("serves the tools of a session and calls the bridge without the network", async () => {
    const fetchSpy = spyOn(globalThis, "fetch");
    try {
      await withMcpBridge(async (hostUrl) => {
        const env = claudeEnv("session-1");
        expect(await callMcp(hostUrl, env, "initialize", initialize)).toMatchObject({
          serverInfo: { name: "openducktor" },
        });
        const { tools } = Object(await callMcp(hostUrl, env, "tools/list"));
        expect(tools.map(({ name }: { name: string }) => name)).toEqual([...ODT_MCP_TOOL_NAMES]);
        expect(
          await callMcp(hostUrl, env, "tools/call", { name: "odt_list_workspaces", arguments: {} }),
        ).toMatchObject({
          structuredContent: { workspaces: [{ workspaceId: "repo", name: "Repo" }] },
        });
      });
      expect(fetchSpy).not.toHaveBeenCalled();
    } finally {
      fetchSpy.mockRestore();
    }
  });

  test("takes the caller from the session headers and never from a message or a session ID", async () => {
    await withMcpBridge(async (hostUrl) => {
      const callers = await Promise.all(
        ["session-1", "session-2"].map(async (sessionId) => {
          const result = await callMcp(
            hostUrl,
            claudeEnv(sessionId),
            "tools/call",
            {
              ...listSessions,
              _meta: { "claudecode/sessionId": "session-3", threadId: "session-3" },
            },
            { "mcp-session-id": "session-3" },
          );
          return echoedBody(result).caller;
        }),
      );
      expect(callers).toEqual([
        { runtime: "claude", runtimeSessionId: "session-1" },
        { runtime: "claude", runtimeSessionId: "session-2" },
      ]);
    });
  });

  test("runs only the tools of the session", async () => {
    await withMcpBridge(async (hostUrl) => {
      const env = { ...claudeEnv("session-1"), ODT_ALLOWED_TOOLS: "odt_read_task" };
      expect(await callMcp(hostUrl, env, "tools/call", listSessions)).toMatchObject({
        isError: true,
        content: [{ text: expect.stringContaining("Tool odt_list_sessions not found") }],
      });
    });
  });

  test("refuses a request with the reason", async () => {
    await withMcpBridge(async (hostUrl) => {
      const env = claudeEnv("session-1");
      const { port } = new URL(hostUrl);
      const connect = { jsonrpc: "2.0", id: 1, method: "initialize", params: initialize };
      const refusals: [Partial<Parameters<typeof sendMcpRequest>[1]>, number, string][] = [
        [{ headers: { "x-openducktor-app-token": null } }, 401, "Missing OpenDucktor web host"],
        [{ headers: { "x-openducktor-app-token": "wrong" } }, 403, "Invalid OpenDucktor web host"],
        // A page in a browser always sends an origin, also through a rebound host name.
        [{ headers: { origin: hostUrl } }, 403, "refuses browser requests"],
        [{ headers: { origin: "null" }, method: "OPTIONS" }, 403, "refuses browser requests"],
        [{ headers: { host: `evil.example:${port}` } }, 403, "accepts only 127.0.0.1"],
        [
          { headers: { host: "evil.example", "x-forwarded-host": `127.0.0.1:${port}` } },
          403,
          "accepts only 127.0.0.1",
        ],
        [
          { headers: { "x-openducktor-app-token": null, "x-forwarded-for": "127.0.0.1" } },
          401,
          "Missing OpenDucktor web host",
        ],
        [{ method: "GET" }, 405, "accepts only POST"],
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
      ];
      for (const [options, status, reason] of refusals) {
        const body = options.method ? {} : { message: connect };
        const answer = await sendMcpRequest(hostUrl, { env, ...body, ...options });
        expect(answer.status).toBe(status);
        expect(answer.text).toContain(reason);
      }
      const broken = await sendMcpRequest(hostUrl, {
        env,
        onRequest: (request) => void request.write("{"),
      });
      expect(broken.status).toBe(400);
    });
  });

  test("stops the host work of a request that its runtime closed", async () => {
    const started = Promise.withResolvers<void>();
    const interrupted = Promise.withResolvers<void>();
    await withMcpBridge(
      async (hostUrl) => {
        let outgoing: ClientRequest | undefined;
        const answer = sendMcpRequest(hostUrl, {
          env: claudeEnv("session-1"),
          message: toolCall,
          onRequest: (request) => (outgoing = request),
        });
        await started.promise;
        outgoing?.destroy(new Error("The runtime is gone."));
        expect(await failureOf(answer)).toContain("The runtime is gone.");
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

  test("answers an open call before the bridge closes, then ends the kept connection", async () => {
    const started = Promise.withResolvers<void>();
    const release = Promise.withResolvers<void>();
    // Runtimes keep the connection of a call for the next one.
    const agent = new Agent({ keepAlive: true });
    try {
      await withMcpBridge(
        async (hostUrl, close) => {
          const answer = sendMcpRequest(hostUrl, {
            env: claudeEnv("session-1"),
            message: toolCall,
            agent,
          });
          await started.promise;
          const closed = close();
          release.resolve();
          expect((await answer).status).toBe(200);
          await closed;
        },
        {
          invokeSessionTool: () =>
            Effect.promise(() => {
              started.resolve();
              return release.promise;
            }).pipe(Effect.as({ sessions: [], nextCursor: null })),
        },
      );
    } finally {
      agent.destroy();
    }
  });

  test("answers many calls of one session at once", async () => {
    await withMcpBridge(async (hostUrl) => {
      const queries = Array.from({ length: 100 }, (_, index) => `query ${index}`);
      const answers = await Promise.all(
        queries.map((query) =>
          callMcp(hostUrl, claudeEnv("session-1"), "tools/call", {
            name: "odt_list_sessions",
            arguments: { query },
          }),
        ),
      );
      expect(answers.map((answer) => echoedBody(answer).query)).toEqual(queries);
    });
  });

  test("serves the workflows server and reports its caller binding as connected", async () => {
    const connected = Promise.withResolvers<JSONType | undefined>();
    await withMcpBridge(
      async (hostUrl) => {
        const env = {
          ODT_WORKSPACE_ID: "repo",
          ODT_RUNTIME_KIND: "antigravity",
          ODT_RUNTIME_CALLER_BINDING_ID: "binding-1",
          ODT_MCP_SERVER_MODE: ODT_MCP_WORKFLOWS_SERVER_MODE,
        };
        const answer = await sendMcpRequest(hostUrl, {
          env,
          message: { jsonrpc: "2.0", method: "notifications/initialized" },
        });
        expect(answer.status).toBe(202);
        expect(await connected.promise).toEqual({
          caller: { runtime: "antigravity", callerBindingId: "binding-1" },
        });
        const { tools } = Object(await callMcp(hostUrl, env, "tools/list"));
        expect(tools.map(({ name }: { name: string }) => name)).toEqual([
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
