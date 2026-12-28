import { describe, expect, test } from "bun:test";
import {
  connectClient,
  expectToolError,
  readToolInputProperties,
  startMockBridge,
  startupRequestsInOrder,
  taskReadPayload,
  taskSummaryPayload,
  useMcpServerTestLifecycle,
} from "./test-support/mcp-server-harness";

useMcpServerTestLifecycle();

describe("MCP server tool results", () => {
  test("managed MCP hides workspaceId and rejects it before calling the host", async () => {
    const bridge = await startMockBridge();
    const client = await connectClient(bridge.url, {
      workspaceId: "repo",
      forbidWorkspaceIdInput: true,
    });

    const listing = await client.listTools();
    const read = listing.tools.find(({ name }) => name === "odt_read_task");
    expect(read?.inputSchema.required).toEqual(["taskId"]);
    expect(readToolInputProperties(listing, "odt_read_task")).not.toHaveProperty("workspaceId");
    expect(readToolInputProperties(listing, "odt_set_task_artifact")).not.toHaveProperty(
      "workspaceId",
    );
    expect(readToolInputProperties(listing, "odt_list_workspaces")).not.toHaveProperty(
      "workspaceId",
    );
    expect(readToolInputProperties(listing, "odt_read_task_assets")).not.toHaveProperty(
      "workspaceId",
    );

    const result = await client.callTool({
      name: "odt_read_task",
      arguments: {
        workspaceId: "tool-repo",
        taskId: "task-1",
      },
    });
    const error = expectToolError(result);

    expect(error.code).toBe("ODT_WORKSPACE_SCOPE_VIOLATION");
    expect(error.message).toContain("Invalid arguments for tool odt_read_task");
    expect(error.message).toContain("workspaceId");
    expect(error.issues).toEqual([
      {
        path: ["workspaceId"],
        code: "forbidden_workspace_id",
        message: "workspaceId is fixed by the startup workspace and is not allowed in tool input.",
      },
    ]);
    expect(error.details).toEqual({ toolName: "odt_read_task" });
    expect(startupRequestsInOrder(bridge.requests)).toEqual([
      { url: "/invoke/odt_mcp_ready", body: {} },
      { url: "/invoke/odt_list_workspaces", body: {} },
    ]);
  });

  test("workspaceId-forbidden mode executes against the startup workspace", async () => {
    const bridge = await startMockBridge();
    const client = await connectClient(bridge.url, {
      workspaceId: "repo",
      forbidWorkspaceIdInput: true,
    });

    const result = await client.callTool({
      name: "odt_read_task",
      arguments: { taskId: " task-1 " },
    });

    expect(result.isError).not.toBe(true);
    expect(result.structuredContent).toEqual(taskReadPayload);
    expect(bridge.requests).toContainEqual({
      url: "/invoke/odt_read_task",
      body: { workspaceId: "repo", taskId: "task-1" },
    });
  });

  test("host bridge business errors keep their error code", async () => {
    const bridge = await startMockBridge();
    const client = await connectClient(bridge.url, { workspaceId: "repo" });

    const result = await client.callTool({
      name: "odt_apply_workflow_event",
      arguments: {
        taskId: "task-1",
        eventId: "build-blocked",
        note: "needs a product decision",
      },
    });
    const error = expectToolError(result);

    expect(error.code).toBe("TASK_TRANSITION_NOT_ALLOWED");
    expect(error.message).toBe("Transition not allowed for task-1 (bug): closed -> blocked");
    expect(error.details).toBeUndefined();
  });

  test("odt_create_task sends the create input to the host bridge", async () => {
    const bridge = await startMockBridge();
    const client = await connectClient(bridge.url, { workspaceId: "repo" });

    const result = await client.callTool({
      name: "odt_create_task",
      arguments: {
        title: "Follow-up",
        issueType: "task",
        priority: 2,
      },
    });

    expect(result.isError).not.toBe(true);
    expect(result.structuredContent).toEqual(taskSummaryPayload);
    expect(bridge.requests).toContainEqual({
      url: "/invoke/odt_create_task",
      body: {
        workspaceId: "repo",
        title: "Follow-up",
        issueType: "task",
        priority: 2,
      },
    });
  });

  test("odt_update_task sends only the present patch fields to the host bridge", async () => {
    const bridge = await startMockBridge();
    const client = await connectClient(bridge.url, { workspaceId: "repo" });

    const result = await client.callTool({
      name: "odt_update_task",
      arguments: {
        taskId: "task-1",
        priority: 0,
        labels: [],
      },
    });

    expect(result.isError).not.toBe(true);
    expect(result.structuredContent).toEqual(taskSummaryPayload);
    expect(bridge.requests).toContainEqual({
      url: "/invoke/odt_update_task",
      body: {
        workspaceId: "repo",
        taskId: "task-1",
        priority: 0,
        labels: [],
      },
    });
  });

  test("odt_update_task rejects unknown fields before reaching the host", async () => {
    const bridge = await startMockBridge();
    const client = await connectClient(bridge.url, { workspaceId: "repo" });

    const result = await client.callTool({
      name: "odt_update_task",
      arguments: {
        taskId: "task-1",
        status: "closed",
      },
    });

    expect(result.isError).toBe(true);
    const textBlock = result.content.find((block) => block.type === "text");
    if (!textBlock || textBlock.type !== "text") {
      throw new Error("Expected an MCP text error result.");
    }
    expect(textBlock.text).toContain("status");
    expect(bridge.requests).not.toContainEqual(
      expect.objectContaining({ url: "/invoke/odt_update_task" }),
    );
  });

  test("host response schema failures return content tool errors", async () => {
    const bridge = await startMockBridge();
    const client = await connectClient(bridge.url, { workspaceId: "repo" });

    const result = await client.callTool({
      name: "odt_read_task",
      arguments: {
        taskId: "bad-response",
      },
    });
    const error = expectToolError(result);

    expect(error.code).toBe("ODT_HOST_RESPONSE_INVALID");
    expect(error.message).toContain("Invalid response from host odt_read_task");
    expect(error.details).toEqual({ command: "odt_read_task" });
    expect(JSON.stringify(error.issues)).toContain("title");
  });

  test("lists the active workflow states and compact tool schemas for external clients", async () => {
    const activeStatuses = ["todo", "doing"];
    const bridge = await startMockBridge({ activeStatuses });
    const client = await connectClient(bridge.url);

    const listing = await client.listTools();
    const create = readToolInputProperties(listing, "odt_create_task");
    const search = readToolInputProperties(listing, "odt_search_tasks");
    const createTool = listing.tools.find(({ name }) => name === "odt_create_task");
    const assets = listing.tools.find(({ name }) => name === "odt_read_task_assets");
    const read = listing.tools.find(({ name }) => name === "odt_read_task");

    expect(create.issueType).toMatchObject({ enum: ["task", "feature", "bug"] });
    expect(create).not.toHaveProperty("status");
    expect(search.status).toMatchObject({ type: "string", enum: activeStatuses });
    expect(readToolInputProperties(listing, "odt_read_task")).toHaveProperty("workspaceId");
    expect(createTool?.outputSchema?.properties?.task).not.toHaveProperty("properties.description");
    expect(read?.outputSchema).toBeDefined();
    expect(read?.outputSchema).not.toHaveProperty("$schema");
    expect(read?.outputSchema?.properties?.task).toHaveProperty("properties.description");
    expect(assets?.inputSchema.required).toEqual(expect.arrayContaining(["taskId", "assetIds"]));
    expect(readToolInputProperties(listing, "odt_read_task_assets").assetIds).toEqual({
      minItems: 1,
      type: "array",
      items: { type: "string", format: "uuid" },
    });
    expect(readToolInputProperties(listing, "odt_set_pull_request").number).toEqual({
      type: "integer",
      exclusiveMinimum: 0,
    });
  });

  test("advertises only allowed tools and uses their canonical names as approval titles", async () => {
    const bridge = await startMockBridge();
    process.env.ODT_ALLOWED_TOOLS = "odt_read_task,odt_set_task_artifact,odt_apply_workflow_event";
    const client = await connectClient(bridge.url, { workspaceId: "repo" });

    const tools = await client.listTools();

    expect(tools.tools.map(({ name, title }) => ({ name, title }))).toEqual([
      { name: "odt_read_task", title: "odt_read_task" },
      { name: "odt_set_task_artifact", title: "odt_set_task_artifact" },
      { name: "odt_apply_workflow_event", title: "odt_apply_workflow_event" },
    ]);
  });

  test("odt_list_workspaces keeps structuredContent for workspace discovery payloads", async () => {
    const bridge = await startMockBridge();
    const client = await connectClient(bridge.url);

    const result = await client.callTool({ name: "odt_list_workspaces", arguments: {} });

    expect(result.structuredContent).toEqual({
      workspaces: [
        {
          workspaceId: "repo",
          name: "Repo",
        },
      ],
    });
    expect(JSON.parse(result.content[0]?.text ?? "null")).toEqual({
      workspaces: [
        {
          workspaceId: "repo",
          name: "Repo",
        },
      ],
    });
    expect(startupRequestsInOrder(bridge.requests)).toEqual([
      { url: "/invoke/odt_mcp_ready", body: {} },
      { url: "/invoke/odt_list_workspaces", body: {} },
    ]);
  });

  test("workspace-scoped object results keep structuredContent and preserve tool input workspaceId", async () => {
    const bridge = await startMockBridge();
    const client = await connectClient(bridge.url);

    const result = await client.callTool({
      name: "odt_read_task",
      arguments: {
        workspaceId: "repo",
        taskId: "task-1",
      },
    });

    expect(result.structuredContent).toEqual(taskReadPayload);
    expect(JSON.parse(result.content[0]?.text ?? "null")).toEqual(taskReadPayload);
    expect(bridge.requests).toEqual([
      { url: "/invoke/odt_mcp_ready", body: {} },
      {
        url: "/invoke/odt_read_task",
        body: {
          workspaceId: "repo",
          taskId: "task-1",
        },
      },
    ]);
  });

  test("odt_read_task_assets returns native image blocks without structured output", async () => {
    const bridge = await startMockBridge();
    const client = await connectClient(bridge.url, { workspaceId: "repo" });
    const assetIds = [
      "28cb7c3d-5ec4-47e8-bffe-090223eae3b7",
      "96d20c03-a470-47f6-9472-1a1d34cd23df",
    ];

    const tools = await client.listTools();
    const assetTool = tools.tools.find((tool) => tool.name === "odt_read_task_assets");
    expect(assetTool).toBeTruthy();
    expect(assetTool).not.toHaveProperty("outputSchema");

    const result = await client.callTool({
      name: "odt_read_task_assets",
      arguments: { taskId: "task-1", assetIds },
    });

    expect(result.structuredContent).toBeUndefined();
    expect(result.content).toEqual([
      {
        type: "text",
        text: "Task description asset 28cb7c3d-5ec4-47e8-bffe-090223eae3b7 (image/png, 3 bytes)",
      },
      { type: "image", data: "AQID", mimeType: "image/png" },
      {
        type: "text",
        text: "Task description asset 96d20c03-a470-47f6-9472-1a1d34cd23df (image/webp, 2 bytes)",
      },
      { type: "image", data: "BAU=", mimeType: "image/webp" },
    ]);
    expect(startupRequestsInOrder(bridge.requests)).toEqual([
      { url: "/invoke/odt_mcp_ready", body: {} },
      { url: "/invoke/odt_list_workspaces", body: {} },
      {
        url: "/invoke/odt_read_task_assets",
        body: { workspaceId: "repo", taskId: "task-1", assetIds },
      },
    ]);
  });

  test("advertises and honors a tool workspace override when a startup workspace exists", async () => {
    const bridge = await startMockBridge();
    const client = await connectClient(bridge.url, { workspaceId: "repo" });

    const listing = await client.listTools();
    expect(readToolInputProperties(listing, "odt_read_task")).toHaveProperty("workspaceId");

    const result = await client.callTool({
      name: "odt_read_task",
      arguments: {
        workspaceId: "tool-repo",
        taskId: "task-1",
      },
    });

    expect(result.structuredContent).toEqual(taskReadPayload);
    expect(startupRequestsInOrder(bridge.requests)).toEqual([
      { url: "/invoke/odt_mcp_ready", body: {} },
      { url: "/invoke/odt_list_workspaces", body: {} },
      {
        url: "/invoke/odt_read_task",
        body: {
          workspaceId: "tool-repo",
          taskId: "task-1",
        },
      },
    ]);
  });
});
