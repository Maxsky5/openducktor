import { describe, expect, test } from "bun:test";
import type { RepoConfig } from "@openducktor/contracts";
import type { McpToolInvokeInput, OdtRequestCaller } from "@openducktor/contracts/runner-link";
import { Effect } from "effect";
import type { JSONType } from "zod";
import { createSavedOwnerResolver } from "../../../application/agent-sessions/saved-owner-resolver";
import { BrowserServiceError } from "../../../application/browser/browser-service-error";
import { TaskPolicyError } from "../../../domain/task";
import { HostValidationError } from "../../../effect/host-errors";
import type { WorkspaceRuntimeSessionOwner } from "../../../ports/workspace-session-store-port";
import { testCallerChain } from "../../../test-support/managed-caller-stubs";
import { openRunnerCoreLink } from "../../../test-support/runner-core-link";
import { TEST_RUNNER_ID } from "../../../test-support/runner-id";
import { bridgeErrorPayload, errorMessage } from "../../../application/mcp/mcp-host-bridge-errors";
import {
  type CreateMcpServerRequestHandlersInput,
  createMcpServerRequestHandlers,
} from "./mcp-server-requests";

const caller = { runtime: "codex", runtimeSessionId: "thread-1" } as const;

const taskOwner: WorkspaceRuntimeSessionOwner = {
  workspaceId: "repo",
  kind: "task",
  taskId: "task-1",
  role: "build",
  runtimeKind: "codex",
  runtimeProfileId: "codex",
  externalSessionId: "thread-1",
};

const repoConfig = {
  workspaceId: "repo",
  workspaceName: "Repo",
  environment: {},
  checkouts: [{ runnerId: TEST_RUNNER_ID, checkout: { repoPath: "/repo" } }],
  branchPrefix: "odt",
  defaultTargetBranch: { remote: "origin", branch: "main" },
  git: {},
  hooks: { beforeWorktreeRemoval: [] },
  actions: { items: [], defaultActionId: null },
  worktreeCopyPaths: [],
  promptOverrides: {},
  promptAppends: {},
  agentDefaults: {},
  agentStudioState: { openTaskIds: [] },
} satisfies RepoConfig;

const unexpected = () => Effect.die(new Error("Unexpected server tool call."));

/** Opens a real embedded link whose server answers the MCP requests with these services. */
const openLink = async (services: Partial<CreateMcpServerRequestHandlersInput> = {}) => {
  const forwarded: Array<{ toolName: string; body: JSONType; caller: OdtRequestCaller }> = [];
  const handlers = createMcpServerRequestHandlers({
    bridgeService: {
      ready: unexpected,
      listWorkspaces: unexpected,
      invokeForwardedSessionTool: unexpected,
      invokeForwarded: (toolName, body, requestCaller) => {
        forwarded.push({ toolName, body, caller: requestCaller });
        // SAFETY: the link sends the payload as JSON, and the test reads it back as JSON.
        return Effect.succeed({ task: { id: "task-1" } } as never);
      },
    },
    workflowsService: { invokeForwarded: unexpected },
    savedOwners: createSavedOwnerResolver({
      runnerId: TEST_RUNNER_ID,
      workspaceSettings: { getLocalRepoConfig: () => Effect.succeed(repoConfig) },
      workspaceSessions: { listRuntimeOwners: () => Effect.succeed([taskOwner]) },
    }),
    browserOwners: { requireOwner: () => Effect.void },
    ...services,
  });
  const link = await openRunnerCoreLink({}, undefined, handlers);
  return { link, forwarded };
};

describe("mcp.toolInvoke", () => {
  test("only a saved caller can list a different workspace, and the target cannot scope other tools", async () => {
    const body = { workspaceId: "backend" };
    const { link } = await openLink({
      bridgeService: {
        ready: unexpected,
        listWorkspaces: unexpected,
        invokeForwarded: unexpected,
        invokeForwardedSessionTool: (name, request) => {
          expect(name).toBe("odt_list_sessions");
          expect(request).toEqual(body);
          return Effect.succeed({ sessions: [], total: 0, nextCursor: null });
        },
      },
    });
    try {
      const session = {
        toolName: "odt_list_sessions" as const,
        workspaceId: "repo",
        body,
        caller: testCallerChain(caller),
      };
      const request = (input: McpToolInvokeInput) =>
        Effect.runPromise(link.server.request("mcp.toolInvoke", input));
      expect((await request(session)).status).toBe("ok");
      expect((await request({ ...session, caller: null })).status).toBe("error");
      expect(
        (
          await request({
            ...session,
            caller: testCallerChain({ ...caller, runtimeSessionId: "not-saved" }),
          })
        ).status,
      ).toBe("error");
      expect((await request({ ...session, toolName: "odt_apply_workflow_event" })).status).toBe(
        "error",
      );
    } finally {
      link.close();
    }
  });

  test("runs a forwarded tool with the caller of the request", async () => {
    const { link, forwarded } = await openLink();
    try {
      const chain = testCallerChain(caller);
      const result = await Effect.runPromise(
        link.server.request("mcp.toolInvoke", {
          toolName: "odt_set_task_artifact",
          workspaceId: "repo",
          body: { workspaceId: "repo", taskId: "task-1", code: "notes" },
          caller: chain,
        }),
      );
      expect(result).toEqual({ status: "ok", payload: { task: { id: "task-1" } } });
      expect(forwarded).toEqual([
        {
          toolName: "odt_set_task_artifact",
          body: { workspaceId: "repo", taskId: "task-1", code: "notes" },
          caller: chain,
        },
      ]);
    } finally {
      link.close();
    }
  });

  test.each([
    TaskPolicyError.policy("The build role cannot send qa-approved. Use build-completed."),
    new HostValidationError({
      field: "caller",
      message: "The Codex session 'thread-1' belongs to an archived Workspace Session.",
      details: { operation: "managedCaller.resolve", ...caller },
    }),
  ])("answers a tool failure with the payload of the bridge", async (failure) => {
    const { link } = await openLink({
      bridgeService: {
        ready: unexpected,
        listWorkspaces: unexpected,
        invokeForwardedSessionTool: unexpected,
        invokeForwarded: () => Effect.fail(failure),
      },
    });
    try {
      const result = await Effect.runPromise(
        link.server.request("mcp.toolInvoke", {
          toolName: "odt_apply_workflow_event",
          workspaceId: "repo",
          body: { workspaceId: "repo", taskId: "task-1", eventId: "qa-approved" },
          caller: testCallerChain(caller),
        }),
      );
      expect(result).toEqual({
        status: "error",
        payload: bridgeErrorPayload(failure, errorMessage(failure)),
      });
    } finally {
      link.close();
    }
  });

  test("refuses a caller for a tool that takes none", async () => {
    const { link, forwarded } = await openLink();
    try {
      const result = await Effect.runPromise(
        link.server.request("mcp.toolInvoke", {
          toolName: "odt_read_task",
          workspaceId: "repo",
          body: { workspaceId: "repo", taskId: "task-1" },
          caller: testCallerChain(caller),
        }),
      );
      expect(result).toMatchObject({
        status: "error",
        payload: { ok: false, error: { message: expect.stringContaining("takes no caller") } },
      });
      expect(forwarded).toEqual([]);
    } finally {
      link.close();
    }
  });
});

describe("owner.read", () => {
  test("reads the saved owner of a caller chain without its workspace", async () => {
    const { link } = await openLink();
    try {
      const { workspaceId: _workspaceId, ...owner } = taskOwner;
      await expect(
        Effect.runPromise(
          link.server.request("owner.read", {
            subject: "caller",
            workspaceId: "repo",
            caller: testCallerChain(caller),
          }),
        ),
      ).resolves.toEqual({ owner });
    } finally {
      link.close();
    }
  });

  test("checks a browser tab owner and keeps its browser failure", async () => {
    const failure = new BrowserServiceError({
      code: "browser_owner_unavailable",
      operation: "browser.open",
      message: "This Workspace Session is archived. Restore it before you open browser tabs.",
    });
    const owners: unknown[] = [];
    const { link } = await openLink({
      browserOwners: {
        requireOwner: (owner, operation) => {
          owners.push({ owner, operation });
          return owner.kind === "task" ? Effect.void : Effect.fail(failure);
        },
      },
    });
    try {
      const task = { kind: "task", workspaceId: "repo", taskId: "task-1" } as const;
      await expect(
        Effect.runPromise(
          link.server.request("owner.read", {
            subject: "tab_owner",
            owner: task,
            operation: "browser.open",
          }),
        ),
      ).resolves.toEqual({ owner: null });
      const error = await Effect.runPromise(
        Effect.flip(
          link.server.request("owner.read", {
            subject: "tab_owner",
            owner: { kind: "workspace_session", workspaceId: "repo", sessionId: "chat-1" },
            operation: "browser.open",
          }),
        ),
      );
      expect(error).toBeInstanceOf(BrowserServiceError);
      expect(error).toMatchObject({ code: "browser_owner_unavailable", message: failure.message });
      expect(owners).toHaveLength(2);
    } finally {
      link.close();
    }
  });
});
