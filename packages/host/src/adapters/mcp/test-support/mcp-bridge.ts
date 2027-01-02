import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { ODT_MCP_BRIDGE_VERSION, ODT_MCP_TOOL_NAMES } from "@openducktor/contracts";
import { Effect } from "effect";
import type { JSONType } from "zod";
import { HostOperationError } from "../../../effect/host-errors";
import type {
  McpHostBridgeService,
  McpHostWorkflowsService,
} from "../mcp-host-bridge-request-handler";
import { createMcpHostBridgeServer } from "../mcp-host-bridge-server";
import {
  createWorkspaceSettingsService,
  unexpectedBrowserTool,
  unexpectedTaskTool,
} from "./mcp-host-bridge-test-support";

export const claudeEnv = (sessionId: string) => ({
  ODT_WORKSPACE_ID: "repo",
  ODT_FORBID_WORKSPACE_ID_INPUT: "true",
  ODT_ALLOWED_TOOLS: ODT_MCP_TOOL_NAMES.join(","),
  ODT_RUNTIME_KIND: "claude",
  ODT_RUNTIME_SESSION_ID: sessionId,
});
export const unusedWorkflows: McpHostWorkflowsService = {
  ready: () => Effect.die(new Error("unexpected workflows ready call")),
  connected: () => Effect.die(new Error("unexpected workflows connected call")),
  invoke: () => Effect.die(new Error("unexpected workflows tool invocation")),
};
/** Fails with the request, so the answer of the tool shows what the host received. */
const echoSessionTool: McpHostBridgeService["invokeSessionTool"] = (name, body) =>
  Effect.fail(
    new HostOperationError({ operation: "test.echo", message: JSON.stringify({ name, body }) }),
  );

/** The text of the failure. Bun can stall in `expect(...).rejects` while a host promise waits. */
export const failureOf = async (promise: Promise<unknown>): Promise<string> => {
  const [outcome] = await Promise.allSettled([promise]);
  return outcome.status === "rejected" ? String(outcome.reason) : "";
};

export const echoedBody = (result: JSONType | undefined) =>
  JSON.parse(JSON.parse(Object(result).content[0].text).error.message).body;

/** Runs a bridge with the workspace `repo` and the token `token-1`. */
export const withMcpBridge = async (
  run: (hostUrl: string, close: () => Promise<void>) => Promise<void>,
  {
    createBridge = createMcpHostBridgeServer,
    invokeSessionTool = echoSessionTool,
    workflowsService = unusedWorkflows,
    beforeReady = Effect.void,
  }: {
    createBridge?: typeof createMcpHostBridgeServer;
    /** Holds the check that the bridge does before it starts a server. */
    beforeReady?: Effect.Effect<void>;
    invokeSessionTool?: McpHostBridgeService["invokeSessionTool"];
    workflowsService?: McpHostWorkflowsService;
  } = {},
) => {
  const tempDir = await mkdtemp(path.join(tmpdir(), "openducktor-mcp-connection-"));
  const bridge = createBridge({
    discoveryPath: path.join(tempDir, "mcp-bridge.json"),
    token: "token-1",
    workspaceSettingsService: createWorkspaceSettingsService(),
    onStatusChanged: () => {},
    workflowsService,
    bridgeService: {
      ready: () =>
        beforeReady.pipe(
          Effect.as({
            bridgeVersion: ODT_MCP_BRIDGE_VERSION,
            toolNames: [...ODT_MCP_TOOL_NAMES],
            activeStatuses: ["open"],
          }),
        ),
      listWorkspaces: () => Effect.succeed({ workspaces: [{ workspaceId: "repo", name: "Repo" }] }),
      invokeBrowserTool: unexpectedBrowserTool,
      invokeRoutineTool: () => Effect.die(new Error("unexpected Routine tool call")),
      invokeSessionTool,
      invoke: unexpectedTaskTool,
    },
  });
  const close = async () => void (await Effect.runPromise(bridge.close()));
  try {
    const { hostUrl } = await Effect.runPromise(bridge.ensureConnection({ workspaceId: "repo" }));
    await run(hostUrl, close);
  } finally {
    await close();
    await rm(tempDir, { recursive: true, force: true });
  }
};
