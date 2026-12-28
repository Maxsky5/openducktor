import { describe, expect, test } from "bun:test";
import { setImmediate } from "node:timers/promises";
import type { PermissionRule } from "@opencode/client";
import {
  type AgentSessionScope,
  BUILTIN_WORKFLOW_DESIGNER_ROLE_ID,
  ODT_WORKFLOW_DESIGNER_TOOL_NAMES,
  OPENCODE_RUNTIME_DESCRIPTOR,
  isOdtWorkflowDesignerApprovalToolName,
  ODT_WORKFLOWS_MCP_SERVER_NAME,
  toOpencodeOdtToolIds,
} from "@openducktor/contracts";
import { OpenCodeOperationError } from "./opencode-client";
import { OPENCODE_WORKFLOW_DESIGNER_MINIMUM_VERSION } from "./opencode-mcp-bridge";
import { compilePermissionRule, forkNativePermissions } from "./opencode-permissions";
import { projectApproval } from "./opencode-pending";
import { resolveOpencodeSessionPolicy } from "./opencode-session-policy";
import {
  createController,
  noContent,
  ref,
  response,
  session,
  testWorkflowRolePolicy,
} from "./opencode-v2.test-support";
import { prepareFixture } from "./opencode-v2-live.test-support";
import { z } from "zod";

const mcpConfigSchema = z.object({ headers: z.record(z.string(), z.string()) });

const designerScope: AgentSessionScope = {
  kind: "repository",
  workspaceId: "repo",
  builtinRole: BUILTIN_WORKFLOW_DESIGNER_ROLE_ID,
};
const designer = {
  ...ref,
  runtimePolicy: { kind: "opencode" as const },
  sessionScope: designerScope,
};
const nonDesignerScopes: AgentSessionScope[] = [
  { kind: "repository", workspaceId: "repo" },
  { kind: "workflow", workspaceId: "repo", taskId: "task-1", role: "build" },
];

const sessionRules = (scope: AgentSessionScope): PermissionRule[] =>
  resolveOpencodeSessionPolicy(
    { sessionScope: scope },
    ref.externalSessionId,
    OPENCODE_RUNTIME_DESCRIPTOR,
    "test the session policy",
    testWorkflowRolePolicy,
  ).permission.map(compilePermissionRule);

/** OpenCode uses the last matching rule (`packages/core/src/permission/policy.ts`). */
const effectOf = (rules: PermissionRule[], action: string) =>
  rules.findLast((rule) =>
    new RegExp(`^${rule.action.replace(/[.+^${}()|[\]\\]/g, "\\$&").replace(/\*/g, ".*")}$`).test(
      action,
    ),
  )?.effect ?? "ask";

/** A user rule before the session controls that tries to allow every workflows tool. */
const userAllow: PermissionRule = {
  action: "openducktor_workflows_*",
  resource: "*",
  effect: "allow",
};

const toolIds = (tool: (typeof ODT_WORKFLOW_DESIGNER_TOOL_NAMES)[number]) => [
  tool,
  ...toOpencodeOdtToolIds(ODT_WORKFLOWS_MCP_SERVER_NAME, tool),
];

describe("OpenCode Workflow designer sessions", () => {
  test("deny every workflows tool in task and other workspace sessions, after user rules", () => {
    for (const scope of nonDesignerScopes) {
      const rules = [userAllow, ...sessionRules(scope)];
      for (const tool of ODT_WORKFLOW_DESIGNER_TOOL_NAMES)
        for (const id of toolIds(tool)) expect([id, effectOf(rules, id)]).toEqual([id, "deny"]);
      expect(effectOf(rules, "openducktor_workflows_odt_future_tool")).toBe("deny");
    }
  });

  test("allow the safe tools and ask for the approval tools in a designer session", () => {
    const rules = [
      { action: "openducktor_workflows_odt_publish_workflow", resource: "*", effect: "allow" },
      userAllow,
      ...sessionRules(designerScope),
    ];
    for (const tool of ODT_WORKFLOW_DESIGNER_TOOL_NAMES) {
      const expected = isOdtWorkflowDesignerApprovalToolName(tool) ? "ask" : "allow";
      for (const id of toolIds(tool)) expect([id, effectOf(rules, id)]).toEqual([id, expected]);
    }
    expect(effectOf(rules, "openducktor_workflows_odt_future_tool")).toBe("deny");
    expect(effectOf(rules, "openducktor_odt_read_task")).toBe("allow");
  });

  test("write current instructions and replace designer controls on each reattach", async () => {
    const native: PermissionRule = { action: "read", resource: "notes/**", effect: "ask" };
    const detail = session({ permissions: [native], metadata: {} });
    const instructions: unknown[] = [];
    const { controller } = createController(({ url, method, body }) => {
      if (url.pathname.endsWith("/migration/v1")) return Response.json({ status: "completed" });
      if (method === "PUT") {
        expect(url.pathname).toEndWith("/instructions/entries/openducktor.workflow");
        instructions.push(body.value);
        return noContent();
      }
      if (method === "PATCH") {
        Object.assign(detail, body);
        return noContent();
      }
      return response(detail);
    });
    const controls = sessionRules(designerScope);
    await controller.bind({ ...designer, systemPrompt: "Designer prompt, version 1." });
    await controller.bind({ ...designer, systemPrompt: "Designer prompt, version 2." });
    expect(instructions).toEqual(["Designer prompt, version 1.", "Designer prompt, version 2."]);
    expect(detail.permissions).toEqual([native, ...controls]);
    expect(detail.metadata?.["openducktor.permissions"]).toMatchObject({
      spans: [{ layer: "mandatory", context: BUILTIN_WORKFLOW_DESIGNER_ROLE_ID, start: 1 }],
    });
  });

  test("block a fork that keeps workflows tool rules of unknown origin", () => {
    const unowned = session({ permissions: [userAllow] });
    expect(() => forkNativePermissions(unowned, ref)).toThrow("Cannot prove");
    const outside = session({
      permissions: [userAllow],
      metadata: { "openducktor.permissions": { version: 1, legacyAmbiguous: false, spans: [] } },
    });
    expect(() => forkNativePermissions(outside, ref)).toThrow("unknown origin");
  });

  test("offer only one-time approval for an approval tool and show its arguments", () => {
    const approval = projectApproval(
      {
        id: "permission_publish",
        sessionID: ref.externalSessionId,
        action: "openducktor_workflows_odt_publish_workflow",
        resources: ["*"],
        save: ["*"],
        metadata: { input: { workflowId: "bug-fix" } },
      },
      "/repo",
    );
    expect(approval.supportedReplyOutcomes).toEqual(["approve_once", "reject"]);
    expect(approval.persistentGrant).toBeUndefined();
    expect(approval.tool).toEqual({
      name: "openducktor_workflows_odt_publish_workflow",
      input: { workflowId: "bug-fix" },
    });
  });

  /** A runtime whose OpenCode server has `version`. The default fixture server is 2.0.24. */
  const versionFixture = (
    version: string,
    override?: Parameters<typeof prepareFixture>[0],
    resolveMcpServerConfig?: Parameters<typeof prepareFixture>[1],
  ) =>
    prepareFixture(
      (request) =>
        request.url.pathname === "/api/info"
          ? Response.json({ version, pid: 42, urls: [], paths: { tmp: "/tmp" } })
          : override?.(request),
      resolveMcpServerConfig,
    );
  const designerFixture = (
    override?: Parameters<typeof prepareFixture>[0],
    resolveMcpServerConfig?: Parameters<typeof prepareFixture>[1],
  ) => versionFixture(OPENCODE_WORKFLOW_DESIGNER_MINIMUM_VERSION, override, resolveMcpServerConfig);

  const mcpAdds = (requests: ReturnType<typeof prepareFixture>["requests"]) =>
    requests
      .filter(({ url }) => url.pathname.startsWith("/api/experimental/mcp/"))
      .map(({ url, body }) => ({
        server: url.pathname.slice("/api/experimental/mcp/".length),
        directory: url.searchParams.get("location[directory]"),
        headers: mcpConfigSchema.parse(body.config).headers,
      }));

  test("install the workflows server only for a designer session, after the main server", async () => {
    // A session that is not a Workflow designer session keeps working on an older OpenCode 2.
    const plain = versionFixture("2.0.24");
    const plainRuntime = await plain.prepare();
    try {
      await plainRuntime.connection.resumeSession({
        ...designer,
        sessionScope: { kind: "repository", workspaceId: "repo" },
      });
      expect(mcpAdds(plain.requests).map((add) => add.server)).toEqual(["openducktor"]);
    } finally {
      await plainRuntime.release();
    }
    const fixture = designerFixture(undefined, async () => ({
      environment: {
        ODT_WORKSPACE_ID: "workspace-1",
        ODT_HOST_URL: "http://127.0.0.1:4100",
        ODT_HOST_TOKEN: "token-1",
        ODT_ALLOWED_TOOLS: "odt_read_task",
      },
    }));
    const runtime = await fixture.prepare();
    try {
      await runtime.connection.resumeSession(designer);
      // The workflows server comes from the one managed server, without its tool list.
      expect(mcpAdds(fixture.requests)).toEqual([
        {
          server: "openducktor",
          directory: "/repo",
          headers: {
            "x-openducktor-app-token": "token-1",
            "x-odt-workspace-id": "workspace-1",
            "x-odt-allowed-tools": "odt_read_task",
          },
        },
        {
          server: "openducktor_workflows",
          directory: "/repo",
          headers: {
            "x-openducktor-app-token": "token-1",
            "x-odt-workspace-id": "workspace-1",
            "x-odt-mcp-server-mode": "workflows",
          },
        },
      ]);
    } finally {
      await runtime.release();
    }
  });

  test.each([
    {
      label: "a user server with the same name",
      listed: { name: "openducktor_workflows", status: { status: "connected" } },
      message:
        "The native configuration already contains an MCP server named 'openducktor_workflows'.",
    },
    {
      label: "a failed connection",
      listed: null,
      message: "fetch failed",
    },
  ])("fail designer attachment for $label", async ({ listed, message }) => {
    const servers = new Map<string, unknown>();
    if (listed) servers.set(listed.name, listed.status);
    const fixture = designerFixture(({ url }) => {
      if (url.pathname === "/api/mcp")
        return Response.json({
          location: { directory: ref.workingDirectory },
          data: [...servers].map(([name, status]) => ({ name, status })),
        });
      const added = url.pathname.startsWith("/api/experimental/mcp/")
        ? url.pathname.slice("/api/experimental/mcp/".length)
        : null;
      if (added) {
        servers.set(
          added,
          added === "openducktor"
            ? { status: "connected" }
            : { status: "failed", error: "fetch failed" },
        );
        return noContent();
      }
      return undefined;
    });
    const runtime = await fixture.prepare();
    try {
      const failure = await runtime.connection.resumeSession(designer).catch((cause) => cause);
      if (!(failure instanceof OpenCodeOperationError))
        throw new Error("Expected an attach failure");
      expect(failure.failure.runtimeOperationFailure).toMatchObject({
        code: "policy_failed",
        nativeReason: message,
      });
    } finally {
      await runtime.release();
    }
  });

  test("refuse a designer session on an OpenCode server without MCP call arguments in approvals", async () => {
    const fixture = versionFixture("2.0.29");
    const runtime = await fixture.prepare();
    try {
      const failure = await runtime.connection.resumeSession(designer).catch((cause) => cause);
      if (!(failure instanceof OpenCodeOperationError))
        throw new Error("Expected an attach failure");
      expect(failure.failure.runtimeOperationFailure).toMatchObject({
        code: "unsupported_operation",
        nativeReason:
          "Workflow designer sessions need OpenCode 2.0.30 or later. The connected OpenCode server is version 2.0.29.",
        nextAction:
          "Update OpenCode to 2.0.30 or later, restart the runtime, then open the Workflow designer session again.",
      });
      expect(mcpAdds(fixture.requests)).toEqual([]);
    } finally {
      await runtime.release();
    }
  });

  test("install the workflows server again after OpenCode shuts down the location", async () => {
    const servers = new Set<string>();
    const fixture = designerFixture(({ url, body }) => {
      if (url.pathname === "/api/mcp")
        return Response.json({
          location: { directory: ref.workingDirectory },
          data: [...servers].map((name) => ({ name, status: { status: "connected" } })),
        });
      if (url.pathname.startsWith("/api/experimental/mcp/")) {
        servers.add(url.pathname.slice("/api/experimental/mcp/".length));
        return noContent();
      }
      if (url.pathname.endsWith("/prompt"))
        return response({
          id: "msg_prompt",
          sessionID: ref.externalSessionId,
          type: "user",
          payload: { text: body.text },
          delivery: "queue",
          time: { created: 10 },
        });
      return undefined;
    });
    const runtime = await fixture.prepare();
    try {
      await runtime.connection.resumeSession(designer);
      servers.clear();
      fixture.channel.push({
        id: "evt_shutdown",
        created: 1,
        type: "location.shutdown",
        location: { directory: ref.workingDirectory },
        data: {},
      });
      await setImmediate();
      await runtime.connection.sendUserMessage({
        ...designer,
        delivery: "new_turn",
        parts: [{ kind: "text", text: "Publish the draft" }],
      });
      expect(mcpAdds(fixture.requests).map((add) => add.server)).toEqual([
        "openducktor",
        "openducktor_workflows",
        "openducktor",
        "openducktor_workflows",
      ]);
    } finally {
      await runtime.release();
    }
  });
});
