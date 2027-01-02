import { createLocalRuntimeQueryService as createAgentRuntimeQueryService } from "../../test-support/local-runtime-query-service";
import { createAgentRuntimeQueryService as createServerRuntimeQueryService } from "./agent-runtime-query-service";
import { savedRepoSettingsReads } from "../../test-support/repo-settings-test-doubles";
import { builtinWorkflowRolePolicy } from "../../test-support/workflow-role-policy";
import { createMemoryAgentSessionTurnStore } from "../../ports/agent-session-turn-store.test-support";
import { builtinTaskWorkflows } from "../../test-support/task-workflows";
import { expect, mock, test } from "bun:test";
import {
  createPrepareOpencodeSessionRuntime,
  OpencodeSdkAdapter,
  type PreparedOpencodeSessionRuntime,
} from "@openducktor/adapters-opencode-sdk";
import {
  NO_PROJECT_WORKSPACE_ID,
  type AgentSessionLiveEnvelope,
  type AgentSessionLiveSnapshot,
  type AgentSessionHistoryMessage,
  type RuntimeInstanceSummary,
  type RuntimeProfileId,
  RUNTIME_DESCRIPTORS_BY_KIND,
  type RuntimeKind,
  type AgentModelCatalog,
} from "@openducktor/contracts";
import { agentSessionRefsEqual, agentSessionScopesEqual } from "@openducktor/core";
import { emptyArtifactSummary } from "@openducktor/workflows/test-support";
import { Effect } from "effect";
import { once } from "node:events";
import { createServer } from "node:http";
import { z, type JSONType } from "zod";
import { createLiveSessionAdapterRegistry } from "../../adapters/agent-sessions/live-session-adapter-registry";
import { createRuntimeQueryAdapter } from "../../adapters/agent-sessions/runtime-query-adapter";
import { unexpectedRuntimeQueries } from "../../test-support/runtime-query-test-doubles";
import { createAgentSessionRuntimeAdapterTestDouble } from "../../test-support/service-test-doubles";
import {
  HostOperationError,
  HostResourceError,
  HostValidationError,
} from "../../effect/host-errors";
import type { FilesystemPort } from "../../ports/filesystem-port";
import type { AgentRuntimeQueryAdapterPort } from "../../ports/agent-runtime-query-port";
import {
  createTaskSessionLifecycleCoordinator,
  createWorktreeGates,
} from "../tasks/worktrees/task-session-lifecycle-coordinator";
import { createRuntimeQueryAdapters } from "./runtime-query-adapters";
import { createDeniedToolPartRecords } from "../agent-sessions/denied-tool-part-records";
import { createSessionCreationPreparation } from "../agent-sessions/session-creation-preparation";
import { createSessionTurnPreparation } from "../agent-sessions/session-turn-preparation";
import { taskCardFixture } from "../../test-support/task-card-fixture";
import { createDefaultGlobalConfig } from "../../config/global-config";
import { repoConfigFixture } from "../../test-support/repo-config-fixture";
import { TEST_RUNNER_ID } from "../../test-support/runner-id";

const repoPath = "/remote/repo";
const workspace = { runnerId: TEST_RUNNER_ID, workspaceId: "workspace" };
const workingDirectory = "/worktrees/workspace/task";
const harness = async (
  runtimeKind: RuntimeKind = "opencode",
  options: {
    sessionWorkingDirectory?: string;
    worktreeBasePath?: string | undefined;
    canonicalizePath?: FilesystemPort["canonicalize"];
    catalog?: AgentModelCatalog;
    loadRuntimeCatalog?: AgentRuntimeQueryAdapterPort["loadRuntimeCatalog"];
    publishLive?: Parameters<typeof createAgentRuntimeQueryService>[0]["publishLive"];
    readModelPreferences?: Parameters<
      typeof createAgentRuntimeQueryService
    >[0]["readModelPreferences"];
    isAcceptedHandoffMember?: Parameters<
      typeof createAgentRuntimeQueryService
    >[0]["isAcceptedHandoffMember"];
    isStagedHandoffMember?: Parameters<
      typeof createAgentRuntimeQueryService
    >[0]["isStagedHandoffMember"];
    loadSessionHistory?: AgentRuntimeQueryAdapterPort["loadSessionHistory"];
    readyProfiles?: RuntimeProfileId[];
    savedSessionProfiles?: Record<string, RuntimeProfileId>;
    taskSessionProfileId?: RuntimeProfileId;
    /** The failure of the task metadata read. */
    taskReadFailure?: HostOperationError;
  } = {},
) => {
  const readyProfiles = options.readyProfiles ?? [runtimeKind];
  const readyByProfile = new Map<RuntimeProfileId, RuntimeInstanceSummary>();
  const callsByProfile = new Map<RuntimeProfileId, unknown[]>();
  const makeRuntime = (profileId: RuntimeProfileId): RuntimeInstanceSummary => ({
    runtimeId:
      readyProfiles.length === 1 && profileId === runtimeKind
        ? "runtime-1"
        : `runtime-${profileId}`,
    kind: runtimeKind,
    runtimeProfileId: profileId,
    runtimeRoute:
      runtimeKind === "opencode"
        ? { type: "local_http", endpoint: "http://127.0.0.1:7777" }
        : { type: "host_service", identity: `runtime-${profileId}` },
    startedAt: "2026-09-10T10:00:00.000Z",
    descriptor: RUNTIME_DESCRIPTORS_BY_KIND[runtimeKind],
  });
  let runtime: RuntimeInstanceSummary | null = makeRuntime(readyProfiles[0] ?? runtimeKind);
  const calls: unknown[] = [];
  let beforeModels = async () => {};
  let snapshots: AgentSessionLiveSnapshot[] = [];
  const adapterRegistry = createLiveSessionAdapterRegistry();
  const worktreeReads = createTaskSessionLifecycleCoordinator(createWorktreeGates());
  const deniedToolParts = createDeniedToolPartRecords();
  let primaryAdapter: ReturnType<typeof createAgentSessionRuntimeAdapterTestDouble> | undefined;
  for (const profileId of readyProfiles) {
    const summary =
      readyProfiles.length === 1 && profileId === runtimeKind ? runtime! : makeRuntime(profileId);
    readyByProfile.set(profileId, summary);
    const profileCalls: unknown[] = [];
    callsByProfile.set(profileId, profileCalls);
    const adapter = createAgentSessionRuntimeAdapterTestDouble(
      { runtimeKind, runtimeId: summary.runtimeId, runtimeProfileId: profileId },
      {
        queries: {
          ...unexpectedRuntimeQueries,
          resolveSessionParent: (ref) =>
            Effect.succeed(ref.externalSessionId === "cold-child" ? "root" : null),
          loadRuntimeCatalog:
            options.loadRuntimeCatalog ??
            ((input) =>
              Effect.promise(async () => {
                await beforeModels();
                calls.push(input);
                profileCalls.push(input);
                return {
                  models: {
                    status: "available" as const,
                    catalog: options.catalog ?? { models: [], defaultModelsByProvider: {} },
                  },
                };
              })),
          loadSessionHistory:
            options.loadSessionHistory ??
            ((input) =>
              Effect.sync(() => {
                calls.push(input);
                profileCalls.push(input.externalSessionId);
                return [];
              })),
          searchFiles: (input) =>
            Effect.sync(() => {
              calls.push(input);
              profileCalls.push(input);
              return [];
            }),
        },
        readSnapshot: (ref) =>
          Effect.succeed(
            snapshots.find((s) => s.ref.externalSessionId === ref.externalSessionId)
              ? {
                  type: "live" as const,
                  session: snapshots.find(
                    (s) => s.ref.externalSessionId === ref.externalSessionId,
                  )!,
                }
              : { type: "missing" as const, ref },
          ),
      },
    );
    primaryAdapter ??= adapter;
    await Effect.runPromise(adapterRegistry.register(adapter));
  }
  const adapter = primaryAdapter!;
  const service = createAgentRuntimeQueryService({
    adapters: createRuntimeQueryAdapters({
      adapterRegistry,
      deniedToolParts,
      resolveSessionProfileId: options.savedSessionProfiles
        ? ({ externalSessionId }) =>
            Effect.succeed(options.savedSessionProfiles![externalSessionId] ?? null)
        : undefined,
    }),
    ...(options.publishLive && { publishLive: options.publishLive }),
    ...(options.readModelPreferences && { readModelPreferences: options.readModelPreferences }),
    sessionTurns: createMemoryAgentSessionTurnStore().store,
    isAcceptedHandoffMember: options.isAcceptedHandoffMember,
    isStagedHandoffMember: options.isStagedHandoffMember,
    runtimeRegistry: {
      requireReady: (profileId) =>
        Effect.suspend(() => {
          const matched = options.readyProfiles ? (readyByProfile.get(profileId) ?? null) : runtime;
          return matched
            ? Effect.succeed(matched)
            : Effect.fail(
                new HostResourceError({
                  resource: "agent_runtime",
                  operation: "runtime.requireReady",
                  message: `The ${profileId} runtime is not ready yet. Wait for the runtime to start, or check Diagnostics.`,
                }),
              );
        }),
    },
    gitPort: {
      canonicalizePath: (path) => Effect.succeed(path === "/alias" ? repoPath : path),
      isGitRepository: (path) => Effect.succeed(path === repoPath),
      readCheckout: (path) =>
        Effect.succeed(path === repoPath ? { root: path, commonDirectory: `${path}/.git` } : null),
      isRegisteredWorktree: () => Effect.succeed(false),
    },
    filesystem: {
      canonicalize:
        options.canonicalizePath ??
        ((path) =>
          path === "/missing"
            ? Effect.fail(new HostOperationError({ operation: "realpath", message: "missing" }))
            : Effect.succeed(path)),
    },
    paths: {
      defaultWorktreeBasePath: () => "/worktrees/workspace",
      defaultRepoWorktreeBasePath: () => "/legacy/repo",
      resolveConfiguredPath: (path) => path,
    },
    folders: {
      dataFolder: () => Effect.succeed("/data"),
      requireFolder: (folder) =>
        folder === "/data/session-folders/one"
          ? Effect.succeed(folder)
          : Effect.fail(new HostValidationError({ message: "Not a session folder" })),
    },
    repoConfig: repoConfigFixture({
      workspaceId: "workspace",
      workspaceName: "Workspace",
      checkouts: [
        {
          runnerId: TEST_RUNNER_ID,
          checkout: { repoPath, worktreeBasePath: options.worktreeBasePath },
        },
      ],
    }),
    taskReader: {
      getTaskMetadata: () =>
        options.taskReadFailure
          ? Effect.fail(options.taskReadFailure)
          : Effect.succeed({
              artifacts: {},
              agentSessions: [
                {
                  runnerId: TEST_RUNNER_ID,
                  externalSessionId: "root",
                  runtimeKind,
                  runtimeProfileId: options.taskSessionProfileId,
                  workingDirectory: options.sessionWorkingDirectory ?? workingDirectory,
                  role: "build",
                  startedAt: "2026-09-10T10:00:00.000Z",
                  selectedModel: null,
                },
              ],
            }),
    },
    worktreeGates: worktreeReads,
    worktreeFiles: {
      resolvePathWithinRoot: () => Effect.die("Unexpected removed-worktree history lookup"),
    },
  });
  return {
    service,
    adapter,
    adapterRegistry,
    deniedToolParts,
    worktreeReads,
    calls,
    callsByProfile,
    setBeforeModels: (read: () => Promise<void>) => {
      beforeModels = read;
    },
    setRuntime: (next: RuntimeInstanceSummary | null) => {
      runtime = next;
    },
    runtime: runtime!,
    setSnapshots: (next: AgentSessionLiveSnapshot[]) => {
      snapshots = next;
    },
  };
};

test("sends the partial Claude catalog of a read to the clients, without the disabled models", async () => {
  const model = (id: string) => ({
    id,
    providerId: "claude",
    providerName: "Claude",
    modelId: id,
    modelName: id,
    variants: [],
  });
  const models = {
    status: "available" as const,
    catalog: { models: [model("opus"), model("haiku")], defaultModelsByProvider: {} },
  };
  const sent: AgentSessionLiveEnvelope[] = [];
  const h = await harness("claude", {
    publishLive: (envelope) => sent.push(envelope),
    readModelPreferences: (_, id) =>
      Effect.succeed({ name: id, disabledModels: [{ providerId: "claude", modelIds: ["haiku"] }] }),
    loadRuntimeCatalog: ({ onPartialCatalog }) =>
      Effect.promise(async () => {
        onPartialCatalog?.({ models });
        await new Promise<void>((resolve) => setImmediate(resolve));
        return { models };
      }),
  });
  const read = { ...workspace, runtimeKind: "claude" as const, workingDirectory: repoPath };
  const complete = await Effect.runPromise(h.service.loadRuntimeCatalog(read));

  expect(complete.models).toMatchObject({ catalog: { models: [{ id: "opus" }] } });
  expect(sent).toEqual([
    {
      type: "runtime_catalog_partial",
      scope: { ...read, runtimeProfileId: "claude" },
      catalog: { models: complete.models! },
    },
  ]);
  await Effect.runPromise(h.service.loadRuntimeCatalog({ ...read, forSubagent: true }));
  expect(sent).toHaveLength(1);
});

test("a fresh workflow session reads its catalog before native session ownership exists", async () => {
  const h = await harness("codex", {
    catalog: {
      runtime: RUNTIME_DESCRIPTORS_BY_KIND.codex,
      models: [
        {
          id: "codex/current",
          providerId: "codex",
          providerName: "Codex",
          modelId: "current",
          modelName: "Current",
          variants: ["low"],
        },
      ],
      defaultModelsByProvider: { codex: "current" },
    },
  });
  const turnPreparation = createSessionTurnPreparation({
    supportsSubagents: Effect.succeed(true),
    taskWorkflows: builtinTaskWorkflows,
    queries: h.service,
    settingsConfig: { readGlobalConfig: () => Effect.succeed(createDefaultGlobalConfig()) },
    settings: savedRepoSettingsReads(
      repoConfigFixture({
        workspaceId: "workspace",
        workspaceName: "Workspace",
        checkouts: [{ runnerId: TEST_RUNNER_ID, checkout: { repoPath } }],
      }),
    ),
    taskReader: {
      getTask: () =>
        Effect.succeed(
          taskCardFixture({
            artifactSummary: emptyArtifactSummary(),
            id: "task-1",
            title: "Fresh task",
            description: "Current host task context",
            status: "open",
            priority: 2,
            issueType: "task",
            createdAt: "2026-10-15T00:00:00Z",
            updatedAt: "2026-10-15T00:00:00Z",
          }),
        ),
    },
  });
  const creation = createSessionCreationPreparation({
    turnPreparation,
    resolveRoot: () => Effect.die("No native session exists before start"),
    policyFor: () => {
      throw new Error("No native session exists before start");
    },
    runtime: {
      forkSession: () => Effect.die("Unexpected fork"),
      startSession: (input) =>
        Effect.sync(() => {
          expect(input.systemPrompt).toContain("Current host task context");
          return {
            runnerId: TEST_RUNNER_ID,
            externalSessionId: "new-root",
            runtimeKind: input.runtimeKind,
            workingDirectory: input.workingDirectory!,
            startedAt: "2026-10-15T00:00:00Z",
            status: "idle" as const,
          };
        }),
    },
  });
  const session = await Effect.runPromise(
    creation.startSession({
      ...workspace,
      runtimeKind: "codex",
      workingDirectory,
      sessionScope: { kind: "workflow", workspaceId: "workspace", taskId: "task-1", role: "spec" },
      model: { providerId: "codex", modelId: "current", variant: "low" },
      systemPrompt: "Old client context",
    }),
  );
  expect(session.externalSessionId).toBe("new-root");
});

test("a No project draft reads its catalog in the data folder, and a session in its own folder", async () => {
  const h = await harness();
  const read = {
    runnerId: TEST_RUNNER_ID,
    workspaceId: NO_PROJECT_WORKSPACE_ID,
    runtimeKind: "opencode" as const,
  };
  const workingDirectory = "/data/session-folders/one";
  await Effect.runPromise(h.service.loadRuntimeCatalog(read));
  await Effect.runPromise(h.service.loadRuntimeCatalog({ ...read, workingDirectory }));
  expect(h.calls).toMatchObject([{ workingDirectory: "/data" }, { workingDirectory }]);
  await expect(
    Effect.runPromise(h.service.loadRuntimeCatalog({ ...read, workingDirectory: "/data" })),
  ).rejects.toThrow("Not a session folder");
});

test("opencode resolves the registered host adapter for a workspace", async () => {
  const h = await harness("opencode");
  await expect(
    Effect.runPromise(
      h.service.loadRuntimeCatalog({
        ...workspace,
        runtimeKind: "opencode",
        workingDirectory: repoPath,
      }),
    ),
  ).resolves.toEqual({
    models: {
      status: "available",
      catalog: { models: [], defaultModelsByProvider: {} },
    },
  });
  expect(h.calls).toMatchObject([
    { ...workspace, runtimeKind: "opencode", workingDirectory: repoPath },
  ]);
});

for (const directory of [repoPath, `${repoPath}/nested`, workingDirectory, "/legacy/repo/task"]) {
  test(`accepts workspace directory ${directory}`, async () => {
    const h = await harness();
    await Effect.runPromise(
      h.service.searchFiles({
        ...workspace,
        runtimeKind: "opencode",
        workingDirectory: directory,
        query: "src",
      }),
    );
    expect(h.calls).toEqual([
      { ...workspace, runtimeKind: "opencode", workingDirectory: directory, query: "src" },
    ]);
  });
}

test("reports a settings read failure before a catalog request reaches the runner", async () => {
  const cause = new HostOperationError({
    operation: "readRepoConfig",
    message: "Database unavailable",
  });
  const service = createServerRuntimeQueryService({
    settingsConfig: { readRepoConfig: () => Effect.fail(cause) },
    reads: unexpectedRuntimeQueries,
    sessionTurns: createMemoryAgentSessionTurnStore().store,
    taskReader: { getTaskMetadata: () => Effect.die(new Error("Unexpected task read")) },
  });
  const error = await Effect.runPromise(
    Effect.flip(
      service.loadRuntimeCatalog({
        ...workspace,
        runtimeKind: "opencode",
        workingDirectory: repoPath,
      }),
    ),
  );
  expect(error.cause).toBe(cause);
  expect(error.failure).toMatchObject({
    code: "request_failed",
    detail: expect.stringContaining("workspace settings"),
  });
});

for (const directory of ["/missing", "/unrelated", "/remote/repository"]) {
  test(`rejects invalid directory ${directory} before dispatch`, async () => {
    const h = await harness();
    const failure = await Effect.runPromise(
      Effect.flip(
        h.service.searchFiles({
          ...workspace,
          runtimeKind: "opencode",
          workingDirectory: directory,
          query: "",
        }),
      ),
    );
    expect(failure.failure.code).toBe(
      directory === "/missing" ? "request_failed" : "scope_mismatch",
    );
    expect(h.calls).toHaveLength(0);
  });
}

for (const runtime of [
  { runtimeKind: "opencode", runtimePolicy: { kind: "opencode" } },
  {
    runtimeKind: "codex",
    runtimePolicy: {
      kind: "codex",
      policy: {
        sandboxMode: "workspace-write",
        approvalPolicy: "on-request",
        approvalsReviewer: "user",
        commandNetworkAccess: false,
        approvalsReviewerApplies: true,
      },
    },
  },
] as const) {
  const { runtimeKind } = runtime;
  for (const worktreeBasePath of [undefined, "/configured/worktrees"]) {
    test(`${runtimeKind} reads legacy sessions when the ${worktreeBasePath === undefined ? "default" : "configured"} worktree base is absent`, async () => {
      const legacyDirectory = "/legacy/repo/task";
      const missingBase = worktreeBasePath ?? "/worktrees/workspace";
      const h = await harness(runtimeKind, {
        sessionWorkingDirectory: legacyDirectory,
        worktreeBasePath,
        canonicalizePath: (path) =>
          path === missingBase || path === "/missing"
            ? Effect.fail(
                new HostOperationError({
                  operation: "filesystem.canonicalize",
                  message: "Worktree base does not exist",
                  cause: Object.assign(new Error("No such directory"), { code: "ENOENT" }),
                }),
              )
            : Effect.succeed(path),
      });
      const historyInput = {
        ...runtime,
        ...workspace,
        workingDirectory: legacyDirectory,
        externalSessionId: "root",
        sessionScope: { kind: "workflow", workspaceId: "workspace", taskId: "task", role: "build" },
      } as const;
      const searchInput = {
        ...workspace,
        runtimeKind,
        workingDirectory: legacyDirectory,
        query: "src",
      };

      expect(await Effect.runPromise(h.service.loadSessionHistory(historyInput))).toEqual([]);
      expect(await Effect.runPromise(h.service.searchFiles(searchInput))).toEqual([]);
      expect(h.calls).toEqual([historyInput, searchInput]);

      const failure = await Effect.runPromise(
        Effect.flip(
          h.service.loadSessionHistory({ ...historyInput, externalSessionId: "unowned" }),
        ),
      );
      expect(failure.failure.code).toBe("scope_mismatch");
      for (const directory of ["/missing", "/unrelated"]) {
        const directoryFailure = await Effect.runPromise(
          Effect.flip(h.service.searchFiles({ ...searchInput, workingDirectory: directory })),
        );
        expect(directoryFailure.failure.code).toBe(
          directory === "/missing" ? "request_failed" : "scope_mismatch",
        );
      }
      expect(h.calls).toHaveLength(2);
    });
  }
}

test("rejects a runtime that is not ready or a mismatched binding without starting another runtime", async () => {
  const h = await harness();
  for (const runtime of [null, { ...h.runtime, runtimeId: "replacement" }]) {
    h.setRuntime(runtime);
    const error = await Effect.runPromise(
      Effect.flip(
        h.service.loadRuntimeCatalog({
          ...workspace,
          runtimeKind: "opencode",
          workingDirectory: repoPath,
        }),
      ),
    );
    expect(error.failure.code).toBe("runtime_unavailable");
    if (runtime === null) {
      expect(error.failure.detail).toBe(
        "The opencode runtime is not ready yet. Wait for the runtime to start, or check Diagnostics.",
      );
    }
  }
  expect(h.calls).toHaveLength(0);
});

test("rejects a read that overlaps replacement and resolves the new adapter on the next read", async () => {
  const h = await harness();
  const entered = Promise.withResolvers<void>();
  const release = Promise.withResolvers<void>();
  h.setBeforeModels(async () => {
    entered.resolve();
    await release.promise;
  });
  const pending = Effect.runPromise(
    Effect.flip(
      h.service.loadRuntimeCatalog({
        ...workspace,
        runtimeKind: "opencode",
        workingDirectory: repoPath,
      }),
    ),
  );
  await entered.promise;
  await Effect.runPromise(h.adapterRegistry.remove("runtime-1"));
  const replacement = createAgentSessionRuntimeAdapterTestDouble(
    { ...h.adapter.binding, runtimeId: "runtime-2" },
    {
      queries: {
        ...unexpectedRuntimeQueries,
        loadRuntimeCatalog: () =>
          Effect.succeed({
            models: {
              status: "available" as const,
              catalog: { models: [], defaultModelsByProvider: { native: "new" } },
            },
          }),
      },
    },
  );
  h.setRuntime({ ...h.runtime, runtimeId: "runtime-2" });
  await Effect.runPromise(h.adapterRegistry.register(replacement));
  release.resolve();
  expect((await pending).failure.code).toBe("runtime_unavailable");
  expect(
    await Effect.runPromise(
      h.service.loadRuntimeCatalog({
        ...workspace,
        runtimeKind: "opencode",
        workingDirectory: repoPath,
      }),
    ),
  ).toEqual({
    models: {
      status: "available",
      catalog: { models: [], defaultModelsByProvider: { native: "new" } },
    },
  });
});

const historyRef = {
  ...workspace,
  workingDirectory,
  runtimeKind: "opencode",
  externalSessionId: "root",
  runtimePolicy: { kind: "opencode" },
} as const;

test.each(["history", "child ancestry", "import inspection"] as const)(
  "OpenCode session reads finish under the host worktree guard: %s",
  async (operation) => {
    const h = await harness();
    const server = createServer((request, reply) => {
      reply.setHeader("access-control-allow-origin", "*");
      reply.setHeader("access-control-allow-headers", "authorization,content-type");
      if (request.method === "OPTIONS") {
        reply.writeHead(204);
        return reply.end();
      }
      const path = new URL(request.url!, "http://127.0.0.1").pathname;
      const respond = (data: JSONType) => {
        reply.writeHead(200, { "content-type": "application/json" });
        reply.end(JSON.stringify(data));
      };
      if (path === "/api/info")
        return respond({ version: "2.0.24", pid: 42, urls: [], paths: { tmp: "/tmp" } });
      if (path.endsWith("/migration/v1")) return respond({ status: "completed" });
      if (path.endsWith("/instructions/entries")) return respond({ data: [] });
      if (path.endsWith("/message"))
        return respond({
          data: [
            {
              id: "msg_retained",
              type: "user",
              time: { created: 1 },
              text: "Retained conversation",
            },
          ],
          cursor: { next: null, prev: null },
        });
      if (path.endsWith("/inbox")) return respond({ data: [] });
      if (path.startsWith("/api/session/")) {
        const id = path.split("/").at(-1)!;
        const data = {
          id,
          projectID: "project-1",
          cost: 0,
          tokens: { input: 0, output: 0, reasoning: 0, cache: { read: 0, write: 0 } },
          time: { created: 1, updated: 2 },
          location: { directory: workingDirectory },
          model: { providerID: "test", id: "test-model" },
        } satisfies Awaited<ReturnType<OpencodeSdkAdapter["readNativeSession"]>>;
        if (id === "cold-child") return respond({ data: { ...data, parentID: "root" } });
        return respond({ data });
      }
      reply.writeHead(500);
      reply.end("Unexpected native request");
    });
    server.listen(0, "127.0.0.1");
    await once(server, "listening");
    const address = z.object({ port: z.number().int().positive() }).parse(server.address());
    const connection = {
      runtimeId: h.runtime.runtimeId,
      endpoint: `http://127.0.0.1:${address.port}`,
      authentication: {
        type: "basic" as const,
        username: "opencode" as const,
        password: "test-password",
      },
    };
    const controller = new OpencodeSdkAdapter(
      connection,
      {
        resolveCreationSettings: async () => ({ defaults: [], role: [] }),
        resolveWorkflowRolePolicy: builtinWorkflowRolePolicy,
      },
      {
        readDirectory: (directory, read) =>
          Effect.runPromise(h.worktreeReads.runWorktreeRead(directory, Effect.promise(read))),
        ensureMcp: async () => {},
        restoreMcp: async () => {},
        awaitGenerationModel: async () => {},
        admitted: () => {},
        projectHistory: () => {
          throw new Error("History must use the prepared runtime");
        },
      },
    );
    // SAFETY: The test stream yields every event. The client type narrows the
    // stream by the requested event types, and the test stream does not filter.
    controller.client.event.subscribe = (({ signal } = {}) => ({
      async *[Symbol.asyncIterator]() {
        const stopped = Promise.withResolvers<void>();
        const stop = () => stopped.resolve();
        signal?.addEventListener("abort", stop, { once: true });
        try {
          yield { id: "connected", type: "server.connected" as const, data: {} };
          await stopped.promise;
        } finally {
          signal?.removeEventListener("abort", stop);
        }
      },
    })) as typeof controller.client.event.subscribe;
    const prepareRuntime = createPrepareOpencodeSessionRuntime({
      ...controller.options,
      createClient: () => controller.client,
      readDirectory: controller.hooks.readDirectory,
      globalConfigDirectory: "/home/user/.config/opencode",
      resolveMcpServerConfig: async () => {
        throw new Error("A native read must not install MCP");
      },
    });
    let runtime: PreparedOpencodeSessionRuntime | undefined;
    try {
      runtime = await prepareRuntime({
        runtimeId: connection.runtimeId,
        runtimeEndpoint: connection.endpoint,
        connection,
      });
      Object.assign(h.adapter.queries, createRuntimeQueryAdapter(runtime.queries));
      if (operation === "import inspection") {
        const importPort = runtime.sessionImport;
        const source = await Effect.runPromise(
          h.worktreeReads
            .runWorktreeRead(
              workingDirectory,
              Effect.promise(() =>
                importPort.inspectSession({
                  ...historyRef,
                  sessionScope: { kind: "repository", workspaceId: "workspace-1" },
                }),
              ),
            )
            .pipe(Effect.timeout("2 seconds")),
        );
        expect(source.metadata).toMatchObject({
          externalSessionId: "root",
          workingDirectory,
          runtimeKind: "opencode",
        });
      } else {
        const history = await Effect.runPromise(
          h.service
            .loadSessionHistory({
              ...historyRef,
              externalSessionId: operation === "child ancestry" ? "cold-child" : "root",
              sessionScope: {
                kind: "workflow",
                workspaceId: "workspace",
                taskId: "task",
                role: "build",
              },
            })
            .pipe(Effect.timeout("2 seconds")),
        );
        expect(history).toMatchObject([
          { messageId: "msg_retained", text: "Retained conversation" },
        ]);
      }
    } finally {
      await runtime?.release();
      controller.close();
      await new Promise<void>((resolve, reject) =>
        server.close((cause) => (cause ? reject(cause) : resolve())),
      );
    }
  },
);

test("adds a live denial that the native history does not keep", async () => {
  const h = await harness();
  const { runtimePolicy: _policy, ...sessionRef } = historyRef;
  h.deniedToolParts.observe({
    type: "transcript_event",
    event: {
      type: "assistant_part",
      externalSessionId: sessionRef.externalSessionId,
      sessionRef,
      timestamp: "2026-09-10T10:01:00.000Z",
      part: {
        kind: "tool",
        messageId: "review:1",
        partId: "review:1",
        callId: "review:1",
        tool: "network",
        toolType: "generic",
        status: "error",
        denial: { source: "auto_review", reason: "Unknown host", riskLevel: "high" },
      },
    },
  });

  const history = await Effect.runPromise(h.service.loadSessionHistory(historyRef));

  expect(history).toEqual([
    expect.objectContaining({
      role: "assistant",
      parts: [expect.objectContaining({ callId: "review:1", denial: expect.anything() })],
    }),
  ]);
});

test("reads cold history without a live snapshot and requires task ownership when scope is supplied", async () => {
  const h = await harness();
  await Effect.runPromise(h.service.loadSessionHistory(historyRef));
  await Effect.runPromise(
    h.service.loadSessionHistory({
      ...historyRef,
      sessionScope: { kind: "workflow", workspaceId: "workspace", taskId: "task", role: "build" },
    }),
  );
  for (const input of [
    {
      ...historyRef,
      externalSessionId: "unowned",
      sessionScope: { kind: "workflow", workspaceId: "workspace", taskId: "task", role: "build" },
    },
    {
      ...historyRef,
      sessionScope: { kind: "workflow", workspaceId: "workspace", taskId: "task", role: "qa" },
    },
  ] as const) {
    expect(
      (await Effect.runPromise(Effect.flip(h.service.loadSessionHistory(input)))).failure.code,
    ).toBe("scope_mismatch");
    const inherited = h.service.loadInheritedHistory(input, {
      firstMessageId: "first",
      prefix: { version: 1, utf8Bytes: 100, digest: "unread" },
      digest: () => {
        throw new Error("Unowned history reached verification");
      },
    });
    expect((await Effect.runPromise(Effect.flip(inherited))).failure.code).toBe("scope_mismatch");
  }
  expect(h.calls).toHaveLength(2);
});

test("fails a task read whose session records the server cannot read", async () => {
  const h = await harness("opencode", {
    taskReadFailure: new HostOperationError({ operation: "task", message: "Task is missing." }),
  });

  const failure = await Effect.runPromise(
    Effect.flip(
      h.service.loadSessionHistory({
        ...historyRef,
        sessionScope: { kind: "workflow", workspaceId: "workspace", taskId: "task", role: "build" },
      }),
    ),
  );

  expect(failure.failure).toMatchObject({
    code: "scope_mismatch",
    operation: "loadSessionHistory",
    detail: "Cannot read this task's session ownership records. Reload the task.",
  });
  expect(failure.cause).toMatchObject({ message: "Task is missing." });
});

test("reads an accepted handoff before its owned task record is saved, in its exact scope", async () => {
  const staged = { ...historyRef, externalSessionId: "staged" };
  const scope = {
    kind: "workflow",
    workspaceId: "workspace",
    taskId: "task",
    role: "build",
  } as const;
  const h = await harness("opencode", {
    isAcceptedHandoffMember: (ref, requested) =>
      agentSessionRefsEqual(ref, staged) && agentSessionScopesEqual(requested, scope),
  });
  expect(
    await Effect.runPromise(h.service.loadSessionHistory({ ...staged, sessionScope: scope })),
  ).toEqual([]);
  const wrongTask = await Effect.runPromise(
    Effect.flip(
      h.service.loadSessionHistory({
        ...staged,
        sessionScope: { ...scope, taskId: "another-task" },
      }),
    ),
  );
  expect(wrongTask.failure.code).toBe("scope_mismatch");
  expect(h.calls).toHaveLength(1);
});

test("Check reads raw history for the exact staged session and rejects a replaced runtime's receipt", async () => {
  const staged = {
    ...historyRef,
    externalSessionId: "staged",
    sessionScope: { kind: "workflow", workspaceId: "workspace", taskId: "task", role: "build" },
  } as const;
  const receipt: AgentSessionHistoryMessage = {
    role: "user",
    state: "read",
    messageId: "native-admission-id",
    timestamp: "2026-09-10T10:00:00.000Z",
    text: "Original native message",
    displayParts: [],
    parts: [],
  };
  let beforeHistory = async () => {};
  const loadSessionHistory = mock<AgentRuntimeQueryAdapterPort["loadSessionHistory"]>(() =>
    Effect.promise(async () => {
      await beforeHistory();
      return [receipt];
    }),
  );
  const h = await harness("opencode", {
    isStagedHandoffMember: (ref) =>
      agentSessionRefsEqual(ref, staged) &&
      agentSessionScopesEqual(ref.sessionScope, staged.sessionScope),
    loadSessionHistory,
  });
  const wrongScope = {
    ...staged,
    sessionScope: { ...staged.sessionScope, taskId: "another-task" },
  };
  const error = await Effect.runPromise(
    Effect.flip(h.service.loadStagedHandoffHistory(wrongScope)),
  );
  expect(error.failure.code).toBe("scope_mismatch");
  expect(loadSessionHistory).not.toHaveBeenCalled();
  expect(await Effect.runPromise(h.service.loadStagedHandoffHistory(staged))).toEqual([receipt]);

  const entered = Promise.withResolvers<void>();
  const release = Promise.withResolvers<void>();
  beforeHistory = async () => {
    entered.resolve();
    await release.promise;
  };
  const pending = Effect.runPromise(Effect.flip(h.service.loadStagedHandoffHistory(staged)));
  await entered.promise;
  try {
    await Effect.runPromise(h.adapterRegistry.remove("runtime-1"));
    await Effect.runPromise(
      h.adapterRegistry.register(
        createAgentSessionRuntimeAdapterTestDouble(
          { ...h.adapter.binding, runtimeId: "runtime-2" },
          {},
        ),
      ),
    );
    h.setRuntime({ ...h.runtime, runtimeId: "runtime-2" });
  } finally {
    release.resolve();
  }
  expect((await pending).failure.code).toBe("runtime_unavailable");
});

test("accepts retained child ancestry backed by an ODT root record", async () => {
  const h = await harness();
  h.setSnapshots([
    {
      ref: { ...historyRef, externalSessionId: "child" },
      parentExternalSessionId: "root",
      activity: "idle",
      title: "Child",
      startedAt: h.runtime.startedAt,
      pendingApprovals: [],
      pendingQuestions: [],
      contextUsage: null,
    },
  ]);
  await Effect.runPromise(
    h.service.loadSessionHistory({
      ...historyRef,
      externalSessionId: "child",
      sessionScope: { kind: "workflow", workspaceId: "workspace", taskId: "task", role: "build" },
    }),
  );
  expect(h.calls).toHaveLength(1);
});

test("rejects retained child ancestry without an ODT ownership record", async () => {
  const h = await harness();
  h.setSnapshots([
    {
      ref: { ...historyRef, externalSessionId: "child" },
      parentExternalSessionId: "unowned-root",
      activity: "idle",
      title: "Child",
      startedAt: h.runtime.startedAt,
      pendingApprovals: [],
      pendingQuestions: [],
      contextUsage: null,
    },
  ]);
  const failure = await Effect.runPromise(
    Effect.flip(
      h.service.loadSessionHistory({
        ...historyRef,
        externalSessionId: "child",
        sessionScope: { kind: "workflow", workspaceId: "workspace", taskId: "task", role: "build" },
      }),
    ),
  );
  expect(failure.failure.code).toBe("scope_mismatch");
  expect(h.calls).toHaveLength(0);
});

test("reports unsupported operations without invoking the native query", async () => {
  const h = await harness("antigravity");
  expect(
    (
      await Effect.runPromise(
        Effect.flip(h.service.loadSessionMcpServers({ ...historyRef, runtimeKind: "antigravity" })),
      )
    ).failure.code,
  ).toBe("unsupported_operation");
  expect(h.calls).toHaveLength(0);
});

test("routes persisted root and child queries to the owning named profile and rejects conflicts", async () => {
  const workflowScope = {
    kind: "workflow",
    workspaceId: "workspace",
    taskId: "task",
    role: "build",
  } as const;
  const bothReady = await harness("opencode", {
    readyProfiles: ["opencode", "opencode-work"],
    savedSessionProfiles: { root: "opencode-work" },
    taskSessionProfileId: "opencode-work",
    isStagedHandoffMember: () => true,
  });

  await Effect.runPromise(bothReady.service.loadSessionHistory(historyRef));
  await Effect.runPromise(
    bothReady.service.loadSessionHistory({
      ...historyRef,
      externalSessionId: "cold-child",
      sessionScope: workflowScope,
    }),
  );
  expect(bothReady.callsByProfile.get("opencode-work")).toEqual(["root", "cold-child"]);
  expect(bothReady.callsByProfile.get("opencode")).toEqual([]);

  for (const externalSessionId of ["root", "cold-child"] as const) {
    const conflict = await Effect.runPromise(
      Effect.flip(
        bothReady.service.loadStagedHandoffHistory({
          ...historyRef,
          runtimeProfileId: "opencode",
          externalSessionId,
          sessionScope: workflowScope,
        }),
      ),
    );
    expect(conflict.failure.code).toBe("scope_mismatch");
    expect(conflict.message).toContain("different runtime profile");
  }

  // Named profile works for a child even when the default profile is unavailable.
  const onlyNamed = await harness("opencode", {
    readyProfiles: ["opencode-work"],
    savedSessionProfiles: { root: "opencode-work" },
    taskSessionProfileId: "opencode-work",
  });
  await Effect.runPromise(
    onlyNamed.service.loadSessionHistory({
      ...historyRef,
      externalSessionId: "cold-child",
      sessionScope: workflowScope,
    }),
  );
  expect(onlyNamed.callsByProfile.get("opencode-work")).toEqual(["cold-child"]);

  // When only the default adapter is ready, a child owned by a named profile names that profile.
  const onlyDefault = await harness("opencode", {
    readyProfiles: ["opencode"],
    savedSessionProfiles: { root: "opencode-work" },
    taskSessionProfileId: "opencode-work",
  });
  const unavailable = await Effect.runPromise(
    Effect.flip(
      onlyDefault.service.loadSessionHistory({
        ...historyRef,
        externalSessionId: "cold-child",
        sessionScope: workflowScope,
      }),
    ),
  );
  expect(unavailable.failure.code).toBe("runtime_unavailable");
  expect(unavailable.message).toContain("opencode-work");
  expect(onlyDefault.callsByProfile.get("opencode")).toEqual([]);
});
