import { describe, expect, test } from "bun:test";
import { Effect } from "effect";
import { createBridgeFetch } from "./mcp-bridge-fetch";
import { createBridgeResponder } from "./mcp-host-bridge-request-handler";
import { failureOf } from "./test-support/mcp-bridge";
import {
  unexpectedBrowserTool,
  unexpectedSessionTool,
  unexpectedTaskTool,
} from "./test-support/mcp-host-bridge-test-support";

const createFetch = ({
  listWorkspaces = Effect.succeed({ workspaces: [] }),
  requestClosed = new AbortController().signal,
}: {
  listWorkspaces?: Effect.Effect<{ workspaces: [] }>;
  requestClosed?: AbortSignal;
} = {}) =>
  createBridgeFetch(
    createBridgeResponder(
      {
        ready: () => Effect.die(new Error("unexpected ready call")),
        listWorkspaces: () => listWorkspaces,
        invokeBrowserTool: unexpectedBrowserTool,
        invokeRoutineTool: () => Effect.die(new Error("unexpected Routine tool call")),
        invokeSessionTool: unexpectedSessionTool,
        invoke: unexpectedTaskTool,
      },
      {
        ready: () => Effect.die(new Error("unexpected workflows ready call")),
        connected: () => Effect.die(new Error("unexpected workflows connected call")),
        invoke: () => Effect.die(new Error("unexpected workflows tool invocation")),
      },
      "token-1",
    ),
    requestClosed,
  );
const URL = "http://127.0.0.1/invoke/odt_list_workspaces";
const post = (init: RequestInit = {}): RequestInit => ({
  method: "POST",
  headers: { "x-openducktor-app-token": "token-1" },
  body: "{}",
  ...init,
});

describe("createBridgeFetch", () => {
  test("gives the answer of the bridge with its status", async () => {
    const response = await createFetch()(URL, post());
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({ workspaces: [] });
    const refused = await createFetch()(URL, post({ headers: {} }));
    expect([refused.status, refused.statusText]).toEqual([401, "Unauthorized"]);
  });

  test("keeps the body limit of the bridge", async () => {
    const response = await createFetch()(URL, post({ body: `"${"é".repeat(512 * 1024)}"` }));
    expect(response.ok).toBe(false);
    expect(await response.json()).toMatchObject({
      error: { message: expect.stringContaining("request body exceeds 1 MiB.") },
    });
  });

  test("starts no host work for a connection that closes at once", async () => {
    const connection = new AbortController();
    let started = false;
    const bridgeFetch = createFetch({
      requestClosed: connection.signal,
      listWorkspaces: Effect.sync(() => {
        started = true;
        return { workspaces: [] };
      }),
    });
    const answer = bridgeFetch(URL, post());
    connection.abort(new Error("The process is gone."));
    // The reason comes before the race that waits for it. It must not end the host.
    expect(await failureOf(answer)).toContain("The process is gone.");
    expect(await failureOf(bridgeFetch(URL, post()))).toContain("The process is gone.");
    expect(started).toBe(false);
  });

  test("stops the host work at the time limit and when the connection closes", async () => {
    const connection = new AbortController();
    const timeLimit = new AbortController();
    for (const [signal, stop, message] of [
      [
        timeLimit.signal,
        () => timeLimit.abort(new Error("The operation timed out.")),
        "The operation timed out.",
      ],
      [
        undefined,
        () => connection.abort(new Error("The process is gone.")),
        "The process is gone.",
      ],
    ] as const) {
      const started = Promise.withResolvers<void>();
      const interrupted = Promise.withResolvers<void>();
      const bridgeFetch = createFetch({
        requestClosed: connection.signal,
        listWorkspaces: Effect.sync(() => started.resolve()).pipe(
          Effect.andThen(Effect.never),
          Effect.onInterrupt(() => Effect.sync(() => interrupted.resolve())),
        ),
      });
      const answer = bridgeFetch(URL, post(signal ? { signal } : {}));
      await started.promise;
      stop();
      expect(await failureOf(answer)).toContain(message);
      await interrupted.promise;
    }
  });
});
