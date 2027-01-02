import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { describe, expect, test } from "bun:test";
import {
  BUILTIN_WORKFLOW_DESIGNER_ROLE_ID,
  ODT_MCP_BRIDGE_VERSION,
  ODT_WORKFLOW_DESIGNER_TOOL_NAMES,
  odtToolErrorPayloadSchema,
} from "@openducktor/contracts";
import { BUILTIN_ROLES, newWorkflowDocument } from "@openducktor/workflows";
import { Effect } from "effect";
import type { JSONType } from "zod";
import { createWorkflowDesignerApprovalLedger } from "../../application/mcp/workflows/designer-approval-ledger";
import { createOdtWorkflowsBridgeService } from "../../application/mcp/workflows/test-support/in-process-workflows-bridge";
import type { OdtWorkflowsLibrary } from "../../application/mcp/workflows/odt-workflows-tool-types";
import { createWorkflowsMcpReadiness } from "../../application/mcp/workflows/workflows-mcp-readiness";
import { createMcpHostBridgeServer } from "./mcp-host-bridge-server";
import { testCallerChain } from "../../test-support/managed-caller-stubs";
import {
  createWorkspaceSettingsService,
  requestJson,
  unexpectedBrowserTool,
  unexpectedSessionTool,
  unexpectedTaskTool,
} from "./test-support/mcp-host-bridge-test-support";

describe("openducktor_workflows bridge routes", () => {
  const designerCaller = { runtime: "codex", runtimeSessionId: "designer-thread" } as const;
  const taskCaller = { runtime: "codex", runtimeSessionId: "task-thread" } as const;
  const unexpectedLibraryCall = () => Effect.die(new Error("unexpected workflow library call"));
  const deleted: string[] = [];
  const workflowLibrary: OdtWorkflowsLibrary = {
    library: unexpectedLibraryCall,
    document: unexpectedLibraryCall,
    documentWithProblems: unexpectedLibraryCall,
    compareDraft: unexpectedLibraryCall,
    roleCatalog: unexpectedLibraryCall,
    documentWithRoles: unexpectedLibraryCall,
    roleImpact: unexpectedLibraryCall,
    create: unexpectedLibraryCall,
    discardDraft: unexpectedLibraryCall,
    publish: unexpectedLibraryCall,
    deleteWorkflow: ({ workflowId }) => Effect.sync(() => void deleted.push(workflowId)),
    setAvailabilityAndDefault: unexpectedLibraryCall,
    // Runs the edit on a new workflow document, as the library does on the stored draft.
    mutateDraft: (workflowId, mutate) => {
      const outcome = mutate({
        document: newWorkflowDocument(workflowId, "Bug fix"),
        latestVersion: null,
        roles: BUILTIN_ROLES,
        otherWorkflows: [],
        takenWorkflowIds: new Set(),
      });
      return outcome.ok
        ? Effect.succeed({
            workflowId,
            summary: outcome.summary,
            problems: [],
            draftUpdatedAtMs: 1,
          })
        : Effect.die(new Error(outcome.message));
    },
    saveRole: unexpectedLibraryCall,
    updateRolePatch: unexpectedLibraryCall,
    deleteRole: unexpectedLibraryCall,
  };
  const workflowsReadiness = createWorkflowsMcpReadiness();
  const workflowsService = createOdtWorkflowsBridgeService({
    workflowLibrary,
    designerApprovals: createWorkflowDesignerApprovalLedger(),
    workflowsReadiness,
    workspaceSettingsService: { listWorkspaces: () => Effect.succeed([]) },
    callerChains: { resolve: ({ caller }) => Effect.succeed(testCallerChain(caller)) },
    savedOwners: {
      resolve: ({ chain: { nativeCaller: caller } }) =>
        "runtimeSessionId" in caller && caller.runtimeSessionId === designerCaller.runtimeSessionId
          ? Effect.succeed({
              kind: "workspace",
              sessionId: "chat-1",
              archived: false,
              roleSnapshotId: BUILTIN_WORKFLOW_DESIGNER_ROLE_ID,
              runtimeKind: "codex",
              runtimeProfileId: "codex",
              externalSessionId: caller.runtimeSessionId,
            })
          : Effect.succeed({
              kind: "task",
              taskId: "task-1",
              role: "build",
              runtimeKind: "codex",
              runtimeProfileId: "codex",
              externalSessionId: taskCaller.runtimeSessionId,
            }),
    },
  });

  const withBridge = async (
    run: (
      post: (command: string, body: JSONType) => ReturnType<typeof requestJson>,
    ) => Promise<void>,
  ) => {
    const tempDir = await mkdtemp(path.join(tmpdir(), "openducktor-workflows-bridge-"));
    const bridge = createMcpHostBridgeServer({
      discoveryPath: path.join(tempDir, "mcp-bridge.json"),
      token: "token-1",
      workspaceSettingsService: createWorkspaceSettingsService(),
      onStatusChanged: () => {},
      workflowsService,
      bridgeService: {
        ready: () => Effect.die(new Error("unexpected ready call")),
        listWorkspaces: () => Effect.die(new Error("unexpected workspaces call")),
        invokeBrowserTool: unexpectedBrowserTool,
        invokeRoutineTool: () => Effect.die(new Error("unexpected Routine tool call")),
        invokeSessionTool: unexpectedSessionTool,
        invoke: unexpectedTaskTool,
      },
    });
    try {
      const connection = await Effect.runPromise(bridge.ensureConnection({ workspaceId: "repo" }));
      await run((command, body) =>
        requestJson(`${connection.hostUrl}/invoke/${command}`, {
          method: "POST",
          headers: { "x-openducktor-app-token": "token-1" },
          body,
        }),
      );
    } finally {
      await Effect.runPromise(bridge.close());
      await rm(tempDir, { recursive: true, force: true });
    }
  };

  test("marks the caller binding as ready only on the workflows connected call", async () => {
    const watch = workflowsReadiness.watch("binding-1");
    const other = workflowsReadiness.watch("binding-2");
    try {
      await withBridge(async (post) => {
        expect(await post("odt_workflows_mcp_ready", {})).toEqual({
          status: 200,
          body: {
            bridgeVersion: ODT_MCP_BRIDGE_VERSION,
            toolNames: [...ODT_WORKFLOW_DESIGNER_TOOL_NAMES],
          },
        });
        expect(await watch.wait(1)).toBe(false);
        expect(
          await post("odt_workflows_mcp_connected", {
            caller: { runtime: "antigravity", callerBindingId: "binding-1" },
          }),
        ).toEqual({ status: 200, body: { ok: true } });
      });
      expect(await watch.wait(1_000)).toBe(true);
      expect(await other.wait(1)).toBe(false);
    } finally {
      watch.release();
      other.release();
    }
  });

  test("routes a Workflow designer tool to the workflows service with its caller", async () => {
    deleted.splice(0);
    await withBridge(async (post) => {
      expect(
        await post("odt_delete_workflow", {
          workflowId: "bug-fix",
          workspaceId: "repo",
          caller: designerCaller,
        }),
      ).toEqual({ status: 200, body: { workflowId: "bug-fix", outcome: "deleted" } });
      expect(deleted).toEqual(["bug-fix"]);
    });
  });

  test("refuses a caller that is not a Workflow designer session", async () => {
    deleted.splice(0);
    await withBridge(async (post) => {
      const response = await post("odt_delete_workflow", {
        workflowId: "bug-fix",
        workspaceId: "repo",
        caller: taskCaller,
      });
      expect(response.status).toBe(400);
      expect(response.body).toMatchObject({
        ok: false,
        error: {
          code: "ODT_HOST_BRIDGE_ERROR",
          message: expect.stringContaining("odt_delete_workflow needs a Workflow designer session"),
        },
      });
      expect(deleted).toEqual([]);
    });
  });

  test("returns bad input as ODT_TOOL_INPUT_INVALID with its issues", async () => {
    await withBridge(async (post) => {
      const response = await post("odt_delete_workflow", { workspaceId: "repo" });
      expect(response.status).toBe(400);
      expect(odtToolErrorPayloadSchema.parse(response.body).error).toMatchObject({
        code: "ODT_TOOL_INPUT_INVALID",
        details: { toolName: "odt_delete_workflow" },
        issues: expect.arrayContaining([
          expect.objectContaining({ path: ["caller"] }),
          expect.objectContaining({ path: ["workflowId"] }),
        ]),
      });
    });
  });

  test("keeps 404 for an unknown command", async () => {
    await withBridge(async (post) => {
      expect(await post("odt_edit_workflow_colors", {})).toMatchObject({
        status: 404,
        body: { error: { message: "Unknown MCP host bridge command: odt_edit_workflow_colors" } },
      });
    });
  });

  test("lets workflow edits send up to 2 MiB while reads keep 1 MiB", async () => {
    await withBridge(async (post) => {
      const template = "A".repeat(1536 * 1024);
      const edit = await post("odt_edit_workflow_prompt", {
        workflowId: "bug-fix",
        operation: "add",
        label: "Nudge",
        template,
        workspaceId: "repo",
        caller: designerCaller,
      });
      expect(edit).toMatchObject({ status: 200, body: { workflowId: "bug-fix" } });
      const read = await post("odt_read_workflow", {
        workflowId: template,
        workspaceId: "repo",
        caller: designerCaller,
      });
      expect(read.body).toMatchObject({
        error: { message: expect.stringContaining("exceeds 1 MiB") },
      });
    });
  });
});
