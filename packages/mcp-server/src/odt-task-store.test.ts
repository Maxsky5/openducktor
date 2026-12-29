import { describe, expect, test } from "bun:test";
import { ODT_MCP_BRIDGE_VERSION } from "@openducktor/contracts";
import type { OdtHostBridgeClientPort } from "./host-bridge-client";
import { OdtTaskStore } from "./odt-task-store";
import { taskSummaryPayload } from "./test-support/mcp-server-harness";

const TEST_ACTIVE_STATUSES = ["open", "in_progress", "blocked"];

describe("OdtTaskStore", () => {
  const workspacesPayload = { workspaces: [] };

  test("fails before delegation when no workspace can be resolved", async () => {
    const client: OdtHostBridgeClientPort = {
      ready: async () => ({
        bridgeVersion: ODT_MCP_BRIDGE_VERSION,
        toolNames: [],
        activeStatuses: TEST_ACTIVE_STATUSES,
      }),
      listWorkspaces: async () => workspacesPayload,
      call: async () => taskSummaryPayload,
    };

    const store = new OdtTaskStore({ hostUrl: "http://127.0.0.1:14327" }, { client });

    await expect(store.callWorkspaceTask("odt_search_tasks", { status: "open" })).rejects.toThrow(
      "Missing workspaceId for workspace-scoped tool 'odt_search_tasks'",
    );
  });

  test("sends a workflow event with the native caller of a managed session", async () => {
    const calls: unknown[] = [];
    const client: OdtHostBridgeClientPort = {
      ready: async () => ({
        bridgeVersion: ODT_MCP_BRIDGE_VERSION,
        toolNames: [],
        activeStatuses: TEST_ACTIVE_STATUSES,
      }),
      listWorkspaces: async () => workspacesPayload,
      call: async (toolName, workspaceId, input, caller) => {
        calls.push({ toolName, workspaceId, input, caller });
        return { task: taskSummaryPayload.task, eventId: "build-completed" };
      },
    };
    const managed = new OdtTaskStore(
      {
        workspaceId: "repo",
        hostUrl: "http://127.0.0.1:14327",
        resolveCaller: (meta) => ({ runtime: "codex", runtimeSessionId: String(meta?.threadId) }),
      },
      { client },
    );
    const external = new OdtTaskStore(
      { workspaceId: "repo", hostUrl: "http://127.0.0.1:14327" },
      { client },
    );
    const input = { taskId: "task-1", eventId: "build-completed" };

    await managed.callWithCaller("odt_apply_workflow_event", input, { threadId: "thread-1" });
    await external.callWithCaller("odt_apply_workflow_event", input, undefined);

    expect(calls).toEqual([
      {
        toolName: "odt_apply_workflow_event",
        workspaceId: "repo",
        input,
        caller: { runtime: "codex", runtimeSessionId: "thread-1" },
      },
      { toolName: "odt_apply_workflow_event", workspaceId: "repo", input, caller: undefined },
    ]);
  });

  test("encodes artifact text once, refuses content that the encoding changes, and sends a rename without content", async () => {
    const calls: unknown[] = [];
    const client: OdtHostBridgeClientPort = {
      ready: async () => ({
        bridgeVersion: ODT_MCP_BRIDGE_VERSION,
        toolNames: [],
        activeStatuses: TEST_ACTIVE_STATUSES,
      }),
      listWorkspaces: async () => workspacesPayload,
      call: async (_toolName, _workspaceId, input) => {
        calls.push(input);
        return {
          artifact: {
            taskId: "task-1",
            code: "notes",
            name: "Notes",
            classification: "free",
            revision: 1,
            updatedAt: null,
            fileName: "notes.txt",
            mediaType: "text/plain",
            byteSize: 8,
          },
        };
      },
    };
    const store = new OdtTaskStore(
      { workspaceId: "repo", hostUrl: "http://127.0.0.1:14327" },
      { client },
    );
    const input = {
      taskId: "task-1",
      code: "notes",
      name: "Notes",
      fileName: "notes.txt",
      mediaType: "text/plain",
    };
    await store.setTaskArtifact({
      ...input,
      content: "\ufeffé\r\n\u0000",
    });
    expect(calls).toEqual([{ ...input, dataBase64: "77u/w6kNCgA=" }]);
    await expect(store.setTaskArtifact({ ...input, content: "\ud800" })).rejects.toThrow(
      "unpaired Unicode surrogate",
    );
    await expect(store.setTaskArtifact({ ...input, dataBase64: "AQJ=" })).rejects.toThrow(
      "canonical base64",
    );
    expect(calls).toHaveLength(1);
    await store.setTaskArtifact({ taskId: "task-1", code: "notes", name: "Renamed" });
    expect(calls[1]).toEqual({ taskId: "task-1", code: "notes", name: "Renamed" });
  });
});
