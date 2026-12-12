import { describe, expect, test } from "bun:test";
import type { CodexAppServerRequestResult } from "@openducktor/contracts";
import {
  createRuntimeStreamSubscription,
  flushCodexAdapterWork,
  makeRuntimeSummary,
  RecordingTransport,
  testManagedMcpServer,
  testWorkflowRolePolicy,
  TEST_RUNNER_ID,
} from "./codex-app-server-adapter.test-harness";
import type { CodexMcpNotification } from "./codex-asset-events";
import { CodexAppServerAdapter } from "./index";
import type { CodexJsonRpcRequest } from "./types";

class AssetTransport extends RecordingTransport {
  async request(request: CodexJsonRpcRequest): Promise<CodexAppServerRequestResult> {
    if (request.method === "mcpServerStatus/list") {
      this.calls.push(request);
      return request.params.cursor
        ? { data: [{ name: "second", runtimeStatus: "connected" }], nextCursor: null }
        : { data: [{ name: "first", runtimeStatus: "starting" }], nextCursor: "page-2" };
    }
    return super.request(request);
  }
}

const createAdapter = () => {
  const transport = new AssetTransport("runtime-live", false);
  const stream = createRuntimeStreamSubscription();
  const adapter = new CodexAppServerAdapter({
    resolveWorkflowRolePolicy: testWorkflowRolePolicy,
    resolveManagedMcpServer: testManagedMcpServer,
    directoriesMatch: async (left, right) => left === right,
    runtime: makeRuntimeSummary("runtime-live"),
    transportFactory: () => transport,
    subscribeEvents: stream.subscribeEvents,
  });
  return { adapter, transport, stream };
};

const catalogSkillReloads = (transport: RecordingTransport) =>
  transport.calls.flatMap((call) =>
    call.method === "skills/list" ? [call.params.forceReload ?? false] : [],
  );

describe("CodexAppServerAdapter agent assets", () => {
  test("reads the skill folders of each folder again once after a reload request", async () => {
    const { adapter, transport } = createAdapter();
    const input = {
      runnerId: TEST_RUNNER_ID,
      workspaceId: "repo",
      runtimeKind: "codex",
      workingDirectory: "/repo",
    } as const;
    const worktree = { ...input, workingDirectory: "/worktrees/task" } as const;

    await adapter.loadRuntimeCatalog(input);
    adapter.requestSkillCatalogReload("runtime-live");
    await adapter.listAssetSkills("runtime-live", ["/repo"]);
    await adapter.loadRuntimeCatalog(input);
    await adapter.loadRuntimeCatalog(input);
    await adapter.loadRuntimeCatalog(worktree);

    expect(catalogSkillReloads(transport)).toEqual([false, true, true, false, true]);
  });

  test("reads every MCP status page of a thread", async () => {
    const { adapter, transport } = createAdapter();

    const servers = await adapter.listMcpServerStatuses("runtime-live", "thread-1");

    expect(servers.map((server) => server.name)).toEqual(["first", "second"]);
    expect(
      transport.calls.flatMap((call) =>
        call.method === "mcpServerStatus/list" ? [call.params] : [],
      ),
    ).toEqual([
      { cursor: null, threadId: "thread-1", detail: "toolsAndAuthOnly" },
      { cursor: "page-2", threadId: "thread-1", detail: "toolsAndAuthOnly" },
    ]);
  });

  test("starts a read-only ephemeral thread, passes its MCP notices to the asset listener, and releases it", async () => {
    const { adapter, transport, stream } = createAdapter();
    const received: CodexMcpNotification[] = [];
    const unsubscribe = await adapter.subscribeMcpNotifications("runtime-live", {
      onNotification: (notification) => received.push(notification),
      onRuntimeStopped: () => {},
    });

    const threadId = await adapter.startAssetThread("runtime-live", "/repo");
    const start = transport.calls.find((call) => call.method === "thread/start");
    expect(start?.params).toMatchObject({
      cwd: "/repo",
      ephemeral: true,
      approvalPolicy: "never",
      sandbox: "read-only",
    });

    stream.emitNotification({
      method: "mcpServer/startupStatus/updated",
      params: { threadId, name: "docs", status: "ready", error: null },
    });
    await flushCodexAdapterWork();
    expect(received.map((notification) => notification.method)).toEqual([
      "mcpServer/startupStatus/updated",
    ]);

    unsubscribe();
    await adapter.releaseAssetThread("runtime-live", threadId);
    expect(transport.calls.at(-1)).toEqual({
      method: "thread/unsubscribe",
      params: { threadId },
    });
  });
});
