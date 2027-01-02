import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { request } from "node:http";
import { tmpdir } from "node:os";
import path from "node:path";
import {
  type HostMcpBridgeStatus,
  ODT_MCP_TOOL_NAMES,
  ODT_MCP_BRIDGE_VERSION,
} from "@openducktor/contracts";
import { Effect } from "effect";
import { BrowserServiceError } from "../../application/browser/browser-service-error";
import { TaskPolicyError } from "../../domain/task";
import { HostOperationError } from "../../effect/host-errors";
import { createWorkspaceSettingsServiceTestDouble } from "../../test-support/service-test-doubles";
import { createMcpHostBridgeServer, type McpHostBridgeServer } from "./mcp-host-bridge-server";
import type {
  McpHostBridgeService,
  McpHostWorkflowsService,
} from "./mcp-host-bridge-request-handler";
import {
  createWorkspaceSettingsService,
  repoConfig,
  requestJson,
  unexpectedBrowserTool,
  unexpectedSessionTool,
  unexpectedTaskTool,
} from "./test-support/mcp-host-bridge-test-support";

const unexpectedWorkflowsService: McpHostWorkflowsService = {
  ready: () => Effect.die(new Error("unexpected workflows ready call")),
  connected: () => Effect.die(new Error("unexpected workflows connected call")),
  invoke: () => Effect.die(new Error("unexpected workflows tool invocation")),
};
const BROWSER_TAB_ID = "6f1c2a8e-3b4d-4e5f-9a6b-7c8d9e0f1a2b";

type BridgeInput = Parameters<typeof createMcpHostBridgeServer>[0];

/** Runs one bridge with stub services in its own folder, then closes it and removes the folder. */
const withBridge = async (
  bridgeService: Partial<McpHostBridgeService>,
  run: (bridge: McpHostBridgeServer, discoveryPath: string) => Promise<void>,
  input: Partial<BridgeInput> = {},
): Promise<void> => {
  const tempDir = await mkdtemp(path.join(tmpdir(), "openducktor-mcp-discovery-"));
  const discoveryPath = path.join(tempDir, "runtime", "mcp-bridge.json");
  const bridge = createMcpHostBridgeServer({
    discoveryPath,
    token: "token-1",
    workspaceSettingsService: createWorkspaceSettingsService(),
    onStatusChanged: () => {},
    workflowsService: unexpectedWorkflowsService,
    bridgeService: {
      invokeBrowserTool: unexpectedBrowserTool,
      invokeRoutineTool: () => Effect.die(new Error("unexpected Routine tool call")),
      invokeSessionTool: unexpectedSessionTool,
      ready: () =>
        Effect.succeed({
          bridgeVersion: ODT_MCP_BRIDGE_VERSION,
          toolNames: [...ODT_MCP_TOOL_NAMES],
          activeStatuses: ["open"],
        }),
      listWorkspaces: () => Effect.succeed({ workspaces: [] }),
      invoke: unexpectedTaskTool,
      ...bridgeService,
    },
    ...input,
  });
  try {
    await run(bridge, discoveryPath);
  } finally {
    await Effect.runPromise(bridge.close());
    await rm(tempDir, { force: true, recursive: true });
  }
};

describe("createMcpHostBridgeServer", () => {
  test("publishes and removes the external MCP discovery file", async () => {
    await withBridge({}, async (bridge, discoveryPath) => {
      await Effect.runPromise(bridge.ensureExternalDiscoveryReady());
      const published: {
        hostToken: string;
        hostUrl: string;
        pid: number;
      } = JSON.parse(await readFile(discoveryPath, "utf8"));
      expect(published).toMatchObject({
        hostToken: "token-1",
        pid: process.pid,
      });
      expect(published.hostUrl.startsWith("http://127.0.0.1:")).toBe(true);
      await Effect.runPromise(bridge.close());
      await expect(readFile(discoveryPath, "utf8")).rejects.toMatchObject({ code: "ENOENT" });
    });
  });
  test("serves health and authenticated MCP invocations", async () => {
    await withBridge(
      {},
      async (bridge) => {
        const connection = await Effect.runPromise(
          bridge.ensureConnection({ workspaceId: "repo" }),
        );
        await expect(
          Effect.runPromise(bridge.ensureConnection({ workspaceId: "missing" })),
        ).rejects.toThrow("Workspace ID is no longer registered.");
        expect(connection).toMatchObject({
          workspaceId: "repo",
          hostToken: "token-1",
        });
        await expect(requestJson(`${connection.hostUrl}/health`)).resolves.toEqual({
          status: 200,
          body: { ok: true },
        });
        const missingToken = await requestJson(`${connection.hostUrl}/invoke/odt_mcp_ready`, {
          method: "POST",
          body: {},
        });
        expect(missingToken.body).toEqual({
          ok: false,
          error: {
            code: "ODT_HOST_BRIDGE_ERROR",
            message: "Missing OpenDucktor web host app token.",
          },
        });
        expect(missingToken.status).toBe(401);
        const ready = await requestJson(`${connection.hostUrl}/invoke/odt_mcp_ready`, {
          method: "POST",
          headers: {
            "x-openducktor-app-token": "token-1",
          },
          body: {},
        });
        expect(ready.body).toEqual({
          bridgeVersion: ODT_MCP_BRIDGE_VERSION,
          toolNames: [...ODT_MCP_TOOL_NAMES],
          activeStatuses: ["open"],
        });
        expect(ready.status).toBe(200);
      },
      {
        workspaceSettingsService: createWorkspaceSettingsServiceTestDouble({
          // The bridge reads the workspace by its ID.
          getLocalRepoConfig: (workspace) =>
            (workspace instanceof Object ? workspace.workspaceId : workspace) === "repo"
              ? Effect.succeed(repoConfig)
              : Effect.fail(
                  new HostOperationError({
                    operation: "test.workspace",
                    message: "Workspace ID is no longer registered.",
                  }),
                ),
        }),
      },
    );
  });

  test("includes JSON-serializable error details in bridge responses", async () => {
    await withBridge(
      {
        ready() {
          return Effect.fail(
            new HostOperationError({
              operation: "test.effect",
              message: "Bridge operation failed.",
              details: { taskId: "task-1", retryable: false, context: { attempt: 2 } },
            }),
          );
        },
      },
      async (bridge) => {
        const connection = await Effect.runPromise(
          bridge.ensureConnection({ workspaceId: "repo" }),
        );
        const response = await requestJson(`${connection.hostUrl}/invoke/odt_mcp_ready`, {
          method: "POST",
          headers: { "x-openducktor-app-token": "token-1" },
          body: {},
        });

        expect(response).toEqual({
          status: 400,
          body: {
            ok: false,
            error: {
              code: "ODT_HOST_BRIDGE_ERROR",
              message: "Bridge operation failed.",
              details: { taskId: "task-1", retryable: false, context: { attempt: 2 } },
            },
          },
        });
      },
    );
  });

  test("reports starting, then ready, and publishes each change", async () => {
    const published: HostMcpBridgeStatus[] = [];
    await withBridge(
      {},
      async (bridge) => {
        expect(bridge.status()).toMatchObject({ state: "starting", hostUrl: null, revision: 0 });
        expect(published).toEqual([]);

        const connection = await Effect.runPromise(
          bridge.ensureConnection({ workspaceId: "repo" }),
        );

        expect(bridge.status()).toMatchObject({
          state: "ready",
          hostUrl: connection.hostUrl,
          failure: null,
          revision: 1,
        });
        expect(published).toEqual([bridge.status()]);
      },
      { onStatusChanged: (status) => published.push(status) },
    );
  });

  test("keeps a failed startup visible and does not retry it", async () => {
    await withBridge({}, async (bridge, discoveryPath) => {
      // A file where the discovery directory must be makes the discovery write fail.
      await writeFile(path.dirname(discoveryPath), "");
      const startup = await Effect.runPromise(Effect.flip(bridge.ensureExternalDiscoveryReady()));
      await rm(path.dirname(discoveryPath));

      const connection = await Effect.runPromise(
        Effect.flip(bridge.ensureConnection({ workspaceId: "repo" })),
      );
      expect(connection.message).toBe(
        `The OpenDucktor MCP host bridge did not start: ${startup.message} Fix the cause, then restart OpenDucktor.`,
      );
      expect(bridge.status()).toMatchObject({
        state: "failed",
        hostUrl: null,
        failure: connection.message,
        revision: 1,
      });
    });
  });

  test("deduplicates concurrent startup requests", async () => {
    await withBridge({}, async (bridge, discoveryPath) => {
      const connections = await Promise.all(
        Array.from({ length: 8 }, () =>
          Effect.runPromise(bridge.ensureConnection({ workspaceId: "repo" })),
        ),
      );
      const [firstConnection] = connections;
      if (!firstConnection) {
        throw new Error("Expected at least one MCP bridge connection.");
      }
      const hostUrls = new Set(connections.map((connection) => connection.hostUrl));

      expect(hostUrls.size).toBe(1);
      expect(connections).toEqual(
        Array.from({ length: 8 }, () => ({
          workspaceId: "repo",
          hostToken: "token-1",
          hostUrl: firstConnection.hostUrl,
        })),
      );

      const published: {
        hostToken: string;
        hostUrl: string;
        pid: number;
      } = JSON.parse(await readFile(discoveryPath, "utf8"));
      expect(published).toEqual({
        hostToken: "token-1",
        hostUrl: firstConnection.hostUrl,
        pid: process.pid,
      });
    });
  });

  test("forwards workspace-scoped commands to the bridge service", async () => {
    const calls: unknown[] = [];
    await withBridge(
      {
        invoke(toolName, input) {
          return Effect.sync(() => {
            calls.push({ toolName, input });
            return {
              task: {
                id: "task-1",
                title: "Task",
                status: "in_progress",
                priority: 2,
                issueType: "feature",
                labels: [],
                createdAt: "2026-05-10T10:00:00.000Z",
                updatedAt: "2026-05-10T10:01:00.000Z",
              },
              eventId: "build-resumed",
            };
          });
        },
      },
      async (bridge) => {
        const connection = await Effect.runPromise(
          bridge.ensureConnection({ workspaceId: "repo" }),
        );
        const response = await requestJson(
          `${connection.hostUrl}/invoke/odt_apply_workflow_event`,
          {
            method: "POST",
            headers: {
              "x-openducktor-app-token": "token-1",
            },
            body: { workspaceId: "repo", taskId: "task-1", eventId: "build-resumed" },
          },
        );
        expect(response.status).toBe(200);
        expect(response.body).toMatchObject({
          task: { id: "task-1", status: "in_progress" },
        });
        expect(calls).toEqual([
          {
            toolName: "odt_apply_workflow_event",
            input: { workspaceId: "repo", taskId: "task-1", eventId: "build-resumed" },
          },
        ]);
      },
    );
  });

  test("preserves coded business errors from workspace-scoped commands", async () => {
    await withBridge(
      {
        invoke() {
          return Effect.fail(
            new TaskPolicyError({
              code: "TASK_TRANSITION_NOT_ALLOWED",
              message: "Transition not allowed for task-1 (bug): closed -> blocked",
              details: { reason: "needs a product decision", taskId: "task-1" },
            }),
          );
        },
      },
      async (bridge) => {
        const connection = await Effect.runPromise(
          bridge.ensureConnection({ workspaceId: "repo" }),
        );
        const response = await requestJson(
          `${connection.hostUrl}/invoke/odt_apply_workflow_event`,
          {
            method: "POST",
            headers: {
              "x-openducktor-app-token": "token-1",
            },
            body: {
              workspaceId: "repo",
              taskId: "task-1",
              eventId: "build-blocked",
              note: "needs a product decision",
            },
          },
        );

        expect(response.status).toBe(400);
        expect(response.body).toEqual({
          ok: false,
          error: {
            code: "TASK_TRANSITION_NOT_ALLOWED",
            message: "Transition not allowed for task-1 (bug): closed -> blocked",
            details: { reason: "needs a product decision", taskId: "task-1" },
          },
        });
      },
    );
  });

  test("routes browser tools with their caller to the browser branch", async () => {
    const calls: unknown[] = [];
    const body = {
      tabId: BROWSER_TAB_ID,
      ref: "e12",
      workspaceId: "repo",
      caller: { runtime: "opencode", runtimeSessionId: "ses_1" },
    };
    await withBridge(
      {
        invokeBrowserTool(toolName, input) {
          return Effect.sync(() => {
            calls.push({ toolName, input });
            return { content: [{ type: "text" as const, text: "Clicked e12" }] };
          });
        },
      },
      async (bridge) => {
        const connection = await Effect.runPromise(
          bridge.ensureConnection({ workspaceId: "repo" }),
        );
        const response = await requestJson(`${connection.hostUrl}/invoke/odt_browser_click`, {
          method: "POST",
          headers: { "x-openducktor-app-token": "token-1" },
          body,
        });

        expect(response).toEqual({
          status: 200,
          body: { content: [{ type: "text", text: "Clicked e12" }] },
        });
        expect(calls).toEqual([{ toolName: "odt_browser_click", input: body }]);
      },
    );
  });

  test("returns browser failures with their message and failure code", async () => {
    await withBridge(
      {
        invokeBrowserTool: () =>
          Effect.fail(
            new BrowserServiceError({
              code: "browser_not_shared",
              operation: "browser.runAgentTool",
              message: "The user stopped sharing this tab. Ask the user to share it again.",
              tabId: BROWSER_TAB_ID,
            }),
          ),
      },
      async (bridge) => {
        const connection = await Effect.runPromise(
          bridge.ensureConnection({ workspaceId: "repo" }),
        );
        const response = await requestJson(`${connection.hostUrl}/invoke/odt_browser_snapshot`, {
          method: "POST",
          headers: { "x-openducktor-app-token": "token-1" },
          body: {
            tabId: BROWSER_TAB_ID,
            workspaceId: "repo",
            caller: { runtime: "codex", runtimeSessionId: "thread-1" },
          },
        });

        expect(response).toEqual({
          status: 400,
          body: {
            ok: false,
            error: {
              code: "ODT_TOOL_EXECUTION_ERROR",
              message: "The user stopped sharing this tab. Ask the user to share it again.",
              details: {
                browserFailure: {
                  code: "browser_not_shared",
                  message: "The user stopped sharing this tab. Ask the user to share it again.",
                  tabId: BROWSER_TAB_ID,
                },
              },
            },
          },
        });
      },
    );
  });

  test("stops the host work of a call when its client stops waiting", async () => {
    const started = Promise.withResolvers<void>();
    const interrupted = Promise.withResolvers<void>();
    await withBridge(
      {
        invokeBrowserTool: () =>
          Effect.sync(() => started.resolve()).pipe(
            Effect.andThen(Effect.never),
            Effect.onInterrupt(() => Effect.sync(() => interrupted.resolve())),
          ),
      },
      async (bridge) => {
        const connection = await Effect.runPromise(
          bridge.ensureConnection({ workspaceId: "repo" }),
        );
        const body = JSON.stringify({
          tabId: BROWSER_TAB_ID,
          workspaceId: "repo",
          caller: { runtime: "codex", runtimeSessionId: "thread-1" },
        });
        const client = request(`${connection.hostUrl}/invoke/odt_browser_snapshot`, {
          method: "POST",
          headers: { "Content-Type": "application/json", "x-openducktor-app-token": "token-1" },
        });
        client.on("error", () => {});
        client.end(body);
        await started.promise;

        client.destroy();

        await interrupted.promise;
      },
    );
  });
});

test("artifact setters use a bounded 16 MiB envelope while other bridge requests keep 1 MiB", async () => {
  const calls: string[] = [];
  await withBridge(
    {
      invoke: (tool) => {
        calls.push(tool);
        return Effect.succeed({
          artifact: {
            taskId: "task-1",
            code: "fixture",
            name: "Fixture",
            classification: "free",
            revision: 1,
            updatedAt: null,
            fileName: "fixture.txt",
            mediaType: "text/plain",
            byteSize: 0,
          },
        });
      },
    },
    async (bridge) => {
      const connection = await Effect.runPromise(bridge.ensureConnection({ workspaceId: "repo" }));
      const send = (tool: string, data: string) =>
        requestJson(`${connection.hostUrl}/invoke/${tool}`, {
          method: "POST",
          headers: { "x-openducktor-app-token": "token-1" },
          body: { taskId: "task-1", dataBase64: data },
        });
      expect(
        (await send("odt_set_task_artifact", Buffer.alloc(10 * 1024 * 1024).toString("base64")))
          .status,
      ).toBe(200);
      const tooLarge = await send("odt_set_task_artifact", "A".repeat(16 * 1024 * 1024));
      expect(tooLarge.status).toBeGreaterThanOrEqual(400);
      expect(tooLarge.body).toMatchObject({
        error: { message: expect.stringContaining("exceeds 16 MiB") },
      });
      for (const tool of ["odt_read_task_artifacts", "odt_delete_task_artifact"]) {
        const unrelated = await send(tool, "A".repeat(2 * 1024 * 1024));
        expect(unrelated.status).toBeGreaterThanOrEqual(400);
        expect(unrelated.body).toMatchObject({
          error: { message: expect.stringContaining("exceeds 1 MiB") },
        });
      }
      expect(calls).toEqual(["odt_set_task_artifact"]);
    },
  );
}, 10_000);
