import { describe, expect, test } from "bun:test";
import { ODT_MCP_TOOL_NAMES } from "@openducktor/contracts";
import { hasMcpRelay } from "@openducktor/mcp-relay";
import { buildMcpRelay } from "@openducktor/mcp-relay/build";
import { Effect } from "effect";
import type { JSONType } from "zod";
import { startNodeMcpHost } from "../../testing/mcp-node-host";
import {
  claudeEnv,
  echoedBody,
  echoSessionTool,
  withMcpBridge,
} from "./test-support/mcp-connection-bridge";

// Cargo builds the relay first. Cargo skips the work when the build is current.
const relay = hasMcpRelay() ? buildMcpRelay() : "";

/** Starts the relay as a runtime does, with the environment of the runtime around its own. */
const startRelay = (hostUrl: string, env: Readonly<Record<string, string>>) => {
  const child = Bun.spawn([relay], {
    env: { ...process.env, ...env, ODT_HOST_URL: hostUrl, ODT_HOST_TOKEN: "token-1" },
    stdin: "pipe",
    stdout: "pipe",
    stderr: "pipe",
  });
  const output = child.stdout.pipeThrough(new TextDecoderStream()).getReader();
  let received = "";
  let callId = 100;
  const send = (message: JSONType) => {
    child.stdin.write(`${JSON.stringify({ jsonrpc: "2.0", ...Object(message) })}\n`);
    child.stdin.flush();
  };
  const readResult = async (): Promise<JSONType> => {
    while (!received.includes("\n")) {
      const { done, value } = await output.read();
      if (done) throw new Error("The relay ended before the answer.");
      received += value;
    }
    const end = received.indexOf("\n");
    const { result } = JSON.parse(received.slice(0, end));
    received = received.slice(end + 1);
    return result;
  };
  const request = (id: number, method: string, params: JSONType = {}) => {
    send({ id, method, params });
    return readResult();
  };
  return {
    child,
    initialize: async () => {
      await request(0, "initialize", {
        protocolVersion: "2025-06-18",
        capabilities: {},
        clientInfo: { name: "test", version: "1" },
      });
      send({ method: "notifications/initialized" });
    },
    request,
    readResult,
    callListSessions: (query = "any") => {
      callId += 1;
      send({
        id: callId,
        method: "tools/call",
        params: { name: "odt_list_sessions", arguments: { query } },
      });
    },
  };
};

describe.if(hasMcpRelay())("MCP relay process", () => {
  test("gives each process its tools and its own caller", async () => {
    await withMcpBridge(async (hostUrl) => {
      const callers = await Promise.all(
        ["session-1", "session-2"].map(async (sessionId) => {
          const relayed = startRelay(hostUrl, claudeEnv(sessionId));
          await relayed.initialize();
          const { tools } = Object(await relayed.request(2, "tools/list"));
          expect(tools).toHaveLength(ODT_MCP_TOOL_NAMES.length);
          relayed.callListSessions();
          const { caller } = echoedBody(await relayed.readResult());
          relayed.child.stdin.end();
          expect(await relayed.child.exited).toBe(0);
          return caller;
        }),
      );
      expect(callers).toEqual([
        { runtime: "claude", runtimeSessionId: "session-1" },
        { runtime: "claude", runtimeSessionId: "session-2" },
      ]);
    });
  });

  test("ends with the reason when the host refuses it", async () => {
    await withMcpBridge(async (hostUrl) => {
      const { child } = startRelay(hostUrl, {
        ...claudeEnv("session-1"),
        ODT_WORKSPACE_ID: "dépôt",
      });
      expect(await new Response(child.stderr).text()).toStartWith(
        "[openducktor-mcp] Configured default workspace 'dépôt' was not found",
      );
      expect(await child.exited).toBe(1);
    });
  });

  test("answers an open call after the end of its input", async () => {
    const started = Promise.withResolvers<void>();
    const release = Promise.withResolvers<void>();
    await withMcpBridge(
      async (hostUrl) => {
        const relayed = startRelay(hostUrl, claudeEnv("session-1"));
        await relayed.initialize();
        relayed.callListSessions();
        await started.promise;
        relayed.child.stdin.end();
        // The relay waits longer than for a silent host, because the host reports an open call.
        await Bun.sleep(1_300);
        release.resolve();
        expect(echoedBody(await relayed.readResult()).workspaceId).toBe("repo");
        expect(await relayed.child.exited).toBe(0);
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

  test("answers more calls than run at once after the end of its input", async () => {
    let running = 0;
    let mostRunning = 0;
    // The relay waits longer than for a silent host.
    let release: Promise<void> | undefined;
    await withMcpBridge(
      async (hostUrl) => {
        const relayed = startRelay(hostUrl, claudeEnv("session-1"));
        await relayed.initialize();
        for (let call = 0; call < 150; call += 1) relayed.callListSessions();
        relayed.child.stdin.end();
        for (let call = 0; call < 150; call += 1)
          expect(echoedBody(await relayed.readResult()).workspaceId).toBe("repo");
        expect(await relayed.child.exited).toBe(0);
        expect(mostRunning).toBe(100);
      },
      {
        invokeSessionTool: (name, body) =>
          Effect.promise(async () => {
            running += 1;
            mostRunning = Math.max(mostRunning, running);
            await (release ??= Bun.sleep(1_300));
            running -= 1;
          }).pipe(Effect.andThen(echoSessionTool(name, body))),
      },
    );
  });

  // The calls send 100 MB through two real processes, which needs more than the default time limit.
  test("keeps the connection of a process that sends more than the host reads", async () => {
    const host = await startNodeMcpHost();
    const relayed = startRelay(host.url, claudeEnv("session-1"));
    await relayed.initialize();
    // The host runs the slow calls at once. It stops to read when 64 MiB of the other calls wait.
    for (let call = 0; call < 100; call += 1) relayed.callListSessions("slow");
    for (let call = 0; call < 25; call += 1) relayed.callListSessions("a".repeat(4 * 1024 * 1024));
    const answers: string[] = [];
    for (let call = 0; call < 125; call += 1)
      answers.push(JSON.stringify(await relayed.readResult()));
    expect(answers.filter((answer) => answer.includes("slow"))).toHaveLength(100);
    expect(answers.filter((answer) => answer.includes("Too big"))).toHaveLength(25);
    relayed.child.stdin.end();
    expect(await relayed.child.exited).toBe(0);
    expect(await host.stop()).toMatchObject({ exit: 0, errors: "" });
  }, 30_000);

  test("stops the host work of a killed process, and ends with the bridge", async () => {
    const started = Promise.withResolvers<void>();
    const interrupted = Promise.withResolvers<void>();
    await withMcpBridge(
      async (hostUrl, close) => {
        const killed = startRelay(hostUrl, claudeEnv("session-1"));
        await killed.initialize();
        killed.callListSessions();
        await started.promise;
        killed.child.kill("SIGKILL");
        await interrupted.promise;

        const open = startRelay(hostUrl, claudeEnv("session-2"));
        await open.initialize();
        await close();
        await open.child.exited;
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
});
