import type { SubagentTools } from "../../../application/mcp/odt-mcp-bridge-subagent-tools";
import { createAgentSessionRuntimeAdapterTestDouble } from "../../../test-support/service-test-doubles";
import { createRunnerStoreTestPorts } from "../../../test-support/runner-store-test-doubles";
import { createMachinePathsTestDouble } from "../../../test-support/worktree-bases";
import { afterEach, describe, expect, test } from "bun:test";
import { mkdtemp, readFile, realpath } from "node:fs/promises";
import { request } from "node:http";
import { tmpdir } from "node:os";
import path from "node:path";
import {
  type HostEventEnvelope,
  mcpBridgeDiscoveryFileSchema,
  odtPublishHtmlResultSchema,
  type RepoConfig,
} from "@openducktor/contracts";
import { type McpToolInvokeInput, type OwnerReadInput } from "@openducktor/contracts/runner-link";
import { emptyArtifactSummary } from "@openducktor/workflows/test-support";
import { Effect } from "effect";
import type { JSONType } from "zod";
import {
  bridgeErrorPayload,
  errorMessage,
  type McpHostBridgeError,
} from "../../../application/mcp/mcp-host-bridge-errors";
import {
  createMcpServerRequestHandlers,
  type McpServerRequestHandlers,
} from "../../../interface/runner-link/server/mcp-server-requests";
import {
  connectMcpProcess,
  initializeMcpProcess,
} from "../../../adapters/mcp/test-support/mcp-process-connection";
import { requestJson } from "../../../adapters/mcp/test-support/mcp-host-bridge-test-support";
import { createRemoteHtmlPreviews } from "../../../adapters/runner-link/server-side/remote-browser";
import { createCallerChainResolver } from "../../../application/agent-sessions/caller-chain-resolver";
import { createSavedOwnerResolver } from "../../../application/agent-sessions/saved-owner-resolver";
import {
  createOdtMcpBridgeService,
  createOdtMcpServerTools,
} from "../../../application/mcp/odt-mcp-bridge-service";
import type { WorkspaceRuntimeSessionOwner } from "../../../ports/workspace-session-store-port";
import { repoConfigFixture } from "../../../test-support/repo-config-fixture";
import {
  createRunnerBrowserTestDouble,
  createRunnerMcpBridgeTestDouble,
} from "../../../test-support/runner-machine-test-ports";
import { openRunnerCoreLink } from "../../../test-support/runner-core-link";
import { TEST_RUNNER_ID } from "../../../test-support/runner-id";
import { testRunnerLiveDeps } from "../../../test-support/runner-live-deps";
import { createTestWorktreeBases } from "../../../test-support/worktree-bases";
import { createWorkspaceCheckoutsTestDouble } from "../../../test-support/runner-store-test-doubles";
import { workspaceRecordFixture } from "../../../test-support/workspace-record-fixture";
import { taskCardFixture } from "../../../test-support/task-card-fixture";
import { createTaskServiceTestDouble } from "../../../test-support/task-service-test-double";
import { builtinTaskWorkflows, testWorkspaceWorkflows } from "../../../test-support/task-workflows";
import { removeTestDirectory } from "../../../test-support/temp-directory";
import { unexpectedSessionTools } from "../../../test-support/unexpected-session-tools";
import { createMcpBridgeRunnerServices } from "./mcp-bridge-runner-services";

const run = <A, E>(effect: Effect.Effect<A, E>) => Effect.runPromise(effect);
const TOKEN_HEADER = "x-openducktor-app-token";
const CALLER = { runtime: "opencode", runtimeSessionId: "ses-owner" } as const;

const cleanups: Array<() => Promise<void>> = [];
afterEach(async () => {
  for (const cleanup of cleanups.splice(0).reverse()) await cleanup();
});

const repoConfig: RepoConfig = repoConfigFixture({
  workspaceId: "repo",
  checkouts: [{ runnerId: TEST_RUNNER_ID, checkout: { repoPath: "/repo" } }],
});

const owner: WorkspaceRuntimeSessionOwner = {
  workspaceId: "repo",
  kind: "task",
  taskId: "task-1",
  role: "build",
  runtimeKind: "opencode",
  runtimeProfileId: "opencode",
  externalSessionId: CALLER.runtimeSessionId,
};

const task = taskCardFixture({
  artifactSummary: emptyArtifactSummary(),
  id: "task-1",
  title: "Add login",
  status: "open",
  issueType: "task",
  createdAt: "2026-01-01T00:00:00.000Z",
  updatedAt: "2026-01-01T00:00:00.000Z",
});

/** The task tools of the server, with one task and one owned session. */
const serverToolInput = (saved = owner) => ({
  taskWorkflows: builtinTaskWorkflows,
  workspaceWorkflows: testWorkspaceWorkflows(builtinTaskWorkflows),
  savedOwners: createSavedOwnerResolver({
    runnerId: TEST_RUNNER_ID,
    workspaceSettings: { getLocalRepoConfig: () => Effect.succeed(repoConfig) },
    workspaceSessions: {
      listRuntimeOwners: ({ filter }) =>
        Effect.succeed(
          filter?.externalSessionIds?.includes(saved.externalSessionId) ? [saved] : [],
        ),
    },
  }),
  taskAssetReadService: {
    readBatch: () => Effect.succeed({ kind: "missing" as const, assetIds: [] }),
  },
  taskService: createTaskServiceTestDouble({
    findTask: ({ taskId }) => Effect.succeed(taskId === task.id ? task : null),
    listTaskReferences: () => Effect.succeed([]),
  }),
  workspaceSettingsService: {
    getLocalRepoConfig: () => Effect.succeed(repoConfig),
    listWorkspaces: () => Effect.succeed([workspaceRecordFixture()]),
  },
  sessionTools: {
    ...unexpectedSessionTools,
    list: () => Effect.succeed({ sessions: [], nextCursor: null, total: 0 }),
  },
});

const unexpected = () => Effect.die(new Error("The test runs no Workflow designer tool."));

/** The MCP server requests of the server, with the real task tools. */
const serverRequests = (saved = owner, subagents?: SubagentTools): McpServerRequestHandlers => {
  const tools = { ...serverToolInput(saved), subagents };
  return createMcpServerRequestHandlers({
    bridgeService: createOdtMcpServerTools(tools),
    workflowsService: { invokeForwarded: unexpected },
    savedOwners: tools.savedOwners,
    browserOwners: { requireOwner: () => Effect.void },
  });
};

const readDiscovery = async (discoveryPath: string) =>
  mcpBridgeDiscoveryFileSchema.parse(JSON.parse(await readFile(discoveryPath, "utf8")));

/** Calls a bridge command with the token of the discovery file. */
const postTo = (
  discovery: { hostUrl: string; hostToken: string },
  command: string,
  body: JSONType,
) =>
  requestJson(`${discovery.hostUrl}/invoke/${command}`, {
    method: "POST",
    headers: { [TOKEN_HEADER]: discovery.hostToken },
    body,
  });

type BridgeRunnerOptions = {
  adapters?: typeof liveDeps.adapterRegistry.list;
  /** Replaces server requests, such as `mcp.toolInvoke`, of the real server tools. */
  requests?: Partial<McpServerRequestHandlers>;
};

const liveDeps = testRunnerLiveDeps({
  // SAFETY: the bridge reads only the live session adapters, so it never reads the live state.
  live: {} as Parameters<typeof testRunnerLiveDeps>[0]["live"],
  resolveSessionProfileId: () => Effect.die(new Error("The test resolves no profile.")),
});

/** The live parts of the runner start and stop without work, so the runner phases reach the bridge. */
const bridgeLiveDeps = {
  ...liveDeps,
  autoResume: { ...liveDeps.autoResume, initialize: () => Effect.void },
  composerPredictions: { ...liveDeps.composerPredictions, initialize: () => Effect.void },
  runtimeHost: {
    ...liveDeps.runtimeHost,
    runtime: { ...liveDeps.runtimeHost.runtime, initialize: () => Effect.void },
  },
  stopRuntimes: () => Effect.void,
};

/** A runner core with a real MCP host bridge, over an embedded link to a server. */
const openBridgeRunner = async ({ requests = {}, adapters }: BridgeRunnerOptions = {}) => {
  const root = await realpath(await mkdtemp(path.join(tmpdir(), "openducktor-runner-mcp-")));
  cleanups.push(() => removeTestDirectory(root));
  const discoveryPath = path.join(root, "runtime", "mcp-bridge.json");
  const events: HostEventEnvelope[] = [];
  const forwarded: McpToolInvokeInput[] = [];
  const server = { ...serverRequests(), ...requests };
  const link = await openRunnerCoreLink(
    {
      mcpBridge: createRunnerMcpBridgeTestDouble({
        configured: undefined,
        discoveryPath,
        hostInstanceId: "host-1",
      }),
      browser: createRunnerBrowserTestDouble({ configRoot: root }),
      store: createRunnerStoreTestPorts({
        checkouts: createWorkspaceCheckoutsTestDouble([
          { workspaceId: "repo", repoPath: "/repo", worktreeBasePath: null },
        ]),
      }),
      paths: createMachinePathsTestDouble({
        defaultWorktreeBasePath: () => path.join(root, "worktrees"),
        resolveConfiguredPath: (value: string) => value,
      }),
    },
    () =>
      adapters
        ? {
            ...bridgeLiveDeps,
            adapterRegistry: { ...bridgeLiveDeps.adapterRegistry, list: adapters },
          }
        : bridgeLiveDeps,
    {
      ...server,
      "mcp.toolInvoke": (input, signal, emit) => {
        forwarded.push(input);
        return server["mcp.toolInvoke"](input, signal, emit);
      },
      "settings.repoConfigRead": () => Effect.succeed(repoConfig),
    },
    { onHostEvent: (envelope) => events.push(envelope) },
  );
  cleanups.push(async () => link.close());
  await run(link.runner.invoke("lifecycle.start", {}));
  cleanups.push(() => run(link.runner.invoke("lifecycle.stop", {})).then(() => {}));
  const discovery = await readDiscovery(discoveryPath);
  const post = (command: string, body: JSONType) => postTo(discovery, command, body);
  return { link, discovery, events, forwarded, post };
};

/** The payload of the same call in one process, as the HTTP bridge would send it. */
const inProcessPayload = async (command: string, body: JSONType) => {
  const service = createOdtMcpBridgeService({
    ...serverToolInput(),
    callerChains: createCallerChainResolver({
      runnerId: TEST_RUNNER_ID,
      liveSessions: { list: () => [] },
    }),
    browserAgentTools: { runAgentTool: unexpected },
    browserCallers: { resolve: unexpected },
    sessionHtmlPreviews: { publish: unexpected },
  });
  const call: Effect.Effect<unknown, McpHostBridgeError> =
    command === "odt_mcp_ready"
      ? service.ready(body)
      : command === "odt_read_task" ||
          command === "odt_set_task_artifact" ||
          command === "odt_create_task"
        ? service.invoke(command, body)
        : command === "odt_list_sessions"
          ? service.invokeSessionTool(command, body)
          : Effect.die(new Error(`The test does not run ${command}.`));
  const result = await run(Effect.result(call));
  return result._tag === "Success"
    ? { status: 200, body: result.success }
    : { status: 400, body: bridgeErrorPayload(result.failure, errorMessage(result.failure)) };
};

describe("MCP host bridge of the runner", () => {
  test("requires one live caller, passes the literal launch over the link and blocks native descendant mutations", async () => {
    const active: WorkspaceRuntimeSessionOwner = {
      ...owner,
      runtimeKind: "codex",
      runtimeProfileId: "codex",
      externalSessionId: "parent",
      delegated: true,
    };
    const caller = { runtime: "codex", runtimeSessionId: "parent" };
    const agent = (externalSessionId: string) => ({
      ref: {
        runnerId: TEST_RUNNER_ID,
        workspaceId: "repo",
        runtimeKind: "codex" as const,
        externalSessionId,
        workingDirectory: "/repo",
      },
      title: "Agent",
      startedAt: "2026-02-01T04:05:06Z",
      activity: "running" as const,
      pendingApprovals: [],
      pendingQuestions: [],
      contextUsage: null,
    });
    const adapter = createAgentSessionRuntimeAdapterTestDouble(
      { runtimeId: "runtime", runtimeKind: "codex", runtimeProfileId: "codex" },
      {
        listSnapshots: () =>
          Effect.succeed([
            agent("parent"),
            { ...agent("native"), parentExternalSessionId: "parent" },
          ]),
      },
    );
    const body = {
      workspaceId: "repo",
      clientRequestId: "once",
      prompt: "  /goal review @file  ",
      title: "Look",
      model: { runtimeKind: "claude", providerId: "claude", modelId: "opus" },
    };
    const launches: unknown[] = [];
    const requests = serverRequests(active, {
      odt_start_subagent: (sender, input) => {
        launches.push({ sender, input });
        return Effect.succeed({
          returned: "started",
          runId: "first",
          subagentId: "worker",
          status: "starting",
        });
      },
      odt_get_subagent: unexpected,
      odt_list_subagent_models: unexpected,
      odt_answer_subagent_question: unexpected,
      odt_stop_subagent: unexpected,
    });
    let count = 1;
    const runner = await openBridgeRunner({
      requests,
      adapters: () => Array.from({ length: count }, () => adapter),
    });
    const ready = await runner.post("odt_mcp_ready", {});
    expect(ready.body).toMatchObject({
      toolNames: expect.arrayContaining(["odt_start_subagent", "odt_stop_subagent"]),
    });
    expect((await runner.post("odt_start_subagent", body)).status).toBe(400);
    expect(await runner.post("odt_start_subagent", { ...body, caller })).toMatchObject({
      status: 200,
      body: { returned: "started", runId: "first", subagentId: "worker" },
    });
    const native = { ...caller, runtimeSessionId: "native" };
    const impersonation = await runner.post("odt_start_subagent", { ...body, caller: native });
    expect(impersonation.status).toBe(400);
    expect(JSON.stringify(impersonation.body)).toContain("direct");
    for (count of [0, 2])
      expect((await runner.post("odt_start_subagent", { ...body, caller })).status).toBe(400);
    expect(launches).toEqual([{ sender: { workspaceId: "repo", owner: active }, input: body }]);
    count = 1;
    const denied = await runner.post("odt_create_task", {
      workspaceId: "repo",
      title: "New",
      issueType: "task",
      priority: 1,
      caller: native,
    });
    expect(denied.status).toBe(400);
    expect(JSON.stringify(denied.body)).toContain("subagent cannot change");
  });
  test("keeps the relay caller on its runner and checkout when it lists sessions elsewhere", async () => {
    const { discovery, forwarded } = await openBridgeRunner();
    const connection = await connectMcpProcess(discovery.hostUrl, {
      token: discovery.hostToken,
      env: {
        ODT_RUNTIME_KIND: CALLER.runtime,
        ODT_WORKSPACE_ID: "repo",
        ODT_FORBID_WORKSPACE_ID_INPUT: "true",
        ODT_ALLOWED_TOOLS: "odt_list_sessions,odt_read_task",
      },
    });
    expect(connection.status).toBe(101);
    await initializeMcpProcess(connection);
    const _meta = { "ai.opencode/sessionID": CALLER.runtimeSessionId };
    const listed = await connection.request(1, "tools/call", {
      name: "odt_list_sessions",
      arguments: { workspaceId: "other" },
      _meta,
    });
    expect(listed.result).toMatchObject({ structuredContent: { sessions: [] } });
    expect(forwarded.at(-1)).toMatchObject({
      toolName: "odt_list_sessions",
      workspaceId: "repo",
      body: { workspaceId: "other" },
      caller: { runnerId: TEST_RUNNER_ID, nativeCaller: CALLER, sessionChain: ["ses-owner"] },
    });

    const count = forwarded.length;
    const refused = await connection.request(2, "tools/call", {
      name: "odt_read_task",
      arguments: { workspaceId: "other", taskId: task.id },
      _meta,
    });
    expect(refused.result).toMatchObject({ isError: true });
    expect(forwarded).toHaveLength(count);
  });

  test("publishes its status to the server and stops with the runner", async () => {
    const runner = await openBridgeRunner();
    const { hostUrl } = runner.discovery;

    expect(runner.events).toContainEqual({
      channel: "openducktor://runtime-changed",
      payload: {
        type: "mcp_bridge_changed",
        hostInstanceId: "host-1",
        status: expect.objectContaining({ state: "ready", hostUrl, failure: null }),
      },
    });

    expect(await run(runner.link.runner.invoke("lifecycle.stop", {}))).toEqual({
      failedSteps: [],
      loggingFailure: null,
    });
  });

  test.each([
    ["odt_mcp_ready", {}],
    ["odt_read_task", { workspaceId: "repo", taskId: "task-9" }],
    ["odt_create_task", { workspaceId: "repo", title: "Login", caller: CALLER }],
    // The task check of the server comes before its caller check.
    [
      "odt_set_task_artifact",
      { workspaceId: "repo", taskId: "task-9", code: "notes", caller: CALLER },
    ],
    // The session tools run on the server, which reads the session records.
    ["odt_list_sessions", { workspaceId: "repo", caller: CALLER }],
  ] as const)("forwards %s and answers with the payload of one process", async (command, body) => {
    const runner = await openBridgeRunner();

    expect(await runner.post(command, body)).toEqual(await inProcessPayload(command, body));
    expect(runner.forwarded).toHaveLength(1);
  });

  test("sends the caller chain beside the body, and a rejected caller fails after the input check", async () => {
    const runner = await openBridgeRunner();
    const rejected = { runtime: "opencode", runtimeSessionId: "" };
    const invalidInput = { workspaceId: "repo", taskId: "task-1", caller: rejected };
    const unknownCaller = {
      workspaceId: "repo",
      taskId: "task-1",
      code: "notes",
      caller: { runtime: "opencode", runtimeSessionId: "ses-other" },
    } as const;

    for (const body of [invalidInput, unknownCaller]) {
      const response = await runner.post("odt_set_task_artifact", body);
      expect(response).toEqual(await inProcessPayload("odt_set_task_artifact", body));
      expect(response.status).toBe(400);
    }
    expect(
      JSON.stringify((await runner.post("odt_set_task_artifact", invalidInput)).body),
    ).toContain("code");
    expect(runner.forwarded[0]).toMatchObject({
      toolName: "odt_set_task_artifact",
      workspaceId: "repo",
      body: { workspaceId: "repo", taskId: "task-1" },
      caller: {
        rejected: { issues: [expect.objectContaining({ path: ["caller", "runtimeSessionId"] })] },
      },
    });
    expect(runner.forwarded[1]).toEqual({
      toolName: "odt_set_task_artifact",
      workspaceId: "repo",
      body: { workspaceId: "repo", taskId: "task-1", code: "notes" },
      caller: {
        runnerId: TEST_RUNNER_ID,
        runtimeKind: "opencode",
        nativeCaller: unknownCaller.caller,
        sessionChain: ["ses-other"],
        end: "root",
      },
    });
  });

  test("stops the server work of a forwarded call when its client stops waiting", async () => {
    const started = Promise.withResolvers<void>();
    const interrupted = Promise.withResolvers<void>();
    const runner = await openBridgeRunner({
      requests: {
        "mcp.toolInvoke": () =>
          Effect.sync(() => started.resolve()).pipe(
            Effect.andThen(Effect.never),
            Effect.onInterrupt(() => Effect.sync(() => interrupted.resolve())),
          ),
      },
    });
    const client = request(`${runner.discovery.hostUrl}/invoke/odt_read_task`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        [TOKEN_HEADER]: runner.discovery.hostToken,
      },
    });
    client.on("error", () => {});
    client.end(JSON.stringify({ workspaceId: "repo", taskId: "task-1" }));
    await started.promise;

    client.destroy();

    await interrupted.promise;
  });

  test("answers a forwarded tool with the server-down error when the link is closed", async () => {
    const root = await realpath(await mkdtemp(path.join(tmpdir(), "openducktor-runner-mcp-")));
    cleanups.push(() => removeTestDirectory(root));
    const link = await openRunnerCoreLink({});
    const services = createMcpBridgeRunnerServices({
      link,
      settings: {
        store: { checkouts: createWorkspaceCheckoutsTestDouble() },
        worktreeBases: createTestWorktreeBases(),
      },
      ports: createRunnerMcpBridgeTestDouble({
        configured: undefined,
        discoveryPath: path.join(root, "mcp-bridge.json"),
      }),
      runnerId: TEST_RUNNER_ID,
      liveSessions: { list: () => [] },
      browser: { runAgentTool: unexpected },
      previews: { publish: unexpected },
    });
    await run(services.start());
    cleanups.push(() => run(services.shutdown()));
    const discovery = await readDiscovery(path.join(root, "mcp-bridge.json"));
    link.close();

    const response = await postTo(discovery, "odt_read_task", {
      workspaceId: "repo",
      taskId: "task-1",
    });

    expect(response.status).toBe(400);
    expect(response.body).toMatchObject({
      ok: false,
      error: {
        code: "ODT_HOST_BRIDGE_ERROR",
        message: expect.stringMatching(
          /^The OpenDucktor server is not reachable, so odt_read_task did not run:/,
        ),
      },
    });
    // The runner-local routes still answer.
    expect(await requestJson(`${discovery.hostUrl}/health`)).toEqual({
      status: 200,
      body: { ok: true },
    });
  });

  test("runs the browser tools and odt_publish_html on the runner for the saved owner", async () => {
    const ownerReads: OwnerReadInput[] = [];
    const runner = await openBridgeRunner({
      requests: {
        "owner.read": (input) => {
          ownerReads.push(input);
          return serverRequests()["owner.read"](input, new AbortController().signal, undefined);
        },
      },
    });
    const html = "<!doctype html><main>Ready</main>";

    const published = await runner.post("odt_publish_html", {
      workspaceId: "repo",
      title: "Ready",
      html,
      caller: CALLER,
    });
    expect(published).toMatchObject({ status: 200, body: { htmlPreview: { title: "Ready" } } });
    const listed = await runner.post("odt_browser_list", { workspaceId: "repo", caller: CALLER });
    expect(listed).toMatchObject({ status: 200, body: { content: [{ type: "text" }] } });
    const unmanaged = await runner.post("odt_browser_list", {
      workspaceId: "repo",
      caller: { runtime: "opencode", runtimeSessionId: "ses-other" },
    });
    expect(unmanaged).toMatchObject({
      status: 400,
      body: { error: { details: { browserFailure: { code: "browser_unmanaged_caller" } } } },
    });
    expect(runner.forwarded).toEqual([]);
    expect(ownerReads.filter(({ subject }) => subject === "caller")).toHaveLength(3);

    const { previewId } = odtPublishHtmlResultSchema.parse(published.body).htmlPreview;
    expect(
      await run(
        runner.link.relayCommand("session_html_preview_read", {
          runnerId: TEST_RUNNER_ID,
          workspaceId: "repo",
          previewId,
        }),
      ),
    ).toEqual({ previewId, html, byteSize: Buffer.byteLength(html) });
    await run(createRemoteHtmlPreviews(runner.link.runner).removeWorkspace("repo"));
    await expect(
      run(
        runner.link.relayCommand("session_html_preview_read", {
          runnerId: TEST_RUNNER_ID,
          workspaceId: "repo",
          previewId,
        }),
      ),
    ).rejects.toThrow(`HTML preview '${previewId}' is not available in this workspace.`);
  });
});
