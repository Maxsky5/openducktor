import { TEST_RUNNER_ID } from "../../test-support/runner-id";
import { builtinWorkflowRolePolicy } from "../../test-support/workflow-role-policy";
import { expect, mock, test } from "bun:test";
import {
  CodexAppServerAdapter,
  type CodexAppServerAdapterOptions,
  type CodexJsonRpcRequest,
} from "@openducktor/adapters-codex-app-server";
import { DEFAULT_CODEX_RUNTIME_POLICY, type CodexAppServerThread } from "@openducktor/contracts";
import { AgentRuntimeQueryError, AgentSessionMessageRefusedError } from "@openducktor/core";
import { Effect } from "effect";
import { HostOperationError } from "../../effect/host-errors";
import { CodexAppServerRpcError } from "../../ports/codex-app-server-port";
import { CodexSessionHistoryError } from "../../ports/codex-session-history-error";
import { createCodexRuntimeTransport } from "./codex-runtime-transport";
import { createRuntimeQueryAdapter } from "./runtime-query-adapter";
import { createCodexAppServerTransportRegistry } from "../codex/codex-app-server-transport-registry";
import { hostInvokeFailureFromError } from "../../interface/router/host-invoke-failure";
import { unexpectedNativeRuntimeQueries } from "../../test-support/runtime-query-test-doubles";

const codexWorkspace1Scope = {
  runnerId: TEST_RUNNER_ID,
  workspaceId: "workspace-1",
  runtimeKind: "codex",
} as const;

const createTransportWithRequest = (
  request: Parameters<typeof createCodexRuntimeTransport>[0]["request"],
) =>
  createCodexRuntimeTransport(
    {
      request,
      listLoadedThreads: () => Effect.die(new Error("Unexpected listLoadedThreads")),
      listThreads: () => Effect.die(new Error("Unexpected listThreads")),
      respond: () => Effect.die(new Error("Unexpected respond")),
      listThreadTurns: () => Effect.die(new Error("Unexpected listThreadTurns")),
    },
    "private-runtime",
  );

const readHistoryFailure = (cause: unknown) => {
  const query = createRuntimeQueryAdapter({
    ...unexpectedNativeRuntimeQueries,
    loadSessionHistory: () => Promise.reject(cause),
  });
  return Effect.runPromise(
    Effect.flip(
      query.loadSessionHistory({
        ...codexWorkspace1Scope,
        workingDirectory: "/repo",
        externalSessionId: "thread-1",
        runtimePolicy: {
          kind: "codex",
          policy: { ...DEFAULT_CODEX_RUNTIME_POLICY, approvalsReviewerApplies: true },
        },
      }),
    ),
  );
};

test("an actual missing-transport failure keeps native identity inside the host", async () => {
  const registry = createCodexAppServerTransportRegistry();
  const error = await Effect.runPromise(
    Effect.flip(
      registry.listThreadTurns({
        runtimeId: "private-runtime-repro",
        threadId: "thread-1",
      }),
    ),
  );
  expect(error.failure.detail).toContain("private-runtime-repro");
  const failure = hostInvokeFailureFromError(await readHistoryFailure(error));
  expect(failure).toMatchObject({
    kind: "runtime_query",
    runtimeQueryFailure: {
      code: "request_failed",
      sessionHistoryFailure: {
        diagnosticId: error.failure.diagnosticId,
        method: "thread/turns/list",
      },
    },
  });
  expect(JSON.stringify(failure)).not.toContain("private-runtime-repro");
});

test("host-native Codex queries preserve paged history diagnostics", async () => {
  const failure = {
    code: "invalid_runtime_response" as const,
    summary: "Codex returned invalid conversation history.",
    detail: "Native runtime private-runtime at http://127.0.0.1:9999 failed with token=secret.",
    diagnosticId: "diagnostic-1",
    method: "thread/turns/list" as const,
    pageCursor: "page-2",
  };
  const error = new CodexSessionHistoryError({
    message: failure.summary,
    failure,
    runtimeId: "private-runtime",
    threadId: "thread-1",
  });
  const listThreadTurns = mock(() => Effect.fail(error));
  const transport = createCodexRuntimeTransport(
    {
      request: () => Effect.die(new Error("Unexpected raw request")),
      listLoadedThreads: () => Effect.die(new Error("Unexpected listLoadedThreads")),
      listThreads: () => Effect.die(new Error("Unexpected listThreads")),
      respond: () => Effect.die(new Error("Unexpected respond")),
      listThreadTurns,
    },
    "private-runtime",
  );
  const request = {
    method: "thread/turns/list" as const,
    params: { threadId: "thread-1", cursor: "page-2" },
  };
  await expect(transport.request(request)).rejects.toBe(error);
  expect(listThreadTurns).toHaveBeenCalledWith({ runtimeId: "private-runtime", ...request.params });
  const queryError = await readHistoryFailure(error);
  expect(queryError.failure.sessionHistoryFailure).toMatchObject({
    code: failure.code,
    method: failure.method,
    diagnosticId: failure.diagnosticId,
    pageCursor: failure.pageCursor,
  });
  expect(JSON.stringify(queryError.failure)).not.toContain("private-runtime");
  expect(JSON.stringify(queryError.failure)).not.toContain("127.0.0.1");
  expect(JSON.stringify(queryError.failure)).not.toContain("secret");
  expect(queryError.cause).toBe(error);
});

test("reports a dead Codex transport as an unreachable runtime", async () => {
  const transportLoss = new HostOperationError({
    operation: "codexAppServerTransport.request.model/list",
    message: "Codex app-server request model/list failed for runtime private-runtime",
    cause: new HostOperationError({
      operation: "codexAppServerTransport.childProcess",
      message: "Codex app-server closed for runtime private-runtime",
    }),
  });
  const transport = createTransportWithRequest(() => Effect.fail(transportLoss));

  const error = await transport
    .request({ method: "model/list", params: {} })
    .catch((cause: unknown) => cause);

  expect(error).toBeInstanceOf(AgentRuntimeQueryError);
  expect(error).toMatchObject({ code: "runtime_unavailable" });
  const query = createRuntimeQueryAdapter({
    ...unexpectedNativeRuntimeQueries,
    loadRuntimeCatalog: () => Promise.reject(error),
  });
  const queryError = await Effect.runPromise(
    Effect.flip(
      query.loadRuntimeCatalog({
        ...codexWorkspace1Scope,
        workingDirectory: "/repo",
      }),
    ),
  );
  expect(queryError.failure.code).toBe("runtime_unavailable");
  expect(JSON.stringify(queryError.failure)).not.toContain("private-runtime");
});

test("keeps a Codex RPC error isolated to the calling surface", async () => {
  const rpcError = new HostOperationError({
    operation: "codexAppServerTransport.request.model/list",
    message: "Codex app-server request model/list failed",
    cause: { code: -32602, message: "Invalid params" },
  });
  const transport = createTransportWithRequest(() => Effect.fail(rpcError));

  await expect(transport.request({ method: "model/list", params: {} })).rejects.toBe(rpcError);
});

const turnRequests: Array<[string, CodexJsonRpcRequest]> = [
  ["turn/start", { method: "turn/start", params: { threadId: "thread-1", input: [] } }],
  [
    "turn/steer",
    { method: "turn/steer", params: { threadId: "thread-1", input: [], expectedTurnId: "turn-1" } },
  ],
  [
    "thread/goal/set",
    {
      method: "thread/goal/set",
      params: { threadId: "thread-1", origin: "user", status: "active", objective: "Ship" },
    },
  ],
  [
    "thread/goal/clear",
    { method: "thread/goal/clear", params: { threadId: "thread-1", origin: "user" } },
  ],
];

test.each(turnRequests)(
  "reports a JSON-RPC error answer to %s as a refused message",
  async (_label, request) => {
    const { method } = request;
    const rpcError = new CodexAppServerRpcError({
      operation: `codexAppServerTransport.request.${method}`,
      message: `Codex app-server request ${method} failed for runtime private-runtime: Unknown model`,
      cause: { code: -32602, message: "Unknown model" },
      details: { runtimeId: "private-runtime", method },
    });
    const transport = createTransportWithRequest(() => Effect.fail(rpcError));

    const error = await transport.request(request).catch((cause: unknown) => cause);

    expect(error).toBeInstanceOf(AgentSessionMessageRefusedError);
    expect(error).toMatchObject({ cause: rpcError });
  },
);

test("keeps an internal error answer to a goal request uncertain", async () => {
  const rpcError = new CodexAppServerRpcError({
    operation: "codexAppServerTransport.request.thread/goal/set",
    message: "Codex app-server request thread/goal/set failed: failed to replace thread goal",
    cause: { code: -32603, message: "failed to replace thread goal" },
    details: { runtimeId: "private-runtime", method: "thread/goal/set" },
  });
  const transport = createTransportWithRequest(() => Effect.fail(rpcError));

  await expect(
    transport.request({
      method: "thread/goal/set",
      params: { threadId: "thread-1", origin: "user", status: "active", objective: "Ship" },
    }),
  ).rejects.toBe(rpcError);
});

const assertFreshWorkspaceQueries = async (method: "thread/read" | "thread/turns/list") => {
  const runtimeId = "runtime-live";
  const threadId = "thread/start-runtime-live";
  const thread: CodexAppServerThread = {
    id: threadId,
    extra: null,
    sessionId: threadId,
    forkedFromId: null,
    parentThreadId: null,
    preview: "",
    ephemeral: false,
    section: null,
    sectionEnteredAt: null,
    projectId: null,
    historyMode: "paginated",
    modelProvider: "openai",
    model: null,
    reasoningEffort: null,
    createdAt: 1_778_112_000,
    updatedAt: 1_778_112_000,
    recencyAt: 1_778_112_000,
    status: { type: "active", activeFlags: [] },
    path: null,
    cwd: "/repo",
    cliVersion: "0.156.0-test",
    source: "appServer",
    canAcceptDirectInput: true,
    threadSource: null,
    agentNickname: null,
    agentRole: null,
    gitInfo: null,
    name: null,
    turns: [],
  };
  const scope = { kind: "repository", workspaceId: "workspace-1" } as const;
  const runtimePolicy = {
    kind: "codex" as const,
    policy: { ...DEFAULT_CODEX_RUNTIME_POLICY, approvalsReviewerApplies: true },
  };
  const ref = {
    ...codexWorkspace1Scope,
    workingDirectory: "/repo",
    externalSessionId: threadId,
    sessionScope: scope,
    runtimePolicy,
  };
  const nativeMethods: string[] = [];
  const registry = createCodexAppServerTransportRegistry();
  let failHistoryRead = true;
  const rpcError = new HostOperationError({
    operation: `codexAppServerTransport.request.${method}`,
    message: `Codex app-server request ${method} failed`,
    cause: {
      code: -32603,
      message: "runtime database is unavailable",
    },
    details: { method },
  });
  registry.registerTransport(runtimeId, {
    request: (input) => {
      nativeMethods.push(input.method);
      if (input.method === method && failHistoryRead) return Effect.fail(rpcError);
      if (input.method === "initialize") {
        return Effect.succeed({
          codexHome: "/tmp/codex-home",
          platformFamily: "unix",
          platformOs: "macos",
          userAgent: "codex_cli_rs/0.156.0-test",
        });
      }
      if (input.method === "model/list") {
        return Effect.succeed({
          data: [
            {
              id: "gpt-5",
              additionalSpeedTiers: [],
              availabilityNux: null,
              model: "gpt-5",
              displayName: "GPT-5",
              description: "GPT-5 model",
              hidden: false,
              supportedReasoningEfforts: [
                { reasoningEffort: "medium", description: "Balanced reasoning" },
              ],
              defaultReasoningEffort: "medium",
              defaultServiceTier: null,
              inputModalities: ["text"],
              modelSpecialty: null,
              multiAgentVersion: null,
              serviceTiers: [],
              supportsPersonality: true,
              isDefault: true,
              upgrade: null,
              upgradeInfo: null,
            },
          ],
          nextCursor: null,
        });
      }
      if (input.method === "thread/start") {
        return Effect.succeed({
          approvalPolicy: "on-request",
          approvalsReviewer: "user",
          activePermissionProfile: null,
          cwd: "/repo",
          instructionSources: [],
          model: "gpt-5",
          modelProvider: "openai",
          multiAgentMode: "explicitRequestOnly",
          reasoningEffort: "medium",
          runtimeWorkspaceRoots: ["/repo"],
          sandbox: {
            type: "workspaceWrite",
            excludeSlashTmp: false,
            excludeTmpdirEnvVar: false,
            networkAccess: false,
            writableRoots: ["/repo"],
          },
          serviceTier: null,
          thread,
        });
      }
      if (input.method === "thread/read") return Effect.succeed({ thread });
      if (input.method === "thread/name/set") return Effect.succeed({});
      if (input.method === "thread/turns/list") {
        return Effect.succeed({ data: [], nextCursor: null, backwardsCursor: null });
      }
      return Effect.die(new Error(`Unexpected native request ${input.method}`));
    },
    respond: () => Effect.succeed(undefined),
  });
  let streamListener:
    | Parameters<NonNullable<CodexAppServerAdapterOptions["subscribeEvents"]>>[1]
    | undefined;
  const firstTurnCompleted = Promise.withResolvers<void>();
  const adapter = new CodexAppServerAdapter({
    resolveWorkflowRolePolicy: builtinWorkflowRolePolicy,
    directoriesMatch: async (left, right) => left === right,
    runtime: {
      kind: "codex",
      runtimeId,
      runtimeRoute: { type: "stdio", identity: runtimeId },
    },
    resolveManagedMcpServer: async () => ({
      environment: { ODT_HOST_URL: "http://127.0.0.1:4100", ODT_HOST_TOKEN: "token-1" },
    }),
    transportFactory: () => createCodexRuntimeTransport(registry, runtimeId),
    subscribeEvents: (_runtimeId, listener) => {
      streamListener = listener;
      return () => {};
    },
    onLiveSessionMutation: (mutation) => {
      if (
        mutation.transcriptEvents.some(
          (event) => event.type === "session_idle" && event.turnOutcome === "completed",
        )
      ) {
        firstTurnCompleted.resolve();
      }
    },
    respondServerRequest: async () => {},
    onRuntimeEventQueueFailure: () => undefined,
  });

  await adapter.startSession({
    ...ref,
    systemPrompt: "Use the repo rules.",
    model: { providerId: "openai", modelId: "gpt-5", variant: "medium" },
  });
  const queries = createRuntimeQueryAdapter(adapter);
  await expect(Effect.runPromise(queries.loadSessionTodos(ref))).resolves.toEqual([]);
  await expect(adapter.loadSessionHistory(ref)).resolves.toEqual([
    expect.objectContaining({ role: "system" }),
  ]);
  expect(nativeMethods.filter((method) => method === "thread/read")).toHaveLength(0);
  expect(nativeMethods.filter((method) => method === "thread/turns/list")).toHaveLength(0);

  expect(streamListener).toBeDefined();
  streamListener?.({
    runtimeId,
    kind: "notification",
    receivedAt: new Date().toISOString(),
    message: {
      method: "turn/completed",
      params: {
        threadId,
        turn: {
          id: "turn-first",
          items: [],
          status: "completed",
          error: null,
          itemsView: "full",
          startedAt: null,
          completedAt: null,
          durationMs: null,
        },
      },
    },
  });
  await firstTurnCompleted.promise;
  failHistoryRead = false;
  await adapter.loadSessionHistory(ref);
  expect(nativeMethods.filter((method) => method === "thread/read")).toHaveLength(1);
  failHistoryRead = true;
  const queryError = await Effect.runPromise(Effect.flip(queries.loadSessionHistory(ref)));
  expect(queryError.failure.code).toBe("request_failed");
  const historyError = await adapter.loadSessionHistory(ref).catch((cause) => cause);
  if (method === "thread/read") {
    expect(historyError).toBe(rpcError);
    return;
  }
  expect(historyError).toBeInstanceOf(CodexSessionHistoryError);
  expect(historyError.cause).toBe(rpcError);
  expect(historyError.failure).toMatchObject({
    code: "request_failed",
    method: "thread/turns/list",
    diagnosticId: expect.any(String),
  });
};

test.each(["thread/read", "thread/turns/list"] as const)(
  "fresh workspace queries skip disk until the first turn ends and then propagate %s failures",
  assertFreshWorkspaceQueries,
);
