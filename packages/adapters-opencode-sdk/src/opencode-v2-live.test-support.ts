import type { ReadOpencodeDirectory } from "./types";
import type { SessionInfo, SessionMessageInfo } from "@opencode/client";
import type { LoadAgentRuntimeCatalogInput, ManagedMcpServerResolver } from "@openducktor/core";
import {
  createPrepareOpencodeSessionRuntime,
  type PreparedOpencodeSessionRuntime,
} from "./opencode-session-runtime";
import {
  connection,
  ref,
  session,
  response,
  noContent,
  cursorPage,
  location,
  model,
  nativeClient,
  eventChannel,
  sessionLogResponse,
  type NativeRequest,
  testWorkflowRolePolicy,
} from "./opencode-v2.test-support";

/** A repository session of `ref`. It is also an authorized root of a source read. */
export const sessionInput = {
  ...ref,
  runtimePolicy: { kind: "opencode" as const },
  sessionScope: { kind: "repository" as const, workspaceId: "repo" },
};

export const OPENCODE_GLOBAL_CONFIG_DIRECTORY = "/home/user/.config/opencode";

export const prepareFixture = (
  override?: (request: NativeRequest) => Response | Promise<Response> | undefined,
  resolveMcpServerConfig: ManagedMcpServerResolver = async () => ({
    environment: {
      ODT_WORKSPACE_ID: "workspace-1",
      ODT_HOST_URL: "http://127.0.0.1:4100",
      ODT_HOST_TOKEN: "token-1",
    },
  }),
  readDirectory: ReadOpencodeDirectory = async (_directory, read) => read(),
): Fixture => {
  const channel = eventChannel();
  const requests: NativeRequest[] = [];
  /** The installed MCP servers of each directory. */
  const installed = new Map<string, string[]>();
  const detail: SessionInfo = session();
  const handleRequest = (request: NativeRequest): Response | Promise<Response> => {
    requests.push(request);
    const overridden = override?.(request);
    if (overridden) return overridden;
    const { url, method } = request;
    const directory = url.searchParams.get("location[directory]") ?? ref.workingDirectory;
    if (url.pathname === "/api/info")
      return Response.json({ version: "2.0.24", pid: 42, urls: [], paths: { tmp: "/tmp" } });
    if (url.pathname.endsWith("/migration/v1")) return Response.json({ status: "completed" });
    if (url.pathname === "/api/mcp")
      return Response.json({
        location: { directory },
        data: (installed.get(directory) ?? []).map((name) => ({
          name,
          status: { status: "connected" },
        })),
      });
    const added = /^\/api\/experimental\/mcp\/([^/]+)$/.exec(url.pathname)?.[1];
    if (added) {
      installed.set(directory, [...(installed.get(directory) ?? []), added]);
      return noContent();
    }
    if (
      url.pathname === "/api/model" &&
      url.searchParams.get("location[directory]") === OPENCODE_GLOBAL_CONFIG_DIRECTORY
    )
      return Response.json({
        location: { ...location, directory: OPENCODE_GLOBAL_CONFIG_DIRECTORY },
        data: [{ ...model, enabled: true }],
      });
    if (url.pathname === "/api/location")
      return Response.json({
        ...location,
        directory,
        project: { ...location.project, directory },
      });
    if (url.pathname === "/api/debug/location" && method === "DELETE") {
      installed.delete(directory);
      return noContent();
    }
    if (url.pathname === "/api/session/active") return response({});
    if (url.pathname === "/api/session") return cursorPage([]);
    if (url.pathname.endsWith("/message")) return cursorPage([]);
    const log = /^\/api\/experimental\/session\/([^/]+)\/log$/.exec(url.pathname);
    if (log?.[1] && url.searchParams.get("follow") === "false")
      return sessionLogResponse(decodeURIComponent(log[1]));
    if (url.pathname.endsWith("/instructions/entries")) return response([]);
    if (/\/(permission|form|inbox)$/.test(url.pathname)) return response([]);
    if (method === "PATCH") return noContent();
    if (url.pathname === "/api/session/ses_saved") return response(detail);
    throw new Error(`Unexpected request ${method} ${url.pathname}`);
  };
  const prepare = createPrepareOpencodeSessionRuntime({
    createClient: (_connection, signal) => {
      const client = nativeClient(handleRequest, signal);
      client.event.subscribe = channel.subscribe;
      return client;
    },
    resolveCreationSettings: async () => ({ defaults: [], role: [] }),
    resolveWorkflowRolePolicy: testWorkflowRolePolicy,
    resolveMcpServerConfig,
    globalConfigDirectory: OPENCODE_GLOBAL_CONFIG_DIRECTORY,
    readDirectory,
  });
  return {
    requests,
    channel,
    prepare: (options?: { redact?: (text: string) => string }) =>
      prepare({
        runtimeId: connection.runtimeId,
        runtimeEndpoint: connection.endpoint,
        connection: options?.redact ? { ...connection, redact: options.redact } : connection,
      }),
  };
};

export const readPreparedCatalogFixture = async (
  input: LoadAgentRuntimeCatalogInput,
  read: (request: NativeRequest) => Response | Promise<Response>,
) => {
  const fixture = prepareFixture((request) => {
    if (request.url.pathname === "/api/info") return undefined;
    if (request.url.pathname === "/api/plugin")
      return Response.json({
        location: { directory: request.url.searchParams.get("location[directory]") },
        data: [{ id: "opencode.agent", state: { status: "active" } }],
      });
    return read(request);
  });
  const runtime = await fixture.prepare();
  try {
    return { catalog: await runtime.queries.loadRuntimeCatalog(input), requests: fixture.requests };
  } finally {
    await runtime.release();
  }
};

export const durable = { aggregateID: ref.externalSessionId, seq: 1, version: 1 as const };

export const backgroundLaunch = (): SessionMessageInfo => ({
  id: "msg_launch",
  type: "assistant",
  time: { created: 2, completed: 5 },
  agent: "build",
  model,
  content: [
    {
      type: "tool",
      id: "call_child",
      name: "subagent",
      time: { created: 3, ran: 4, completed: 5 },
      state: {
        status: "completed",
        input: { agent: "research", prompt: "Find references", background: true },
        content: [{ type: "text", text: "Started" }],
        metadata: { sessionID: "ses_child", status: "running" },
      },
    },
  ],
});

type Fixture = {
  requests: NativeRequest[];
  channel: ReturnType<typeof eventChannel>;
  prepare: (options?: {
    redact?: (text: string) => string;
  }) => Promise<PreparedOpencodeSessionRuntime>;
};
