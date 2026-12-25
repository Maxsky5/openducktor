import { describe, expect, spyOn, test } from "bun:test";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import {
  ODT_MCP_BRIDGE_VERSION,
  ODT_WORKFLOW_DESIGNER_TOOL_NAMES,
  type OdtCaller,
  type OdtWorkflowDesignerToolName,
} from "@openducktor/contracts";
import type { OdtWorkflowsBridgeBody } from "./host-bridge-client";
import { OdtToolError } from "./tool-results";
import { useMcpServerTestLifecycle } from "./test-support/mcp-server-harness";
import { createWorkflowsMcpServer, resolveWorkflowsServerStartup } from "./workflows-server";

useMcpServerTestLifecycle();

const deletedRole = { roleId: "auditor", outcome: "deleted" };

const caller: OdtCaller = { runtime: "claude", runtimeSessionId: "session-1" };

type BridgeCall = { name: OdtWorkflowDesignerToolName; body: OdtWorkflowsBridgeBody };

const binding = { runtime: "antigravity" as const, callerBindingId: "binding-1" };

/** A bridge that counts the ready calls and records the caller of each connected call. */
const readyBridge = (options: { failReady?: boolean; failConnected?: boolean } = {}) => {
  const connected = Promise.withResolvers<void>();
  const connectedCallers: OdtCaller[] = [];
  const bridge = {
    readyCalls: 0,
    connectedCallers,
    connected: connected.promise,
    workflowsReady: async () => {
      bridge.readyCalls += 1;
      if (options.failReady) throw new Error("Host bridge has no workflows tools.");
      return {
        bridgeVersion: ODT_MCP_BRIDGE_VERSION,
        toolNames: [...ODT_WORKFLOW_DESIGNER_TOOL_NAMES],
      };
    },
    workflowsConnected: async (connectedCaller: typeof binding) => {
      bridge.connectedCallers.push(connectedCaller);
      connected.resolve();
      if (options.failConnected) throw new Error("Host bridge answered with HTTP 502.");
    },
  };
  return bridge;
};

const connect = async (
  options: { failReady?: boolean; failConnected?: boolean; failCall?: boolean } = {},
) => {
  const calls: BridgeCall[] = [];
  const bridge = readyBridge(options);
  const server = await createWorkflowsMcpServer({
    workspaceId: "workspace-1",
    resolveCaller: () => caller,
    connectedCaller: binding,
    bridge: {
      workflowsReady: bridge.workflowsReady,
      workflowsConnected: bridge.workflowsConnected,
      callWorkflowsTool: async (name, body) => {
        calls.push({ name, body });
        if (options.failCall)
          throw new OdtToolError({
            code: "ODT_TOOL_EXECUTION_ERROR",
            message: "Workflow designer tools need a Workflow designer session.",
          });
        return deletedRole;
      },
    },
  });
  const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
  await server.connect(serverTransport);
  const connectedBeforeClient = [...bridge.connectedCallers];
  const client = new Client({ name: "workflows-test", version: "1.0.0" });
  await client.connect(clientTransport);
  return { client, calls, bridge, connectedBeforeClient };
};

describe("openducktor_workflows server", () => {
  test("lists only the workflows tools with their approval and read-only hints", async () => {
    const { client } = await connect();
    const { tools: listed } = await client.listTools();

    expect(listed.map((tool) => tool.name)).toEqual([...ODT_WORKFLOW_DESIGNER_TOOL_NAMES]);
    for (const tool of listed) {
      expect(tool.inputSchema.properties ?? {}).not.toHaveProperty("workspaceId");
      expect(tool.inputSchema.properties ?? {}).not.toHaveProperty("caller");
    }
    const annotations = Object.fromEntries(listed.map((tool) => [tool.name, tool.annotations]));
    expect(annotations.odt_read_workflow).toEqual({ readOnlyHint: true });
    expect(annotations.odt_edit_workflow_states).toEqual({
      readOnlyHint: false,
      destructiveHint: false,
    });
    expect(annotations.odt_publish_workflow).toEqual({
      readOnlyHint: false,
      destructiveHint: true,
    });
    const deleteRole = listed.find((tool) => tool.name === "odt_delete_role");
    // The listing has no workspaceId, caller, or closed-object markers.
    expect(deleteRole?.inputSchema).toEqual({
      type: "object",
      properties: { roleId: { type: "string" } },
      required: ["roleId"],
    });
    expect(deleteRole).not.toHaveProperty("outputSchema");
    await client.close();
  });

  test("sends the workspace and the native caller with each call", async () => {
    const { client, calls } = await connect();
    const result = await client.callTool({
      name: "odt_delete_role",
      arguments: { roleId: "auditor" },
    });

    expect(result.isError).toBeUndefined();
    expect(result.structuredContent).toEqual(deletedRole);
    expect(calls).toEqual([
      {
        name: "odt_delete_role",
        body: { roleId: "auditor", workspaceId: "workspace-1", caller },
      },
    ]);
    await client.close();
  });

  test("returns a host refusal as a tool error", async () => {
    const { client } = await connect({ failCall: true });
    const result = await client.callTool({
      name: "odt_delete_role",
      arguments: { roleId: "auditor" },
    });

    expect(result.isError).toBe(true);
    expect(JSON.stringify(result.content)).toContain("need a Workflow designer session");
    await client.close();
  });

  test("does not start and reports no connection when the ready reply fails", async () => {
    const bridge = readyBridge({ failReady: true });
    await expect(
      createWorkflowsMcpServer({
        workspaceId: "workspace-1",
        resolveCaller: () => caller,
        connectedCaller: binding,
        bridge: {
          ...bridge,
          callWorkflowsTool: () => Promise.reject(new Error("No tool call is expected.")),
        },
      }),
    ).rejects.toThrow("Host bridge has no workflows tools.");
    expect(bridge.connectedCallers).toEqual([]);
  });

  test("reports the caller binding as connected only after the MCP initialization", async () => {
    const { client, bridge, connectedBeforeClient } = await connect();
    await bridge.connected;

    expect(connectedBeforeClient).toEqual([]);
    expect(bridge.readyCalls).toBe(1);
    expect(bridge.connectedCallers).toEqual([binding]);
    await client.close();
  });

  test("writes a failed connected call to stderr", async () => {
    const written = Promise.withResolvers<void>();
    const stderr = spyOn(console, "error").mockImplementation(() => written.resolve());
    try {
      const { client } = await connect({ failConnected: true });
      await written.promise;

      expect(stderr).toHaveBeenCalledWith(
        "[openducktor-mcp] The openducktor_workflows server could not tell the host that it is connected: Host bridge answered with HTTP 502.",
      );
      await client.close();
    } finally {
      stderr.mockRestore();
    }
  });

  for (const { label, env, connectedCaller } of [
    {
      label: "the caller binding of an Antigravity process",
      env: { ODT_RUNTIME_KIND: "antigravity", ODT_RUNTIME_CALLER_BINDING_ID: "binding-1" },
      connectedCaller: binding,
    },
    {
      label: "no caller for Claude",
      env: { ODT_RUNTIME_KIND: "claude", ODT_RUNTIME_SESSION_ID: "claude-session-1" },
      connectedCaller: undefined,
    },
    {
      label: "no caller for Codex, which sends the caller with each call",
      env: { ODT_RUNTIME_KIND: "codex" },
      connectedCaller: undefined,
    },
  ]) {
    test(`reads ${label} for the connected call`, async () => {
      const values = {
        ...env,
        ODT_WORKSPACE_ID: "workspace-1",
        ODT_HOST_URL: "http://127.0.0.1:1",
        ODT_HOST_TOKEN: "token",
      };
      const previous = Object.fromEntries(
        Object.keys(values).map((key) => [key, process.env[key]]),
      );
      Object.assign(process.env, values);
      try {
        const startup = await resolveWorkflowsServerStartup({});

        expect(startup.connectedCaller).toEqual(connectedCaller);
      } finally {
        for (const [key, value] of Object.entries(previous)) {
          if (value === undefined) delete process.env[key];
          else process.env[key] = value;
        }
      }
    });
  }
});
