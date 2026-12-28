import { OdtTaskStore } from "./odt-task-store";
import { describe, expect, spyOn, test } from "bun:test";
import {
  ODT_BROWSER_BRIDGE_TIMEOUT_MS,
  ODT_TOOL_SCHEMAS,
  isOdtSubagentToolName,
  ODT_MCP_BRIDGE_VERSION,
  ODT_WORKFLOW_DESIGNER_TOOL_NAMES,
} from "@openducktor/contracts";
import { z } from "zod";
import { OdtHostBridgeClient } from "./host-bridge-client";
import { mcpToolPayloadSchema, type McpToolPayload, OdtToolError } from "./tool-results";

const TEST_ACTIVE_STATUSES = ["open", "in_progress", "blocked"];

const jsonResponse = (payload: McpToolPayload, init: ResponseInit = {}): Response =>
  new Response(JSON.stringify(payload), {
    headers: { "Content-Type": "application/json" },
    status: 200,
    ...init,
  });

const summaryPayload = {
  task: {
    id: "task-1",
    title: "Bridge task",
    status: "open",
    priority: 2,
    issueType: "task",
    labels: [],
    targetBranch: {
      remote: "origin",
      branch: "main",
    },
    createdAt: "2026-04-09T00:00:00.000Z",
    updatedAt: "2026-04-09T00:00:00.000Z",
    workflowArtifacts: {
      spec: { present: false },
      plan: { present: false },
      qaReport: { present: false },
    },
  },
};

const readTaskPayload = { task: { ...summaryPayload.task, description: "", artifacts: [] } };

describe("OdtHostBridgeClient", () => {
  test("ready sends one authenticated readiness request and validates tool coverage", async () => {
    const requests: Array<{
      url: string;
      method: string | undefined;
      headers: HeadersInit | undefined;
      body: string | undefined;
    }> = [];
    const fetchImpl: typeof fetch = async (input, init) => {
      const body = z.string().safeParse(init?.body);
      requests.push({
        url: String(input),
        method: init?.method,
        headers: init?.headers,
        body: body.success ? body.data : undefined,
      });
      return jsonResponse({
        bridgeVersion: ODT_MCP_BRIDGE_VERSION,
        toolNames: Object.keys(ODT_TOOL_SCHEMAS),
        activeStatuses: TEST_ACTIVE_STATUSES,
      });
    };

    const client = new OdtHostBridgeClient(
      {
        baseUrl: "http://127.0.0.1:14327",
        appToken: "host-token",
      },
      { fetchImpl },
    );

    await expect(client.ready()).resolves.toEqual({
      bridgeVersion: ODT_MCP_BRIDGE_VERSION,
      toolNames: Object.keys(ODT_TOOL_SCHEMAS),
      activeStatuses: TEST_ACTIVE_STATUSES,
    });
    expect(requests).toEqual([
      {
        url: "http://127.0.0.1:14327/invoke/odt_mcp_ready",
        method: "POST",
        headers: {
          Accept: "application/json",
          "Content-Type": "application/json",
          "x-openducktor-app-token": "host-token",
        },
        body: "{}",
      },
    ]);
  });

  test("workflows ready sends no caller, and workflows connected sends the caller binding", async () => {
    const requests: Array<{ url: string; body: unknown }> = [];
    const fetchImpl: typeof fetch = async (input, init) => {
      requests.push({ url: String(input), body: JSON.parse(z.string().parse(init?.body)) });
      return String(input).endsWith("/odt_workflows_mcp_ready")
        ? jsonResponse({
            bridgeVersion: ODT_MCP_BRIDGE_VERSION,
            toolNames: [...ODT_WORKFLOW_DESIGNER_TOOL_NAMES],
          })
        : jsonResponse({ ok: true });
    };
    const client = new OdtHostBridgeClient({ baseUrl: "http://127.0.0.1:14327" }, { fetchImpl });

    await client.workflowsReady();
    await client.workflowsConnected({ runtime: "antigravity", callerBindingId: "binding-1" });

    expect(requests).toEqual([
      { url: "http://127.0.0.1:14327/invoke/odt_workflows_mcp_ready", body: {} },
      {
        url: "http://127.0.0.1:14327/invoke/odt_workflows_mcp_connected",
        body: { caller: { runtime: "antigravity", callerBindingId: "binding-1" } },
      },
    ]);
  });

  test("ready preserves invalid authentication failures", async () => {
    const fetchImpl: typeof fetch = async () => {
      return jsonResponse(
        {
          ok: false,
          error: {
            code: "ODT_HOST_BRIDGE_ERROR",
            message: "Invalid OpenDucktor web host app token.",
          },
        },
        { status: 401, statusText: "Unauthorized" },
      );
    };

    const client = new OdtHostBridgeClient({ baseUrl: "http://127.0.0.1:14327" }, { fetchImpl });

    await expect(client.ready()).rejects.toThrow("Invalid OpenDucktor web host app token.");
  });

  test("ready rejects malformed readiness responses", async () => {
    const fetchImpl: typeof fetch = async () =>
      jsonResponse({ bridgeVersion: ODT_MCP_BRIDGE_VERSION });
    const client = new OdtHostBridgeClient({ baseUrl: "http://127.0.0.1:14327" }, { fetchImpl });

    await expect(client.ready()).rejects.toMatchObject({
      code: "ODT_HOST_RESPONSE_INVALID",
      details: { command: "odt_mcp_ready" },
    });
  });

  test("ready rejects readiness responses that omit required tools", async () => {
    const fetchImpl: typeof fetch = async () =>
      jsonResponse({
        bridgeVersion: ODT_MCP_BRIDGE_VERSION,
        toolNames: ["odt_read_task"],
        activeStatuses: TEST_ACTIVE_STATUSES,
      });
    const client = new OdtHostBridgeClient({ baseUrl: "http://127.0.0.1:14327" }, { fetchImpl });

    await expect(client.ready()).rejects.toMatchObject({
      code: "ODT_HOST_RESPONSE_INVALID",
      details: {
        missingToolNames: Object.keys(ODT_TOOL_SCHEMAS).filter(
          (toolName) => toolName !== "odt_read_task" && !isOdtSubagentToolName(toolName),
        ),
      },
    });
  });

  test("accepts a legacy host but rejects an incomplete subagent tool set", async () => {
    const toolNames = Object.keys(ODT_TOOL_SCHEMAS).filter((name) => !isOdtSubagentToolName(name));
    const client = new OdtHostBridgeClient(
      { baseUrl: "http://127.0.0.1:14327" },
      {
        fetchImpl: async () =>
          jsonResponse({
            bridgeVersion: ODT_MCP_BRIDGE_VERSION,
            toolNames,
            activeStatuses: TEST_ACTIVE_STATUSES,
          }),
      },
    );
    expect((await client.ready()).toolNames).toEqual(toolNames);
    toolNames.push("odt_start_subagent");
    await expect(client.ready()).rejects.toThrow("missing required subagent tools");
  });

  test("wraps host transport failures as bridge errors", async () => {
    const fetchImpl: typeof fetch = async () => {
      throw new TypeError("fetch failed");
    };

    const client = new OdtHostBridgeClient({ baseUrl: "http://127.0.0.1:14327" }, { fetchImpl });

    try {
      await client.listWorkspaces();
      throw new Error("Expected listWorkspaces() to reject.");
    } catch (error) {
      if (!(error instanceof OdtToolError)) {
        throw error;
      }
      expect(error.code).toBe("ODT_HOST_BRIDGE_ERROR");
      expect(error.message).toContain("host odt_list_workspaces failed: fetch failed");
      expect(error.details).toEqual({ action: "host odt_list_workspaces" });
      expect(error.cause).toBeInstanceOf(TypeError);
    }
  });

  test("preserves coded host business errors without wrapping them as bridge errors", async () => {
    const fetchImpl: typeof fetch = async () => {
      return jsonResponse(
        {
          ok: false,
          error: {
            code: "TASK_TRANSITION_NOT_ALLOWED",
            message: "Transition not allowed for task-1 (bug): closed -> blocked",
          },
        },
        { status: 400, statusText: "Bad Request" },
      );
    };

    const client = new OdtHostBridgeClient({ baseUrl: "http://127.0.0.1:14327" }, { fetchImpl });

    try {
      await client.call("odt_apply_workflow_event", "repo", {
        taskId: "task-1",
        eventId: "build-blocked",
        note: "needs a product decision",
      });
      throw new Error("Expected call() to reject.");
    } catch (error) {
      if (!(error instanceof OdtToolError)) {
        throw error;
      }
      expect(error.code).toBe("TASK_TRANSITION_NOT_ALLOWED");
      expect(error.message).toBe("Transition not allowed for task-1 (bug): closed -> blocked");
      expect(error.details).toBeUndefined();
    }
  });

  test("preserves canonical host bridge error details", async () => {
    const fetchImpl: typeof fetch = async () => {
      return jsonResponse(
        {
          ok: false,
          error: {
            code: "ODT_HOST_BRIDGE_ERROR",
            message: "Task not found: task-1",
            details: { workspaceId: "repo", taskId: "task-1" },
          },
        },
        { status: 400, statusText: "Bad Request" },
      );
    };

    const client = new OdtHostBridgeClient({ baseUrl: "http://127.0.0.1:14327" }, { fetchImpl });

    try {
      await client.call("odt_apply_workflow_event", "repo", {
        taskId: "task-1",
        eventId: "build-blocked",
        note: "needs a product decision",
      });
      throw new Error("Expected call() to reject.");
    } catch (error) {
      if (!(error instanceof OdtToolError)) {
        throw error;
      }
      expect(error.code).toBe("ODT_HOST_BRIDGE_ERROR");
      expect(error.message).toBe("Task not found: task-1");
      expect(error.details).toEqual({
        workspaceId: "repo",
        taskId: "task-1",
      });
    }
  });

  test("preserves canonical host bridge error issues", async () => {
    const issues = [
      {
        path: ["workspaceId"],
        code: "forbidden_workspace_id",
        message: "workspaceId is fixed by the startup workspace and is not allowed in tool input.",
      },
    ];
    const fetchImpl: typeof fetch = async () => {
      return jsonResponse(
        {
          ok: false,
          error: {
            code: "ODT_WORKSPACE_SCOPE_VIOLATION",
            message: "workspaceId is not allowed",
            issues,
          },
        },
        { status: 400, statusText: "Bad Request" },
      );
    };

    const client = new OdtHostBridgeClient({ baseUrl: "http://127.0.0.1:14327" }, { fetchImpl });

    try {
      await client.call("odt_read_task", "repo", {
        taskId: "task-1",
      });
      throw new Error("Expected call() to reject.");
    } catch (error) {
      if (!(error instanceof OdtToolError)) {
        throw error;
      }
      expect(error.code).toBe("ODT_WORKSPACE_SCOPE_VIOLATION");
      expect(error.message).toBe("workspaceId is not allowed");
      expect(error.issues).toEqual(issues);
    }
  });

  test("wraps non-canonical host HTTP errors as bridge failures", async () => {
    const fetchImpl: typeof fetch = async () => {
      return jsonResponse(
        { error: "legacy bridge error" },
        { status: 400, statusText: "Bad Request" },
      );
    };

    const client = new OdtHostBridgeClient({ baseUrl: "http://127.0.0.1:14327" }, { fetchImpl });

    try {
      await client.call("odt_apply_workflow_event", "repo", {
        taskId: "task-1",
        eventId: "build-blocked",
        note: "needs a product decision",
      });
      throw new Error("Expected call() to reject.");
    } catch (error) {
      if (!(error instanceof OdtToolError)) {
        throw error;
      }
      expect(error.code).toBe("ODT_HOST_BRIDGE_ERROR");
      expect(error.message).toBe("host odt_apply_workflow_event failed with HTTP 400 Bad Request");
      expect(error.details).toEqual({
        action: "host odt_apply_workflow_event",
        status: 400,
        statusText: "Bad Request",
      });
    }
  });

  test("wraps invalid host JSON responses as response errors", async () => {
    const fetchImpl: typeof fetch = async () => {
      return new Response("not json", {
        headers: { "Content-Type": "application/json" },
        status: 200,
      });
    };

    const client = new OdtHostBridgeClient({ baseUrl: "http://127.0.0.1:14327" }, { fetchImpl });

    try {
      await client.listWorkspaces();
      throw new Error("Expected listWorkspaces() to reject.");
    } catch (error) {
      if (!(error instanceof OdtToolError)) {
        throw error;
      }
      expect(error.code).toBe("ODT_HOST_RESPONSE_INVALID");
      expect(error.message).toContain("Invalid JSON response from host odt_list_workspaces");
      expect(error.details).toEqual({ action: "host odt_list_workspaces" });
      expect(error.cause).toBeInstanceOf(SyntaxError);
    }
  });

  test("listWorkspaces forwards a workspace-free request and validates the response", async () => {
    const requests: Array<{ url: string; body: McpToolPayload }> = [];
    const fetchImpl: typeof fetch = async (input, init) => {
      const url = String(input);
      requests.push({
        url,
        body: mcpToolPayloadSchema.parse(JSON.parse(String(init?.body ?? "{}"))),
      });
      return jsonResponse({
        workspaces: [
          {
            workspaceId: "repo",
            name: "Repo",
          },
        ],
      });
    };

    const client = new OdtHostBridgeClient({ baseUrl: "http://127.0.0.1:14327" }, { fetchImpl });

    await expect(client.listWorkspaces()).resolves.toEqual({
      workspaces: [
        {
          workspaceId: "repo",
          name: "Repo",
        },
      ],
    });

    expect(requests).toEqual([
      {
        url: "http://127.0.0.1:14327/invoke/odt_list_workspaces",
        body: {},
      },
    ]);
  });

  test("call forwards workspace-scoped payloads and validates the response", async () => {
    const requests: Array<{ url: string; body: McpToolPayload }> = [];
    const fetchImpl: typeof fetch = async (input, init) => {
      const url = String(input);
      requests.push({
        url,
        body: mcpToolPayloadSchema.parse(JSON.parse(String(init?.body ?? "{}"))),
      });
      return jsonResponse(readTaskPayload);
    };

    const client = new OdtHostBridgeClient({ baseUrl: "http://127.0.0.1:14327" }, { fetchImpl });

    const result = await client.call("odt_read_task", "repo", { taskId: "task-1" });
    expect(result.task.id).toBe("task-1");
    expect(requests).toEqual([
      {
        url: "http://127.0.0.1:14327/invoke/odt_read_task",
        body: {
          workspaceId: "repo",
          taskId: "task-1",
        },
      },
    ]);
  });

  test("callBrowserTool sends the caller and waits longer than other tools", async () => {
    const tabId = "6f1c2a8e-3b4d-4e5f-9a6b-7c8d9e0f1a2b";
    const requests: Array<{ url: string; body: McpToolPayload }> = [];
    const fetchImpl: typeof fetch = async (input, init) => {
      requests.push({
        url: String(input),
        body: mcpToolPayloadSchema.parse(JSON.parse(String(init?.body ?? "{}"))),
      });
      return jsonResponse({ content: [{ type: "text", text: "Clicked e12" }] });
    };
    const timeout = spyOn(AbortSignal, "timeout");
    try {
      const client = new OdtHostBridgeClient({ baseUrl: "http://127.0.0.1:14327" }, { fetchImpl });

      await expect(
        client.callBrowserTool(
          "odt_browser_click",
          "repo",
          { tabId, ref: "e12" },
          { runtime: "codex", runtimeSessionId: "thread-1" },
        ),
      ).resolves.toEqual({ content: [{ type: "text", text: "Clicked e12" }] });
      await client.call("odt_read_task", "repo", { taskId: "task-1" }).catch(() => undefined);

      expect(timeout.mock.calls).toEqual([[ODT_BROWSER_BRIDGE_TIMEOUT_MS], [10_000]]);
    } finally {
      timeout.mockRestore();
    }
    expect(requests[0]).toEqual({
      url: "http://127.0.0.1:14327/invoke/odt_browser_click",
      body: {
        tabId,
        ref: "e12",
        workspaceId: "repo",
        caller: { runtime: "codex", runtimeSessionId: "thread-1" },
      },
    });
  });

  test("callSessionTool sends the caller and waits longer for a send and a reply wait", async () => {
    const requests: Array<{ url: string; body: McpToolPayload }> = [];
    const waitResult = { status: "still_working" };
    const fetchImpl: typeof fetch = async (input, init) => {
      requests.push({
        url: String(input),
        body: mcpToolPayloadSchema.parse(JSON.parse(String(init?.body ?? "{}"))),
      });
      return jsonResponse(waitResult);
    };
    const timeout = spyOn(AbortSignal, "timeout");
    try {
      const client = new OdtHostBridgeClient({ baseUrl: "http://127.0.0.1:14327" }, { fetchImpl });
      await expect(
        client.callSessionTool(
          "odt_wait_session_reply",
          "repo",
          { session: "chat:c1", sendId: "send-1" },
          { runtime: "codex", runtimeSessionId: "thread-1" },
        ),
      ).resolves.toEqual(waitResult);
      await client
        .callSessionTool("odt_send_session_message", "repo", {
          session: "chat:c1",
          message: "Hi",
          mode: "default",
        })
        .catch(() => undefined);
      await client
        .callSessionTool("odt_list_sessions", "repo", { limit: 10 })
        .catch(() => undefined);
      expect(timeout.mock.calls).toEqual([
        [ODT_BROWSER_BRIDGE_TIMEOUT_MS],
        [ODT_BROWSER_BRIDGE_TIMEOUT_MS],
        [10_000],
      ]);
    } finally {
      timeout.mockRestore();
    }
    expect(requests[0]).toEqual({
      url: "http://127.0.0.1:14327/invoke/odt_wait_session_reply",
      body: {
        session: "chat:c1",
        sendId: "send-1",
        workspaceId: "repo",
        caller: { runtime: "codex", runtimeSessionId: "thread-1" },
      },
    });
    expect(requests[2]?.body).toEqual({ limit: 10, workspaceId: "repo" });
  });

  test("keeps the managed caller at its startup workspace for a cross-workspace session list", async () => {
    const baseUrl = "http://127.0.0.1:14327";
    const requests: unknown[] = [];
    const client = new OdtHostBridgeClient(
      { baseUrl },
      {
        fetchImpl: async (_input, init) => {
          requests.push(JSON.parse(String(init?.body)));
          return jsonResponse({ sessions: [], total: 0, nextCursor: null });
        },
      },
    );
    const store = new OdtTaskStore(
      {
        hostUrl: baseUrl,
        workspaceId: "repo",
        resolveCaller: () => ({ runtime: "codex", runtimeSessionId: "thread-1" }),
      },
      { client },
    );
    await store.callSessionTool(
      "odt_list_sessions",
      { workspaceId: "other", limit: 10 },
      undefined,
    );
    expect(requests[0]).toEqual({
      limit: 10,
      workspaceId: "other",
      callerWorkspaceId: "repo",
      caller: { runtime: "codex", runtimeSessionId: "thread-1" },
    });
  });

  test("callBrowserTool rejects a host result that is not browser content", async () => {
    const fetchImpl: typeof fetch = async () =>
      jsonResponse({ content: [{ type: "image", mimeType: "image/gif", dataBase64: "AQID" }] });
    const client = new OdtHostBridgeClient({ baseUrl: "http://127.0.0.1:14327" }, { fetchImpl });

    const result = client.callBrowserTool(
      "odt_browser_screenshot",
      "repo",
      { tabId: "6f1c2a8e-3b4d-4e5f-9a6b-7c8d9e0f1a2b" },
      { runtime: "claude", runtimeSessionId: "claude-1" },
    );

    await expect(result).rejects.toMatchObject({
      code: "ODT_HOST_RESPONSE_INVALID",
      details: { command: "odt_browser_screenshot" },
    });
  });

  test("call validates the private task asset bridge payload before MCP formatting", async () => {
    const assetId = "28cb7c3d-5ec4-47e8-bffe-090223eae3b7";
    const requests: Array<{ url: string; body: McpToolPayload }> = [];
    const fetchImpl: typeof fetch = async (input, init) => {
      const url = String(input);
      requests.push({
        url,
        body: mcpToolPayloadSchema.parse(JSON.parse(String(init?.body ?? "{}"))),
      });
      return jsonResponse({
        assets: [
          {
            assetId,
            mediaType: "image/png",
            byteSize: 3,
            dataBase64: "AQID",
          },
        ],
      });
    };
    const client = new OdtHostBridgeClient({ baseUrl: "http://127.0.0.1:14327" }, { fetchImpl });

    await expect(
      client.call("odt_read_task_assets", "repo", {
        taskId: "task-1",
        assetIds: [assetId],
      }),
    ).resolves.toEqual({
      assets: [
        {
          assetId,
          mediaType: "image/png",
          byteSize: 3,
          dataBase64: "AQID",
        },
      ],
    });
    expect(requests).toEqual([
      {
        url: "http://127.0.0.1:14327/invoke/odt_read_task_assets",
        body: {
          workspaceId: "repo",
          taskId: "task-1",
          assetIds: [assetId],
        },
      },
    ]);
  });

  test("odt_create_task and odt_search_tasks keep the flat public tool payload shape", async () => {
    const requests: Array<{ url: string; body: McpToolPayload }> = [];
    const fetchImpl: typeof fetch = async (input, init) => {
      const url = String(input);
      const body = mcpToolPayloadSchema.parse(JSON.parse(String(init?.body ?? "{}")));
      requests.push({ url, body });

      if (url.endsWith("/invoke/odt_create_task")) {
        return jsonResponse(summaryPayload);
      }

      if (url.endsWith("/invoke/odt_search_tasks")) {
        return jsonResponse({
          results: [summaryPayload],
          limit: 10,
          totalCount: 1,
          hasMore: false,
        });
      }

      throw new Error(`Unexpected URL: ${url}`);
    };

    const client = new OdtHostBridgeClient({ baseUrl: "http://127.0.0.1:14327" }, { fetchImpl });

    await expect(
      client.call("odt_create_task", "repo", {
        title: "Bridge task",
        issueType: "task",
        priority: 2,
        description: "Created through host bridge",
        labels: ["mcp"],
      }),
    ).resolves.toEqual(summaryPayload);

    await expect(
      client.call("odt_search_tasks", "repo", {
        status: "open",
        title: "Bridge",
        tags: ["mcp"],
        limit: 10,
      }),
    ).resolves.toEqual({
      results: [summaryPayload],
      limit: 10,
      totalCount: 1,
      hasMore: false,
    });

    expect(requests).toEqual([
      {
        url: "http://127.0.0.1:14327/invoke/odt_create_task",
        body: {
          workspaceId: "repo",
          title: "Bridge task",
          issueType: "task",
          priority: 2,
          description: "Created through host bridge",
          labels: ["mcp"],
        },
      },
      {
        url: "http://127.0.0.1:14327/invoke/odt_search_tasks",
        body: {
          workspaceId: "repo",
          status: "open",
          title: "Bridge",
          tags: ["mcp"],
          limit: 10,
        },
      },
    ]);
  });
});
