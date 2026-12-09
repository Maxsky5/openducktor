import { describe, expect, test } from "bun:test";
import type { McpStatus, SessionInfo } from "@opencode/client";
import { z } from "zod";
import {
  createOpenCodeMcpActivations,
  type OpenCodeMcpActivationClient,
} from "./opencode-mcp-activations";
import {
  computeOpenCodeSessionMcpDenyRules,
  findOpenCodeMcpNamespaceConflict,
  isOpenCodeMcpHiddenByPermissions,
} from "./opencode-permissions";
import { prepareFixture } from "./opencode-v2-live.test-support";
import { type NativeRequest, ref, response, session } from "./opencode-v2.test-support";

describe("OpenCode session MCP permission rules", () => {
  test("computes per-session deny rules with sibling isolation and skips openducktor", () => {
    expect(
      computeOpenCodeSessionMcpDenyRules(
        ["linear", "sentry"],
        [
          { name: "github", enabled: false },
          { name: "linear", enabled: true },
          { name: "openducktor", enabled: false },
        ],
      ),
    ).toEqual([
      { permission: "github_*", pattern: "*", action: "deny" },
      { permission: "sentry_*", pattern: "*", action: "deny" },
    ]);
  });

  test("detects namespace collisions without flagging non-overlapping servers", () => {
    const all = ["github", "github_enterprise", "sentry"];
    expect(findOpenCodeMcpNamespaceConflict("github", all)).toBe("github_enterprise");
    expect(findOpenCodeMcpNamespaceConflict("github_enterprise", all)).toBeNull();
    expect(findOpenCodeMcpNamespaceConflict("sentry", all)).toBeNull();
  });

  test("detects servers hidden by <name>_* deny rules using last-match-wins evaluation", () => {
    const permissions = [
      { action: "github_*", resource: "*", effect: "deny" as const },
      { action: "github_enterprise_*", resource: "*", effect: "allow" as const },
      { action: "linear_*", resource: "*", effect: "allow" as const },
    ];
    expect(isOpenCodeMcpHiddenByPermissions("github", permissions)).toBe(true);
    expect(isOpenCodeMcpHiddenByPermissions("github2", permissions)).toBe(false);
    expect(isOpenCodeMcpHiddenByPermissions("github_enterprise", permissions)).toBe(false);
    expect(isOpenCodeMcpHiddenByPermissions("linear", permissions)).toBe(false);
  });
});

describe("createOpenCodeMcpActivations", () => {
  const createStubClient = (options?: {
    servers?: string[];
    failConnect?: Set<string>;
    failDisconnect?: Set<string>;
    statusAfterConnect?: McpStatus;
  }) => {
    const connects: string[] = [];
    const disconnects: string[] = [];
    const statusMap: Record<string, McpStatus> = Object.fromEntries(
      (options?.servers ?? ["linear", "healthy", "broken"]).map((name) => [
        name,
        { status: "disabled" } satisfies McpStatus,
      ]),
    );
    const client: OpenCodeMcpActivationClient = {
      mcp: {
        list: async () => ({
          data: Object.entries(statusMap).map(([name, status]) => ({ name, status })),
        }),
      },
      experimental: {
        mcp: {
          connect: async ({ server }) => {
            connects.push(server);
            if (options?.failConnect?.has(server)) throw new Error(`connect failed for ${server}`);
            statusMap[server] = options?.statusAfterConnect ?? { status: "connected" };
          },
          disconnect: async ({ server }) => {
            disconnects.push(server);
            if (options?.failDisconnect?.has(server)) {
              throw new Error(`disconnect failed for ${server}`);
            }
            statusMap[server] = { status: "disabled" };
          },
        },
      },
    };
    return { client, connects, disconnects, statusMap };
  };

  const identity = { repoPath: "/repo", workingDirectory: "/repo/wt-1" };

  test("ref-counts folder connections, restores after locationShutdown, and disconnects on last release", async () => {
    const stub = createStubClient({ servers: ["linear"] });
    const activations = createOpenCodeMcpActivations({
      client: () => stub.client,
      runtimeIdentity: identity,
      isClosed: () => false,
    });

    await activations.activate({
      sessionId: "s1",
      directory: "/repo/wt-1",
      servers: ["linear"],
      onRuntimeFailure: "fail",
      identity,
    });
    await activations.activate({
      sessionId: "s2",
      directory: "/repo/wt-1",
      servers: ["linear"],
      onRuntimeFailure: "fail",
      identity,
    });
    expect(stub.connects).toEqual(["linear"]);
    expect(activations.protectedServersForDirectory("/repo/wt-1")).toEqual(["linear"]);

    stub.statusMap.linear = { status: "disabled" };
    activations.locationShutdown("/repo/wt-1");
    await activations.restoreForSession("s1", identity);
    expect(stub.connects).toEqual(["linear", "linear"]);

    await activations.releaseSessions(["s1"]);
    expect(stub.disconnects).toEqual([]);
    await activations.releaseSessions(["s2"]);
    expect(stub.disconnects).toEqual(["linear"]);
    expect(activations.protectedServersForDirectory("/repo/wt-1")).toEqual([]);
  });

  test("rolls back activated servers in fail mode and returns notices in notice mode", async () => {
    const failStub = createStubClient({
      servers: ["healthy", "broken"],
      failConnect: new Set(["broken"]),
    });
    const failActivations = createOpenCodeMcpActivations({
      client: () => failStub.client,
      runtimeIdentity: identity,
      isClosed: () => false,
    });
    await expect(
      failActivations.activate({
        sessionId: "s1",
        directory: "/repo/wt-1",
        servers: ["healthy", "broken"],
        onRuntimeFailure: "fail",
        identity,
      }),
    ).rejects.toThrow("connect failed for broken");
    expect(failStub.disconnects).toEqual(["healthy"]);

    const noticeStub = createStubClient({
      servers: ["healthy", "broken"],
      failConnect: new Set(["broken"]),
    });
    const noticeActivations = createOpenCodeMcpActivations({
      client: () => noticeStub.client,
      runtimeIdentity: identity,
      isClosed: () => false,
    });
    const notices = await noticeActivations.activate({
      sessionId: "s1",
      directory: "/repo/wt-1",
      servers: ["healthy", "broken"],
      onRuntimeFailure: "notice",
      identity,
    });
    expect(notices).toEqual([{ serverName: "broken", reason: "connect failed for broken" }]);
    expect(noticeActivations.protectedServersForDirectory("/repo/wt-1")).toEqual(["healthy"]);
  });

  test("preserves folder protection and propagates an actionable error when disconnect fails", async () => {
    const stub = createStubClient({
      servers: ["linear"],
      failDisconnect: new Set(["linear"]),
    });
    const activations = createOpenCodeMcpActivations({
      client: () => stub.client,
      runtimeIdentity: identity,
      isClosed: () => false,
    });

    await activations.activate({
      sessionId: "s1",
      directory: "/repo/wt-1",
      servers: ["linear"],
      onRuntimeFailure: "fail",
      identity,
    });
    await expect(activations.releaseSessions(["s1"])).rejects.toThrow(
      "Could not disconnect MCP server 'linear' in '/repo/wt-1': disconnect failed for linear",
    );
    expect(activations.protectedServersForDirectory("/repo/wt-1")).toEqual(["linear"]);

    activations.locationShutdown("/repo/wt-1");
    expect(activations.protectedServersForDirectory("/repo/wt-1")).toEqual([]);
  });
});

const patchBodySchema = z.object({
  permissions: z
    .array(z.object({ action: z.string(), resource: z.string(), effect: z.string() }))
    .optional(),
  metadata: z.record(z.string(), z.unknown()).optional(),
});

const readPatchBody = (request: NativeRequest) => {
  const parsed = patchBodySchema.safeParse(request.body);
  return parsed.success ? parsed.data : undefined;
};

const createMcpServerFixture = (options?: {
  initialStatuses?: Record<string, McpStatus>;
  failConnect?: Set<string>;
}) => {
  let createdCount = 0;
  let openducktorInstalled = false;
  const mcpStatuses = new Map<string, McpStatus>(
    Object.entries(options?.initialStatuses ?? { linear: { status: "disabled" } }),
  );
  const eventOrder: string[] = [];
  const sessions = new Map<
    string,
    {
      permissions: Array<{ action: string; resource: string; effect: string }>;
      metadata?: SessionInfo["metadata"];
    }
  >();

  const fixture = prepareFixture((request) => {
    const { url, method } = request;
    if (url.pathname === "/api/mcp" && method === "GET") {
      const data = [...mcpStatuses.entries()].map(([name, status]) => ({ name, status }));
      if (openducktorInstalled) data.push({ name: "openducktor", status: { status: "connected" } });
      return Response.json({ location: { directory: ref.workingDirectory }, data });
    }
    if (url.pathname === "/api/experimental/mcp/openducktor") {
      openducktorInstalled = true;
      return new Response(null, { status: 204 });
    }
    if (url.pathname.includes("/instructions/entries/")) return new Response(null, { status: 204 });
    if (url.pathname === "/api/session" && method === "POST") {
      createdCount += 1;
      const id = `ses_${createdCount}`;
      const body = readPatchBody(request);
      const state = { permissions: body?.permissions ?? [], metadata: body?.metadata };
      sessions.set(id, state);
      return response(session({ id, ...state }));
    }
    const sessionMatch = /^\/api\/session\/(ses_\d+)$/.exec(url.pathname);
    if (sessionMatch?.[1] && method === "GET") {
      const id = sessionMatch[1];
      const state = sessions.get(id) ?? { permissions: [] };
      return response(session({ id, ...state }));
    }
    if (sessionMatch?.[1] && method === "PATCH") {
      const id = sessionMatch[1];
      const body = readPatchBody(request);
      const current = sessions.get(id) ?? { permissions: [] };
      const permissions = body?.permissions ?? current.permissions;
      if (permissions.some((rule) => rule.action === "linear_*" && rule.effect === "deny")) {
        eventOrder.push(`patch:${id}`);
      }
      sessions.set(id, { permissions, metadata: body?.metadata ?? current.metadata });
      return new Response(null, { status: 204 });
    }
    const connectMatch = /^\/api\/experimental\/mcp\/([^/]+)\/(connect|disconnect)$/.exec(
      url.pathname,
    );
    if (connectMatch?.[1] && connectMatch[2] && method === "POST") {
      const [, name, action] = connectMatch;
      eventOrder.push(`${action}:${name}`);
      if (action === "connect" && options?.failConnect?.has(name)) {
        return Response.json({ message: "connect boom" }, { status: 500 });
      }
      mcpStatuses.set(name, { status: action === "connect" ? "connected" : "disabled" });
      return new Response(null, { status: 204 });
    }
    return undefined;
  });

  return { fixture, eventOrder, sessions, mcpStatuses };
};

describe("OpenCode adapter session MCP end-to-end", () => {
  test("isolates siblings before connecting, reports live hidden state, and disconnects on release", async () => {
    const { fixture, eventOrder, mcpStatuses } = createMcpServerFixture({
      initialStatuses: { linear: { status: "disabled" }, github: { status: "connected" } },
    });
    const runtime = await fixture.prepare();
    try {
      const sessionA = await runtime.connection.startSession({
        repoPath: ref.repoPath,
        runtimeKind: "opencode",
        workingDirectory: ref.workingDirectory,
        sessionScope: { kind: "repository", workspaceId: "ws-1" },
        runtimePolicy: { kind: "opencode" },
        systemPrompt: "Session A",
      });
      const sessionB = await runtime.connection.startSession({
        repoPath: ref.repoPath,
        runtimeKind: "opencode",
        workingDirectory: ref.workingDirectory,
        sessionScope: { kind: "repository", workspaceId: "ws-1" },
        runtimePolicy: { kind: "opencode" },
        systemPrompt: "Session B",
        mcpPlan: {
          onRuntimeFailure: "fail",
          overrides: [
            { name: "linear", enabled: true, definition: null },
            { name: "github", enabled: false, definition: null },
          ],
        },
      });

      expect(eventOrder).toEqual(["patch:ses_1", "connect:linear"]);

      const liveA = await runtime.queries.loadSessionMcpServers({
        repoPath: ref.repoPath,
        runtimeKind: "opencode",
        workingDirectory: ref.workingDirectory,
        externalSessionId: sessionA.externalSessionId,
      });
      expect(liveA).toMatchObject({
        availability: "live",
        servers: [
          { name: "github", state: "connected", hiddenForSession: false },
          { name: "linear", state: "connected", hiddenForSession: true },
        ],
      });

      const liveB = await runtime.queries.loadSessionMcpServers({
        repoPath: ref.repoPath,
        runtimeKind: "opencode",
        workingDirectory: ref.workingDirectory,
        externalSessionId: sessionB.externalSessionId,
      });
      expect(liveB).toMatchObject({
        availability: "live",
        servers: [
          { name: "github", state: "connected", hiddenForSession: true },
          { name: "linear", state: "connected", hiddenForSession: false },
        ],
      });

      await runtime.connection.releaseSession({
        repoPath: ref.repoPath,
        runtimeKind: "opencode",
        workingDirectory: ref.workingDirectory,
        externalSessionId: sessionB.externalSessionId,
      });
      expect(mcpStatuses.get("linear")).toEqual({ status: "disabled" });
    } finally {
      await runtime.release();
    }
  });

  test("reconciles sibling permissions when a fresh opt-in connect fails", async () => {
    const { fixture, sessions } = createMcpServerFixture({
      initialStatuses: { linear: { status: "disabled" } },
      failConnect: new Set(["linear"]),
    });
    const runtime = await fixture.prepare();
    try {
      await runtime.connection.startSession({
        repoPath: ref.repoPath,
        runtimeKind: "opencode",
        workingDirectory: ref.workingDirectory,
        sessionScope: { kind: "repository", workspaceId: "ws-1" },
        runtimePolicy: { kind: "opencode" },
        systemPrompt: "Session A",
      });

      await expect(
        runtime.connection.startSession({
          repoPath: ref.repoPath,
          runtimeKind: "opencode",
          workingDirectory: ref.workingDirectory,
          sessionScope: { kind: "repository", workspaceId: "ws-1" },
          runtimePolicy: { kind: "opencode" },
          systemPrompt: "Session B",
          mcpPlan: {
            onRuntimeFailure: "fail",
            overrides: [{ name: "linear", enabled: true, definition: null }],
          },
        }),
      ).rejects.toThrow();

      expect(sessions.get("ses_1")?.permissions.some((r) => r.action === "linear_*")).toBe(false);
    } finally {
      await runtime.release();
    }
  });
});
