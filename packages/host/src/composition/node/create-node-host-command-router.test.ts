import { invokeHostCommand } from "../../test-support/invoke-host-command";
import { createSqliteSideChatStore } from "../../adapters/sqlite/sqlite-side-chat-store";
import { createSqliteSessionMessageQueueStore } from "../../adapters/sqlite/sqlite-session-message-queue-store";
import { createHostEventBus } from "../../events/host-event-bus";
import { hostErrorResponse } from "../../interface/router/host-invoke-failure";
import { afterEach, describe, expect, test } from "bun:test";
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { mkdir, mkdtemp, readFile, realpath, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import {
  agentChatHandoffResultSchema,
  type AgentChatRef,
  type HandoffLink,
  type HostEventEnvelope,
  hostRuntimeSnapshotSchema,
  mcpBridgeDiscoveryFileSchema,
  workspaceProviderSetupSessionSchema,
} from "@openducktor/contracts";
import { Cause, Deferred, Effect } from "effect";
import type { McpHostBridgeServer } from "../../adapters/mcp/mcp-host-bridge-server";
import { createSourceRuntimeDistribution } from "../../adapters/runtimes/runtime-distribution";
import { HostOperationError } from "../../effect/host-errors";
import { parseJson } from "../../effect/json";
import type { HostEventBusPort } from "../../events/host-event-bus";
import type { RuntimeHealthPort } from "../../ports/runtime-health-port";
import type { RuntimeStartInput, RuntimeStarterPort } from "../../ports/runtime-registry-port";
import { createBrowserEngineTestDouble } from "../../test-support/browser-engine-test-double";
import { createSharedSettingsFixture } from "../../test-support/shared-settings-fixture";
import { createTaskStoreTestDouble } from "../../test-support/task-store-test-double";
import { createDefaultGlobalConfig } from "../../config/global-config";
import type { ProcessInspectorPort } from "../../ports/process-inspector-port";
import type { TerminalPtyPort } from "../../ports/terminal-pty-port";
import type { HostLifecycleLogger } from "../host-lifecycle";
import { createNodeEffectHostCommandRouter } from "./create-node-effect-host-command-router";
import { createNodeHeadlessServer } from "./create-node-headless-server";
import { createNodeHostCommandRouter } from "./create-node-host-command-router-promise";
import { findHostStorageStartupError } from "./shared/host-startup-storage-error";
import type {
  CreateNodeHostCommandRouterInput,
  EffectNodeHostCommandRouter,
} from "./node-host-command-router-types";
import { createLiveSessionFaultLogger } from "./shared/node-host-lifecycle-logger";
import { repoConfigFixture } from "../../test-support/repo-config-fixture";
import {
  openHostDatabaseTestConnection,
  toLegacyGlobalConfig,
} from "../../adapters/sqlite/sqlite-task-store-test-support";
import { createSqliteHostDatabaseManager } from "../../adapters/sqlite/sqlite-task-repository-context";
import { builtinTaskWorkflows } from "../../test-support/task-workflows";
import { createSqliteWorkspaceSessionStore } from "../../adapters/sqlite/sqlite-workspace-session-store";
import { createSqliteRuntimeHandoffStore } from "../../adapters/sqlite/sqlite-runtime-handoffs";
import { handoffChatKey } from "../../application/agent-sessions/runtime-handoff-result";
import { nativeHandoffAdmission } from "./server/native-handoff-admission";
import { workspaceSessionOwnership } from "../../test-support/workspace-session-ownership";
import { TEST_RUNNER_ID } from "../../test-support/runner-id";
import { embeddedRunnerId } from "../../test-support/embedded-runner";
import { Database } from "bun:sqlite";
import { resolveRunnerStorePath } from "../../adapters/sqlite/runner-store/sqlite-runner-store-connection";
import { resolveSqliteHostDatabasePath } from "../../infrastructure/sqlite/sqlite-host-database-path";

const createRuntimeDistribution = () =>
  createSourceRuntimeDistribution(path.resolve(import.meta.dir, "../../../../.."));

type FakeRuntimeStarter = RuntimeStarterPort & {
  starts: RuntimeStartInput[];
  stops: string[];
};

/** Starts an in-memory runtime of each requested kind. */
const createRuntimeStarter = (
  stop: (runtimeId: string) => Effect.Effect<void, HostOperationError> = () => Effect.void,
): FakeRuntimeStarter => {
  const starts: RuntimeStartInput[] = [];
  const stops: string[] = [];
  return {
    starts,
    stops,
    startRuntime: (input) =>
      Effect.sync(() => {
        starts.push(input);
        const runtimeId = `${input.runtimeKind}-${starts.length}`;
        return {
          runtime: {
            kind: input.runtimeKind,
            runtimeId,
            runtimeRoute: { type: "host_service" as const, identity: runtimeId },
            startedAt: "2026-10-03T10:00:00.000Z",
            descriptor: input.descriptor,
          },
          configuredExecutablePath: input.runtimeKind,
          effectiveExecutablePath: `/bin/${input.runtimeKind}`,
          stop: () =>
            Effect.suspend(() => {
              stops.push(runtimeId);
              return stop(runtimeId);
            }),
        };
      }),
  };
};

const unusedRuntimeStarter: RuntimeStarterPort = {
  startRuntime: () => Effect.die("No runtime is enabled in this composition test."),
};

const runtimeHealth: RuntimeHealthPort = {
  readVersion: () => Effect.succeed(null),
  getRuntimeHealth: () =>
    Effect.die(new Error("The runtime health probe must not run in this test.")),
};

const createMcpHostBridge = (): McpHostBridgeServer =>
  ({
    ensureConnection: () =>
      Effect.succeed({
        workspaceId: "workspace-1",
        hostUrl: "http://127.0.0.1:5000",
        hostToken: "test-token",
      }),
    ensureExternalDiscoveryReady: () =>
      Effect.succeed({
        workspaceId: "workspace-1",
        hostUrl: "http://127.0.0.1:5000",
        hostToken: "test-token",
      }),
    status: () => ({
      state: "ready",
      hostUrl: "http://127.0.0.1:5000",
      failure: null,
      updatedAt: "2026-10-03T10:00:00.000Z",
      revision: 1,
    }),
    close: () => Effect.succeed({ baseUrl: null, closed: false }),
  }) satisfies McpHostBridgeServer;

const createEventBus = (): HostEventBusPort => createHostEventBus({ report: () => {} });

const browserEngine = () => Effect.succeed(createBrowserEngineTestDouble().engine);
const terminalPty: TerminalPtyPort = {
  start: () => Effect.die("Terminal PTY is not expected in this composition test."),
};

const processInspector: ProcessInspectorPort = {
  listProcesses: () => Effect.die("Process reads are not expected in this composition test."),
  inspectProcesses: () => Effect.die("Process reads are not expected in this composition test."),
  stopMode: () => Effect.die("Process reads are not expected in this composition test."),
  stopProcess: () => Effect.die("Process stops are not expected in this composition test."),
  readStandardInputs: () => Effect.die("Process reads are not expected in this composition test."),
};

const createLogger = () => {
  const infos: string[] = [];
  const errors: string[] = [];
  const logger: HostLifecycleLogger = {
    error: (message) => Effect.sync(() => errors.push(String(message))),
    info: (message) => Effect.sync(() => infos.push(String(message))),
  };
  return { errors, infos, logger };
};

// Each input gives the process environment, so setup does not start a slow login shell.
const createFailingRouterInput = (): CreateNodeHostCommandRouterInput => ({
  configDirScope: "test",
  mcpBridgeDiscoveryMode: "production",
  onBackgroundFailure: () => Effect.void,
  processEnv: process.env,
  runtimeDistribution: {
    ...createRuntimeDistribution(),
    get mode(): "source" {
      throw new Error("Default port setup failed");
    },
  },
  taskEventPublicationReporter: { report: () => Effect.void },
  terminalPty,
  processInspector,
  processNativeDirectory: "/missing-process-native",
  browserEngine,
});

const createAssemblyFailingRouterInput = (): CreateNodeHostCommandRouterInput => ({
  configDirScope: "test",
  get lifecycleLogger(): HostLifecycleLogger {
    throw new Error("Router assembly failed");
  },
  mcpBridgeDiscoveryMode: "production",
  onBackgroundFailure: () => Effect.void,
  processEnv: process.env,
  runtimeDistribution: createRuntimeDistribution(),
  runtimeStarter: unusedRuntimeStarter,
  taskEventPublicationReporter: { report: () => Effect.void },
  taskStore: createTaskStoreTestDouble({}),
  terminalPty,
  processInspector,
  processNativeDirectory: "/missing-process-native",
  browserEngine,
});

const routerDirectories: string[] = [];
afterEach(async () => {
  for (const directory of routerDirectories.splice(0))
    await rm(directory, { recursive: true, force: true });
});

const createRouter = async (input: {
  configRoot?: string;
  eventBus?: HostEventBusPort;
  logger: HostLifecycleLogger;
  onBackgroundFailure?: CreateNodeHostCommandRouterInput["onBackgroundFailure"];
  /** Enables OpenCode in saved settings and starts it with this starter. */
  runtimeStarter?: RuntimeStarterPort;
  mcpHostBridge?: McpHostBridgeServer;
}) => {
  const configRoot =
    input.configRoot ?? (await mkdtemp(path.join(tmpdir(), "odt-router-storage-")));
  routerDirectories.push(configRoot);
  const routerInput: Parameters<typeof createNodeEffectHostCommandRouter>[0] = {
    configDirScope: "test",
    lifecycleLogger: input.logger,
    mcpBridgeDiscoveryMode: "production",
    mcpHostBridge: input.mcpHostBridge ?? createMcpHostBridge(),
    onBackgroundFailure: input.onBackgroundFailure ?? (() => Effect.void),
    processEnv: { ...process.env, OPENDUCKTOR_CONFIG_DIR: configRoot },
    taskEventPublicationReporter: { report: () => Effect.void },
    runtimeDistribution: createRuntimeDistribution(),
    runtimeHealth,
    runtimeStarter: input.runtimeStarter ?? unusedRuntimeStarter,
    taskStore: createTaskStoreTestDouble({}),
    terminalPty,
    processInspector,
    processNativeDirectory: "/missing-process-native",
    browserEngine,
  };
  if (input.runtimeStarter) {
    const config = createDefaultGlobalConfig();
    config.agentRuntimes.opencode = {
      ...config.agentRuntimes.opencode,
      enabled: true,
      executablePath: "opencode",
    };
    await writeFile(path.join(configRoot, "config.json"), JSON.stringify(config));
  }
  if (input.eventBus) {
    routerInput.eventBus = input.eventBus;
  }
  return Effect.runPromise(createNodeEffectHostCommandRouter(routerInput));
};

describe("createNodeEffectHostCommandRouter", () => {
  test("stages, previews and bounds attachments on the selected runner", async () => {
    const router = await createRouter({ logger: createLogger().logger });
    try {
      const runnerId = await embeddedRunnerId(router);
      const bytes = Buffer.alloc(500_000, 0x71);
      const stage = (base64Data: string) =>
        Effect.runPromise(
          router.dispatch("workspace_stage_local_attachment", {
            runnerId,
            name: "file.txt",
            base64Data,
          }),
        );
      const staged = await stage(bytes.toString("base64"));
      // A relative reference has only the name of the original file.
      for (const name of [staged.path, "file.txt"]) {
        const preview = await Effect.runPromise(router.previewAttachment(runnerId, name));
        expect(Buffer.from(preview.bytes).equals(bytes)).toBe(true);
        expect(preview.name).toEndWith("-file.txt");
      }
      await expect(stage("not base64")).rejects.toThrow("invalid base64");
      await expect(
        Effect.runPromise(router.previewAttachment(runnerId, import.meta.path)),
      ).rejects.toThrow("staged");
      await expect(
        Effect.runPromise(router.previewAttachment(crypto.randomUUID(), staged.path)),
      ).rejects.toThrow("not registered");
    } finally {
      await Effect.runPromise(router.dispose());
    }
  });
  const savedSideChat = async () => {
    const repoPath = await realpath(await mkdtemp(path.join(tmpdir(), "odt-side-chat-directory-")));
    routerDirectories.push(repoPath);
    const configRoot = path.join(repoPath, "config");
    const workspace = { workspaceId: "workspace" };
    const config = createDefaultGlobalConfig();
    config.workspaces[workspace.workspaceId] = repoConfigFixture({
      ...workspace,
      checkouts: [{ runnerId: TEST_RUNNER_ID, checkout: { repoPath } }],
    });
    const fixture = await createSharedSettingsFixture({
      configPath: path.join(configRoot, "config.json"),
      config,
    });
    await fixture.cleanup();
    const manager = createSqliteHostDatabaseManager({
      configDir: configRoot,
      taskWorkflows: builtinTaskWorkflows,
      openConnection: openHostDatabaseTestConnection,
    });
    const store = createSqliteWorkspaceSessionStore({
      contextProvider: manager.withDatabase,
      workspacesProvider: manager.readWorkspaces,
    });
    const sideChats = createSqliteSideChatStore(manager.withDatabase);
    const ownershipScope = workspaceSessionOwnership(workspace);
    const parent = {
      ...workspace,
      kind: "workspace_session",
      sessionId: "parent",
    } satisfies AgentChatRef;
    const session = {
      id: "parent",
      runtimeKind: "codex",
      runnerId: TEST_RUNNER_ID,
      externalSessionId: "native-parent",
      executionTarget: { kind: "local_repo_root", workingDirectory: repoPath },
      roleSnapshot: null,
      selectedModel: null,
      generatedTitle: "Parent",
      manualTitle: null,
      targetBranch: null,
      createdAt: 1,
      updatedAt: 1,
      archivedAt: null,
    } as const;
    try {
      await Effect.runPromise(store.create({ ...workspace, ownershipScope, session }));
      await Effect.runPromise(
        sideChats.create({
          id: "child",
          parent,
          child: { ...parent, sessionId: "child" },
          ownershipScope,
          session: {
            ...session,
            id: "child",
            externalSessionId: "native-child",
            generatedTitle: "Question",
          },
        }),
      );
      await Effect.runPromise(
        sideChats.accept({ ...workspace, id: "child", firstMessageId: "first" }),
      );
      await Effect.runPromise(
        sideChats.create({
          id: "review",
          parent: { ...parent, sessionId: "child" },
          child: { ...parent, sessionId: "review" },
          ownershipScope,
          session: {
            ...session,
            id: "review",
            externalSessionId: "review-native",
            manualTitle: "Review",
            selectedModel: { providerId: "openai", modelId: "test", runtimeKind: "codex" },
          },
          subagent: {
            title: "Review",
            delegation: {
              firstRunId: "first",
              clientRequestId: "once",
              requestFingerprint: "e".repeat(64),
              binding: {
                rolePolicy: { tools: [], readOnly: true },
                mcpTools: [],
                native: [{ kind: "claude", policy: {} }],
              },
            },
          },
        }),
      );
      expect((await Effect.runPromise(store.listActive(workspace))).map((row) => row.id)).toEqual([
        "parent",
      ]);
    } finally {
      await Effect.runPromise(manager.dispose());
    }
    return { configRoot, workspace, parent, session };
  };

  test("offline side chats allow manual titles but need their owner for regeneration and starts", async () => {
    const { configRoot, workspace, parent, session } = await savedSideChat();
    const server = await Effect.runPromise(
      createNodeHeadlessServer({
        configDirScope: "test",
        eventBus: createEventBus(),
        processEnv: { ...process.env, OPENDUCKTOR_CONFIG_DIR: configRoot },
        runtimeDistribution: createRuntimeDistribution(),
        lifecycleLogger: createLogger().logger,
        onBackgroundFailure: () => Effect.void,
        taskEventPublicationReporter: { report: () => Effect.void },
      }),
    );
    try {
      await Effect.runPromise(server.initialize());
      const child = { ...workspace, id: "child" };
      await Effect.runPromise(
        server.dispatch("side_chat_update_title", { ...child, action: "rename", title: "Notes" }),
      );
      for (const request of [
        server.dispatch("side_chat_update_title", { ...child, action: "regenerate" }),
        server.dispatch("side_chat_start", {
          parent: { ...parent, sessionId: ` ${parent.sessionId} ` },
          expectedActive: {
            runtimeKind: session.runtimeKind,
            externalSessionId: session.externalSessionId,
            workingDirectory: session.executionTarget.workingDirectory,
          },
        }),
      ]) {
        expect(await Effect.runPromise(Effect.flip(request))).toMatchObject({
          details: {
            hostInvokeFailure: {
              kind: "runner",
              runnerFailure: { kind: "runner_offline", runnerId: TEST_RUNNER_ID },
            },
          },
        });
      }
      expect(await Effect.runPromise(server.dispatch("side_chats_list", workspace))).toMatchObject([
        { id: "child", record: { manualTitle: "Notes" } },
      ]);
    } finally {
      await Effect.runPromise(server.dispose());
    }
  });

  test("reopens side chats and publishes title changes to the session stream and opted-in links", async () => {
    const { configRoot, workspace, parent } = await savedSideChat();
    const eventBus = createEventBus();
    const router = await createRouter({ configRoot, logger: createLogger().logger, eventBus });
    const events: HostEventEnvelope[] = [];
    const unsubscribe = eventBus.subscribe("openducktor://agent-session-live-event", (event) =>
      events.push(event),
    );
    try {
      const children = await Effect.runPromise(
        invokeHostCommand(router, "side_chats_list", workspace),
      );
      expect(children).toMatchObject([{ id: "child", used: true, parent }]);
      const delegated = await Effect.runPromise(
        invokeHostCommand(router, "subagents_list", workspace),
      );
      expect(delegated).toMatchObject([
        {
          subagentId: "review",
          parent: { ...parent, sessionId: "child" },
          title: "Review",
          child: { ...parent, sessionId: "review" },
        },
      ]);
      expect(JSON.stringify(delegated)).not.toContain("requestFingerprint");
      const input = {
        workspaceId: workspace.workspaceId,
        sessionIds: ["chat:child"],
        limit: 10,
        order: "recent",
      };
      const roots = await Effect.runPromise(
        invokeHostCommand(router, "session_directory_list", input),
      );
      expect(roots.entries).toHaveLength(0);
      const lookup = await Effect.runPromise(
        invokeHostCommand(router, "session_directory_list", { ...input, includeSideChats: true }),
      );
      expect(lookup.entries).toMatchObject([
        { displayName: "Question", sideChat: { id: "child", parentTitle: "Parent" } },
      ]);
      const nested = await Effect.runPromise(
        invokeHostCommand(router, "session_directory_list", {
          ...input,
          includeSideChats: true,
          sessionIds: ["chat:review"],
        }),
      );
      expect(nested.entries).toMatchObject([
        {
          displayName: "Review",
          sideChat: { id: "review", parentTitle: "Question", delegated: true },
        },
      ]);
      await Effect.runPromise(
        invokeHostCommand(router, "side_chat_update_title", {
          ...workspace,
          id: "child",
          action: "rename",
          title: " Follow-up ",
        }),
      );
      expect(events).toMatchObject([
        {
          payload: {
            type: "side_chat_record_changed",
            id: "child",
            record: { record: { manualTitle: "Follow-up" } },
          },
        },
      ]);
      const renamed = await Effect.runPromise(
        invokeHostCommand(router, "session_directory_list", { ...input, includeSideChats: true }),
      );
      expect(renamed.entries).toMatchObject([
        { displayName: "Follow-up", sideChat: { id: "child", parentTitle: "Parent" } },
      ]);
      await Effect.runPromise(
        invokeHostCommand(router, "side_chat_discard_unused", { ...workspace, id: "child" }),
      );
      expect(
        await Effect.runPromise(invokeHostCommand(router, "side_chats_list", workspace)),
      ).toHaveLength(1);
    } finally {
      unsubscribe();
      await Effect.runPromise(router.dispose());
    }
  });

  test("snoozes a chat, lists it, and ends it on wake and on archive with live events", async () => {
    const repoPath = await realpath(await mkdtemp(path.join(tmpdir(), "odt-session-snooze-")));
    routerDirectories.push(repoPath);
    // The archive reads the checkout of the chat.
    await promisify(execFile)("git", ["init", repoPath]);
    const configRoot = path.join(repoPath, "config");
    const workspace = { workspaceId: "workspace" };
    const config = createDefaultGlobalConfig();
    config.workspaces[workspace.workspaceId] = repoConfigFixture({
      ...workspace,
      checkouts: [{ runnerId: TEST_RUNNER_ID, checkout: { repoPath } }],
    });
    const fixture = await createSharedSettingsFixture({
      configPath: path.join(configRoot, "config.json"),
      config,
    });
    await fixture.cleanup();
    const manager = createSqliteHostDatabaseManager({
      configDir: configRoot,
      taskWorkflows: builtinTaskWorkflows,
      openConnection: openHostDatabaseTestConnection,
    });
    const store = createSqliteWorkspaceSessionStore({
      contextProvider: manager.withDatabase,
      workspacesProvider: manager.readWorkspaces,
    });
    const session = {
      id: "chat",
      runtimeKind: "codex",
      runnerId: TEST_RUNNER_ID,
      externalSessionId: "native-chat",
      executionTarget: { kind: "local_repo_root", workingDirectory: repoPath },
      roleSnapshot: null,
      selectedModel: null,
      generatedTitle: "Chat",
      manualTitle: null,
      targetBranch: null,
      createdAt: 1,
      updatedAt: 1,
      archivedAt: null,
    } as const;
    try {
      await Effect.runPromise(
        store.create({
          ...workspace,
          ownershipScope: workspaceSessionOwnership(workspace),
          session,
        }),
      );
    } finally {
      await Effect.runPromise(manager.dispose());
    }
    const eventBus = createEventBus();
    const router = await createRouter({ configRoot, logger: createLogger().logger, eventBus });
    const events: unknown[] = [];
    const unsubscribe = eventBus.subscribe("openducktor://agent-session-live-event", (event) => {
      if (
        event.channel === "openducktor://agent-session-live-event" &&
        event.payload.type === "session_snooze_changed"
      )
        events.push(event.payload);
    });
    const chat = {
      ...workspace,
      kind: "workspace_session",
      sessionId: "chat",
    } satisfies AgentChatRef;
    const wakeAt = Date.now() + 3_600_000;
    try {
      await Effect.runPromise(router.initialize());
      await expect(
        Effect.runPromise(
          invokeHostCommand(router, "session_snooze_set", { chat, wakeAt: Date.now() - 1 }),
        ),
      ).rejects.toThrow("Pick a time in the future.");
      await Effect.runPromise(invokeHostCommand(router, "session_snooze_set", { chat, wakeAt }));
      expect(
        await Effect.runPromise(invokeHostCommand(router, "session_snoozes_list", workspace)),
      ).toEqual([{ chat, snoozedAt: expect.any(Number), wakeAt }]);
      await Effect.runPromise(invokeHostCommand(router, "session_snooze_wake", { chat }));
      await Effect.runPromise(
        invokeHostCommand(router, "session_snooze_set", { chat, wakeAt: null }),
      );
      await Effect.runPromise(
        invokeHostCommand(router, "workspace_session_archive", { ...workspace, sessionId: "chat" }),
      );
      // The archive ends the snooze in the background.
      for (let turn = 0; turn < 50 && events.length < 4; turn++)
        await new Promise<void>((resolve) => setImmediate(resolve));

      expect(events).toMatchObject([
        { runnerId: TEST_RUNNER_ID, workspaceId: "workspace", chat, snooze: { chat, wakeAt } },
        { chat, snooze: null },
        { chat, snooze: { chat, wakeAt: null } },
        { chat, snooze: null },
      ]);
      expect(
        await Effect.runPromise(invokeHostCommand(router, "session_snoozes_list", workspace)),
      ).toEqual([]);
    } finally {
      unsubscribe();
      await Effect.runPromise(router.dispose());
    }
  });

  test("Check confirms a committed handoff after archive removes the chat worktree", async () => {
    const repoPath = await realpath(await mkdtemp(path.join(tmpdir(), "odt-archived-handoff-")));
    const configRoot = path.join(repoPath, "config");
    const workspace = { workspaceId: "workspace" };
    const config = createDefaultGlobalConfig();
    config.workspaces[workspace.workspaceId] = repoConfigFixture({
      ...workspace,
      checkouts: [{ runnerId: TEST_RUNNER_ID, checkout: { repoPath } }],
    });
    const fixture = await createSharedSettingsFixture({
      configPath: path.join(configRoot, "config.json"),
      config,
    });
    await fixture.cleanup();
    const manager = createSqliteHostDatabaseManager({
      configDir: configRoot,
      taskWorkflows: builtinTaskWorkflows,
      openConnection: openHostDatabaseTestConnection,
    });
    const store = createSqliteWorkspaceSessionStore({
      contextProvider: manager.withDatabase,
      workspacesProvider: manager.readWorkspaces,
    });
    routerDirectories.push(repoPath);
    const chat = {
      ...workspace,
      kind: "workspace_session",
      sessionId: "chat",
    } satisfies AgentChatRef;
    const submissionId = "saved-send";
    const worktree = {
      kind: "local_worktree",
      workingDirectory: path.join(repoPath, "removed"),
      branchName: "feature/chat",
      worktreeState: "present",
    } as const;
    const from = {
      runtimeKind: "opencode",
      workingDirectory: worktree.workingDirectory,
      externalSessionId: "source",
    } as const;
    const to = { ...from, runtimeKind: "codex", externalSessionId: "destination" } as const;
    const link: HandoffLink = {
      runnerId: TEST_RUNNER_ID,
      from,
      to,
      firstMessageId: nativeHandoffAdmission.create(
        "codex",
        JSON.stringify([handoffChatKey(chat), submissionId]),
      ),
      partialHistory: false,
    };
    try {
      await Effect.runPromise(
        store.create({
          ...workspace,
          ownershipScope: workspaceSessionOwnership(workspace),
          session: {
            id: chat.sessionId,
            runtimeKind: from.runtimeKind,
            runnerId: TEST_RUNNER_ID,
            externalSessionId: from.externalSessionId,
            executionTarget: worktree,
            roleSnapshot: null,
            selectedModel: null,
            generatedTitle: null,
            manualTitle: null,
            targetBranch: null,
            createdAt: 1,
            updatedAt: 1,
            archivedAt: null,
          },
        }),
      );
      await Effect.runPromise(
        createSqliteRuntimeHandoffStore(manager.withDatabase).commit({
          chat,
          link,
          model: { runtimeKind: "codex", providerId: "openai", modelId: "gpt" },
          contextPrefix: null,
          acceptedAt: 2,
        }),
      );
      await Effect.runPromise(
        store.archive({
          ...workspace,
          sessionId: chat.sessionId,
          archivedAt: 3,
          executionTarget: { ...worktree, worktreeState: "removed" },
        }),
      );
    } finally {
      await Effect.runPromise(manager.dispose());
    }
    const router = await createRouter({ configRoot, logger: createLogger().logger });
    try {
      const checked = agentChatHandoffResultSchema.parse(
        await Effect.runPromise(
          invokeHostCommand(router, "agent_chat_handoff_check", { chat, submissionId }),
        ),
      );
      expect(checked.handoff).toMatchObject({ committed: true, acceptedLink: link });
      const refused = await Effect.runPromise(
        invokeHostCommand(router, "agent_chat_handoff_send", {
          chat,
          submissionId: "new-send",
          expectedActive: to,
          destination: { runtimeKind: "opencode", providerId: "openrouter", modelId: "gpt" },
          parts: [{ kind: "text", text: "do not send" }],
        }),
      );
      expect(refused).toMatchObject({
        nativeOutcome: "not_issued",
        failure: { message: expect.stringContaining("selected chat is unavailable") },
      });
    } finally {
      await Effect.runPromise(router.dispose());
    }
  });

  test("backs up settings and finishes preference migration before startup returns", async () => {
    const configRoot = await mkdtemp(path.join(tmpdir(), "odt-startup-settings-"));
    const configPath = path.join(configRoot, "config.json");
    const config = createDefaultGlobalConfig();
    config.theme = "dark";
    config.git.defaultMergeMethod = "squash";
    const original = JSON.stringify(config, null, 4) + "\n";
    await writeFile(configPath, original);
    const routers = await Promise.all([
      createRouter({ configRoot, logger: createLogger().logger }),
      createRouter({ configRoot, logger: createLogger().logger }),
    ]);
    try {
      const preferences = JSON.parse(await readFile(configPath, "utf8"));
      expect(preferences).toMatchObject({ version: 5, theme: "dark" });
      expect(preferences).not.toHaveProperty("git");
      expect(preferences).not.toHaveProperty("agentRuntimes");
      expect(await readFile(`${configPath}.backup`, "utf8")).toBe(original);
      for (const router of routers) {
        expect(
          await Effect.runPromise(invokeHostCommand(router, "workspace_get_settings_snapshot", {})),
        ).toMatchObject({ theme: "dark", git: { defaultMergeMethod: "squash" } });
      }
      await Effect.runPromise(invokeHostCommand(routers[0]!, "set_theme", { theme: "light" }));
      expect(await readFile(`${configPath}.backup`, "utf8")).toBe(original);
    } finally {
      await Promise.all(routers.map((router) => Effect.runPromise(router.dispose())));
    }
  });

  test("starts with a saved queue whose workspace checkout is missing", async () => {
    const root = await realpath(await mkdtemp(path.join(tmpdir(), "odt-queue-checkout-")));
    routerDirectories.push(root);
    const configRoot = path.join(root, "config");
    const healthyRepoPath = path.join(root, "healthy");
    const missingRepoPath = path.join(root, "missing");
    const healthy = { workspaceId: "healthy" };
    const missing = { workspaceId: "missing" };
    await mkdir(healthyRepoPath);
    const config = createDefaultGlobalConfig();
    config.workspaces[healthy.workspaceId] = repoConfigFixture({
      ...healthy,
      checkouts: [{ runnerId: TEST_RUNNER_ID, checkout: { repoPath: healthyRepoPath } }],
    });
    config.workspaces[missing.workspaceId] = repoConfigFixture({
      ...missing,
      checkouts: [{ runnerId: TEST_RUNNER_ID, checkout: { repoPath: missingRepoPath } }],
    });
    const fixture = await createSharedSettingsFixture({
      configPath: path.join(configRoot, "config.json"),
      config,
    });
    await fixture.cleanup();

    const manager = createSqliteHostDatabaseManager({
      configDir: configRoot,
      taskWorkflows: builtinTaskWorkflows,
      openConnection: openHostDatabaseTestConnection,
    });
    const target = {
      runnerId: TEST_RUNNER_ID,
      workspaceId: missing.workspaceId,
      runtimeKind: "codex" as const,
      workingDirectory: missingRepoPath,
      externalSessionId: "missing-chat",
      sessionScope: { kind: "repository" as const, workspaceId: missing.workspaceId },
    };
    try {
      await Effect.runPromise(
        createSqliteWorkspaceSessionStore({
          contextProvider: manager.withDatabase,
          workspacesProvider: manager.readWorkspaces,
        }).create({
          ...missing,
          ownershipScope: workspaceSessionOwnership(missing),
          session: {
            id: "chat",
            runnerId: TEST_RUNNER_ID,
            runtimeKind: target.runtimeKind,
            externalSessionId: target.externalSessionId,
            executionTarget: { kind: "local_repo_root", workingDirectory: missingRepoPath },
            roleSnapshot: null,
            selectedModel: null,
            generatedTitle: null,
            manualTitle: null,
            targetBranch: null,
            createdAt: 1,
            updatedAt: 1,
            archivedAt: null,
          },
        }),
      );
      await Effect.runPromise(
        createSqliteSessionMessageQueueStore(manager).write({
          target,
          before: { entries: [], pause: null },
          after: {
            entries: [
              {
                submissionId: "pending",
                queuedAt: "2026-10-03T10:00:00.000Z",
                parts: [{ kind: "text", text: "Wait for the checkout." }],
                state: "queued",
                error: null,
                unknownMessageId: null,
              },
            ],
            pause: null,
          },
        }),
      );
    } finally {
      await Effect.runPromise(manager.dispose());
    }

    const router = await createRouter({
      configRoot,
      logger: createLogger().logger,
      eventBus: createEventBus(),
    });
    try {
      await Effect.runPromise(router.initialize());
      expect(
        await Effect.runPromise(
          invokeHostCommand(router, "agent_session_live_attach", {
            runnerId: TEST_RUNNER_ID,
            ...healthy,
          }),
        ),
      ).toMatchObject({ runnerId: TEST_RUNNER_ID, ...healthy, messageQueues: [] });

      await mkdir(missingRepoPath);
      expect(
        await Effect.runPromise(
          invokeHostCommand(router, "agent_session_live_attach", {
            runnerId: TEST_RUNNER_ID,
            ...missing,
          }),
        ),
      ).toMatchObject({
        sessions: [],
        messageQueues: [
          { target, entries: [{ submissionId: "pending", state: "queued" }], pause: null },
        ],
      });
    } finally {
      await Effect.runPromise(router.dispose());
    }
  });

  test("stops on backup failure and resumes without importing shared data again", async () => {
    const configRoot = await mkdtemp(path.join(tmpdir(), "odt-settings-recovery-"));
    const configPath = path.join(configRoot, "config.json");
    const backupPath = `${configPath}.backup`;
    const config = createDefaultGlobalConfig();
    config.git.defaultMergeMethod = "squash";
    const original = JSON.stringify(config);
    await writeFile(configPath, original);
    await mkdir(backupPath);
    const failure = await createRouter({ configRoot, logger: createLogger().logger }).catch(
      (cause: unknown) => cause,
    );
    // Shells show this error in their startup error view.
    expect(findHostStorageStartupError(failure)?.message).toContain(backupPath);
    expect(await readFile(configPath, "utf8")).toBe(original);
    await rm(backupPath, { recursive: true });
    config.git.defaultMergeMethod = "rebase";
    config.theme = "dark";
    const corrected = JSON.stringify(config);
    await writeFile(configPath, corrected);
    const router = await createRouter({ configRoot, logger: createLogger().logger });
    try {
      expect(
        await Effect.runPromise(invokeHostCommand(router, "workspace_get_settings_snapshot", {})),
      ).toMatchObject({ theme: "dark", git: { defaultMergeMethod: "squash" } });
      expect(await readFile(backupPath, "utf8")).toBe(corrected);
      expect(JSON.parse(await readFile(configPath, "utf8")).version).toBe(5);
    } finally {
      await Effect.runPromise(router.dispose());
    }
  });

  // An interrupted rewrite leaves a backup with the same text. A different backup stops startup.
  test("finishes an interrupted settings rewrite and keeps the first backup", async () => {
    const configRoot = await mkdtemp(path.join(tmpdir(), "odt-settings-rewrite-"));
    const configPath = path.join(configRoot, "config.json");
    const config = createDefaultGlobalConfig();
    config.git.defaultMergeMethod = "squash";
    const fixture = await createSharedSettingsFixture({ configPath, config });
    await fixture.cleanup();
    config.git.defaultMergeMethod = "rebase";
    config.theme = "dark";
    const backup = JSON.stringify(config);
    await writeFile(configPath, backup);
    await writeFile(`${configPath}.backup`, backup);
    const router = await createRouter({ configRoot, logger: createLogger().logger });
    try {
      expect(
        await Effect.runPromise(invokeHostCommand(router, "workspace_get_settings_snapshot", {})),
      ).toMatchObject({ theme: "dark", git: { defaultMergeMethod: "squash" } });
      expect(await readFile(`${configPath}.backup`, "utf8")).toBe(backup);
      expect(JSON.parse(await readFile(configPath, "utf8")).version).toBe(5);
    } finally {
      await Effect.runPromise(router.dispose());
    }
  });

  test("only restores sessions for an added or reopened workspace", async () => {
    const root = await realpath(
      await mkdtemp(path.join(tmpdir(), "openducktor-workspace-selection-")),
    );
    const repoPath = path.join(root, "selected");
    const previousRepoPath = path.join(root, "previous");
    const addedRepoPath = path.join(root, "added");
    const closedRepoPath = path.join(root, "closed");
    await Promise.all(
      [repoPath, previousRepoPath, addedRepoPath, closedRepoPath].map((repo) => mkdir(repo)),
    );
    await Promise.all(
      [repoPath, previousRepoPath, addedRepoPath, closedRepoPath].map((repo) =>
        promisify(execFile)("git", ["init", repo]),
      ),
    );
    // Session restoration reads the saved roots and publishes one snapshot for the repository.
    const restored: string[] = [];
    const observations = new Map(
      ["added", "closed"].map((workspaceId) => [workspaceId, Deferred.makeUnsafe<void>()]),
    );
    const config = createDefaultGlobalConfig();
    config.workspaces = {
      previous: repoConfigFixture({
        workspaceId: "previous",
        workspaceName: "Previous",
        checkouts: [{ runnerId: TEST_RUNNER_ID, checkout: { repoPath: previousRepoPath } }],
        agentStudioState: { openTaskIds: [] },
      }),
      selected: repoConfigFixture({
        workspaceId: "selected",
        workspaceName: "Selected",
        checkouts: [{ runnerId: TEST_RUNNER_ID, checkout: { repoPath } }],
        agentStudioState: { openTaskIds: [] },
      }),
      closed: repoConfigFixture({
        workspaceId: "closed",
        workspaceName: "Closed",
        checkouts: [{ runnerId: TEST_RUNNER_ID, checkout: { repoPath: closedRepoPath } }],
        closed: true,
      }),
    };
    config.activeWorkspace = "previous";
    await mkdir(path.join(root, "config"));
    await writeFile(
      path.join(root, "config", "config.json"),
      JSON.stringify(toLegacyGlobalConfig(config)),
    );
    const { logger } = createLogger();
    const router = await Effect.runPromise(
      createNodeEffectHostCommandRouter({
        configDirScope: "test",
        lifecycleLogger: logger,
        eventBus: {
          ...createEventBus(),
          publish: (envelope) => {
            if (
              envelope.channel === "openducktor://agent-session-live-event" &&
              envelope.payload.type === "snapshot"
            ) {
              restored.push(envelope.payload.workspaceId);
              const observed = observations.get(envelope.payload.workspaceId);
              if (observed) Effect.runSync(Deferred.succeed(observed, undefined));
            }
          },
        },
        mcpBridgeDiscoveryMode: "production",
        mcpHostBridge: createMcpHostBridge(),
        onBackgroundFailure: () => Effect.void,
        processEnv: { ...process.env, OPENDUCKTOR_CONFIG_DIR: path.join(root, "config") },
        runtimeDistribution: createRuntimeDistribution(),
        runtimeHealth,
        runtimeStarter: unusedRuntimeStarter,
        taskEventPublicationReporter: { report: () => Effect.void },
        taskStore: createTaskStoreTestDouble({ listTasks: () => Effect.succeed([]) }),
        terminalPty,
        processInspector,
        processNativeDirectory: "/missing-process-native",
        browserEngine,
      }),
    );
    const selected = Effect.runPromiseExit(
      invokeHostCommand(router, "workspace_select", { workspaceId: "selected" }),
    );
    let deadline: ReturnType<typeof setTimeout> | undefined;
    try {
      const result = await Promise.race([
        selected,
        new Promise<"blocked">((resolve) => {
          deadline = setTimeout(() => resolve("blocked"), 500);
        }),
      ]);
      expect(result).not.toBe("blocked");
      expect(result).toMatchObject({
        _tag: "Success",
        value: { workspaceId: "selected", checkouts: [{ checkout: { repoPath } }] },
      });
      expect(
        parseJson(await readFile(path.join(root, "config", "config.json"), "utf8")),
      ).toMatchObject({ activeWorkspace: "selected", version: 5 });
      await Effect.runPromise(invokeHostCommand(router, "set_theme", { theme: "dark" }));
      await Effect.runPromise(
        invokeHostCommand(router, "workspace_reorder", {
          workspaceOrder: ["selected", "previous"],
        }),
      );
      await new Promise<void>((resolve) => setImmediate(resolve));
      expect(restored).toEqual([]);
      const { runners } = await Effect.runPromise(invokeHostCommand(router, "runners_list"));
      const runnerId = runners.find(({ kind }) => kind === "embedded")?.runnerId;
      if (!runnerId) throw new Error("Expected the embedded runner.");
      const setup = workspaceProviderSetupSessionSchema.parse(
        await Effect.runPromise(
          invokeHostCommand(router, "workspace_provider_setup_begin", {
            runnerId,
            kind: "folder",
            repoPath: addedRepoPath,
          }),
        ),
      );
      await Effect.runPromise(
        invokeHostCommand(router, "workspace_provider_setup_commit", {
          setupId: setup.setupId,
          revision: setup.revision,
          workspaceId: "added",
          workspaceName: "Added",
          defaultTargetBranch: { branch: "main" },
          agentDefaults: {},
        }),
      );
      await Effect.runPromise(
        Deferred.await(observations.get("added")!).pipe(Effect.timeout("1 second")),
      );
      await Effect.runPromise(
        invokeHostCommand(router, "workspace_reopen", { workspaceId: "closed" }),
      );
      await Effect.runPromise(
        Deferred.await(observations.get("closed")!).pipe(Effect.timeout("1 second")),
      );
    } finally {
      clearTimeout(deadline);
      await selected;
      await Effect.runPromise(router.dispose());
      await rm(root, { recursive: true, force: true });
    }
    expect(restored).toEqual(["added", "closed"]);
  });

  test("a changed repository folder tells every client to read the workspaces again", async () => {
    const root = await realpath(await mkdtemp(path.join(tmpdir(), "openducktor-folder-change-")));
    const before = path.join(root, "before");
    const after = path.join(root, "after");
    const configRoot = path.join(root, "config");
    await Promise.all([before, after, configRoot].map((directory) => mkdir(directory)));
    await Promise.all([before, after].map((repo) => promisify(execFile)("git", ["init", repo])));
    const config = createDefaultGlobalConfig();
    config.workspaces = {
      alpha: repoConfigFixture({
        workspaceId: "alpha",
        workspaceName: "Alpha",
        checkouts: [{ runnerId: TEST_RUNNER_ID, checkout: { repoPath: before } }],
      }),
    };
    await writeFile(
      path.join(configRoot, "config.json"),
      JSON.stringify(toLegacyGlobalConfig(config)),
    );
    const bindingChanges: Array<boolean | undefined> = [];
    const router = await createRouter({
      configRoot,
      logger: createLogger().logger,
      eventBus: {
        ...createEventBus(),
        publish: (envelope) => {
          if (envelope.channel === "openducktor://runners-changed")
            bindingChanges.push(envelope.payload.bindingsChanged);
        },
      },
    });
    try {
      const { runners } = await Effect.runPromise(invokeHostCommand(router, "runners_list"));
      const runnerId = runners.find(({ kind }) => kind === "embedded")!.runnerId;
      bindingChanges.length = 0;
      await Effect.runPromise(
        invokeHostCommand(router, "workspace_save_settings_snapshot", {
          snapshot: {
            workspaces: {
              alpha: { checkout: { runnerId, expectedRepoPath: before, repoPath: after } },
            },
          },
        }),
      );
      expect(bindingChanges).toContain(true);
    } finally {
      await Effect.runPromise(router.dispose());
      await rm(root, { recursive: true, force: true });
    }
  });

  test("tool catalog requests reach the runtime readiness check", async () => {
    const { logger } = createLogger();
    const router = await createRouter({ logger });
    try {
      const result = await Effect.runPromise(
        invokeHostCommand(router, "agent_runtime_claude_tool_catalog", {
          runnerId: await embeddedRunnerId(router),
          input: { runtimeId: "claude-unavailable" },
        }).pipe(Effect.result),
      );
      expect(result._tag).toBe("Failure");
      if (result._tag === "Failure") {
        // The command runs on the runner, so the client gets the error response of the runner.
        expect(hostErrorResponse(result.failure)).toEqual({
          message: "The Claude runtime is disabled. Turn it on in Settings > Agent runtimes.",
        });
      }
    } finally {
      await Effect.runPromise(router.dispose());
    }
  });

  test("returns synchronous setup faults through the Effect channel", async () => {
    const result = await Effect.runPromise(
      createNodeEffectHostCommandRouter(createFailingRouterInput()).pipe(Effect.result),
    );

    expect(result._tag).toBe("Failure");
    if (result._tag === "Failure") {
      expect(result.failure).toEqual(
        expect.objectContaining({
          _tag: "HostOperationError",
          operation: "host.create-router",
          message: "Default port setup failed",
        }),
      );
    }
  });

  test("returns config directory validation faults through the Effect channel", async () => {
    const result = await Effect.runPromise(
      createNodeEffectHostCommandRouter({
        configDirScope: "test",
        mcpBridgeDiscoveryMode: "production",
        onBackgroundFailure: () => Effect.void,
        processEnv: { OPENDUCKTOR_CONFIG_DIR: "" },
        runtimeDistribution: createRuntimeDistribution(),
        taskEventPublicationReporter: { report: () => Effect.void },
        terminalPty,
        processInspector,
        processNativeDirectory: "/missing-process-native",
        browserEngine,
      }).pipe(Effect.result),
    );

    expect(result._tag).toBe("Failure");
    if (result._tag === "Failure") {
      expect(result.failure).toEqual(
        expect.objectContaining({
          _tag: "HostOperationError",
          operation: "host.create-router",
          message: "OPENDUCKTOR_CONFIG_DIR is set but empty; provide a valid directory path",
        }),
      );
    }
  });

  test("rejects the Promise boundary for synchronous setup faults", async () => {
    const router = createNodeHostCommandRouter(createFailingRouterInput());

    await expect(router).rejects.toThrow("Default port setup failed");
  });

  test("returns synchronous assembly faults through the Effect channel", async () => {
    const result = await Effect.runPromise(
      createNodeEffectHostCommandRouter(createAssemblyFailingRouterInput()).pipe(Effect.result),
    );

    expect(result._tag).toBe("Failure");
    if (result._tag === "Failure") {
      expect(result.failure).toEqual(
        expect.objectContaining({
          _tag: "HostOperationError",
          operation: "host.create-router",
          message: "Router assembly failed",
        }),
      );
    }
  });

  test("publishes development discovery from composition mode despite ambient channel", async () => {
    const configDir = await mkdtemp(path.join(tmpdir(), "openducktor-node-host-discovery-"));
    const { logger } = createLogger();
    const router = await Effect.runPromise(
      createNodeEffectHostCommandRouter({
        configDirScope: "test",
        lifecycleLogger: logger,
        mcpBridgeDiscoveryMode: "development",
        onBackgroundFailure: () => Effect.void,
        processEnv: {
          OPENDUCKTOR_CHANNEL: "production",
          OPENDUCKTOR_CONFIG_DIR: configDir,
          OPENDUCKTOR_DEV_INSTANCE: "browser-0123456789ab",
        },
        runtimeDistribution: createRuntimeDistribution(),
        runtimeStarter: unusedRuntimeStarter,
        taskEventPublicationReporter: { report: () => Effect.void },
        taskStore: createTaskStoreTestDouble({}),
        terminalPty,
        processInspector,
        processNativeDirectory: "/missing-process-native",
        browserEngine,
      }),
    );

    try {
      await Effect.runPromise(router.initialize());

      const payload = mcpBridgeDiscoveryFileSchema.parse(
        parseJson(
          await readFile(
            path.join(
              configDir,
              "runtime",
              "dev-instances",
              "browser-0123456789ab",
              "mcp-bridge.json",
            ),
            "utf8",
          ),
        ),
      );
      expect(payload).toEqual({
        hostToken: expect.any(String),
        hostUrl: expect.stringMatching(/^http:\/\/127\.0\.0\.1:\d+$/),
        pid: process.pid,
      });
      await expect(
        readFile(path.join(configDir, "runtime", "mcp-bridge.json"), "utf8"),
      ).rejects.toMatchObject({ code: "ENOENT" });
    } finally {
      await Effect.runPromise(router.dispose());
      await rm(configDir, { force: true, recursive: true });
    }
  });

  test("writes live-session faults through the error lifecycle logger", async () => {
    const { errors, infos, logger } = createLogger();

    await Effect.runPromise(createLiveSessionFaultLogger(logger)("agent-session-live.fault {...}"));

    expect(errors).toEqual(["agent-session-live.fault {...}"]);
    expect(infos).toEqual([]);
  });

  test("registers the runner of the runner store from its runner.hello", async () => {
    const configRoot = await mkdtemp(path.join(tmpdir(), "odt-router-runner-"));
    const router = await createRouter({ configRoot, logger: createLogger().logger });
    const runnerId = await embeddedRunnerId(router);
    await Effect.runPromise(router.dispose());

    const runnerStore = new Database(resolveRunnerStorePath(configRoot), { readonly: true });
    const hostDatabase = new Database(resolveSqliteHostDatabasePath(configRoot), {
      readonly: true,
    });
    try {
      expect(runnerStore.query("SELECT runner_id AS runnerId FROM runner_identity").all()).toEqual([
        { runnerId },
      ]);
      expect(hostDatabase.query("SELECT runner_id AS runnerId FROM runners").all()).toEqual([
        { runnerId },
      ]);
    } finally {
      runnerStore.close();
      hostDatabase.close();
    }
  });

  test("closes each host resource once, and the host database and the runner store last", async () => {
    const { infos, logger } = createLogger();

    const router = await createRouter({ logger });
    await Effect.runPromise(router.dispose());

    const stops = infos.filter((line) => line.startsWith("Stopped"));
    expect(new Set(stops).size).toBe(stops.length);
    expect(infos.slice(-4)).toEqual([
      "Stopped host database connection",
      "Stopping runner store...",
      "Stopped runner store",
      "OpenDucktor host services stopped",
    ]);
  });

  test("stops the task sync loop during host disposal", async () => {
    const { infos, logger } = createLogger();
    const router = await createRouter({ eventBus: createEventBus(), logger });

    await Effect.runPromise(router.initialize());
    await Effect.runPromise(router.dispose());

    expect(infos).toContain("Stopping task sync loop...");
    expect(infos).toContain("Task sync loop stopped");
    expect(infos).toContain("Stopped task sync loop");
  });

  test("starts enabled runtimes when the MCP host bridge fails to start", async () => {
    const { errors, logger } = createLogger();
    const starter = createRuntimeStarter();
    const router = await createRouter({
      logger,
      runtimeStarter: starter,
      mcpHostBridge: {
        ...createMcpHostBridge(),
        ensureExternalDiscoveryReady: () =>
          Effect.fail(
            new HostOperationError({ operation: "test.bridge", message: "EACCES: discovery file" }),
          ),
      },
    });
    try {
      await Effect.runPromise(router.initialize());
      await waitForRuntimeState(router, "opencode", "ready");

      expect(starter.starts.map((input) => input.runtimeKind)).toEqual(["opencode"]);
      expect(errors).toContain(
        "The OpenDucktor MCP host bridge did not start: EACCES: discovery file",
      );
    } finally {
      await Effect.runPromise(router.dispose());
    }
  });

  test("starts enabled runtimes at host initialization and publishes their status", async () => {
    const { logger } = createLogger();
    const published: HostEventEnvelope[] = [];
    const starter = createRuntimeStarter();
    const router = await createRouter({
      eventBus: { ...createEventBus(), publish: (envelope) => void published.push(envelope) },
      logger,
      runtimeStarter: starter,
    });
    try {
      await Effect.runPromise(router.initialize());
      await waitForRuntimeState(router, "opencode", "ready");

      expect(starter.starts.map((input) => input.runtimeKind)).toEqual(["opencode"]);
      expect(
        published
          .filter((envelope) => envelope.channel === "openducktor://runtime-changed")
          .map((envelope) => envelope.payload),
      ).toContainEqual({
        type: "runtime_changed",
        runnerId: await embeddedRunnerId(router),
        hostInstanceId: expect.any(String),
        status: expect.objectContaining({
          kind: "opencode",
          state: "ready",
          trigger: "host_startup",
          runtimeId: "opencode-1",
        }),
      });
      await expect(
        Effect.runPromise(
          invokeHostCommand(router, "runtime_require", {
            runnerId: await embeddedRunnerId(router),
            runtimeKind: "opencode",
          }),
        ),
      ).resolves.toMatchObject({ kind: "opencode", runtimeId: "opencode-1" });
    } finally {
      await Effect.runPromise(router.dispose());
    }
    expect(starter.stops).toEqual(["opencode-1"]);
  });

  test("disposes host resources when the lifecycle logger rejects", async () => {
    const persistenceError = new Error(
      "openducktor.logs.append failed for /tmp/openducktor-host.log",
    );
    const logger: HostLifecycleLogger = {
      error: () => Effect.fail(persistenceError),
      info: () => Effect.fail(persistenceError),
    };
    const starter = createRuntimeStarter();
    const router = await startRouterWithRuntime(logger, starter);

    const exit = await Effect.runPromiseExit(router.dispose());

    expect(exit._tag).toBe("Failure");
    if (exit._tag === "Failure") {
      expect(
        exit.cause.reasons.filter(Cause.isFailReason).map((reason) => reason.error)[0],
      ).toMatchObject({
        _tag: "HostOperationError",
        cause: persistenceError,
      });
    }
    expect(starter.stops).toEqual(["opencode-1"]);
  });

  test("does not log successful disposal when a shutdown step fails", async () => {
    const { infos, logger } = createLogger();
    const router = await startRouterWithRuntime(logger, createFailingStopStarter());

    const exit = await Effect.runPromiseExit(router.dispose());

    expect(exit._tag).toBe("Failure");
    expect(infos).not.toContain("OpenDucktor host services stopped");
  });

  test("preserves shutdown and lifecycle logging failures together", async () => {
    const persistenceError = new Error("openducktor.logs.append failed");
    const logger: HostLifecycleLogger = {
      error: () => Effect.fail(persistenceError),
      info: () => Effect.fail(persistenceError),
    };
    const router = await startRouterWithRuntime(logger, createFailingStopStarter());

    const exit = await Effect.runPromiseExit(router.dispose());

    expect(exit._tag).toBe("Failure");
    if (exit._tag === "Failure") {
      expect(
        exit.cause.reasons.filter(Cause.isFailReason).map((reason) => reason.error)[0],
      ).toMatchObject({
        _tag: "HostOperationError",
        operation: "host.dispose",
        details: {
          shutdownFailure: expect.objectContaining({
            operation: "host.shutdown",
            message: expect.stringContaining("runtime child is still running"),
          }),
          loggingFailures: [expect.objectContaining({ cause: persistenceError })],
        },
      });
    }
  });
});

const createFailingStopStarter = () =>
  createRuntimeStarter(() =>
    Effect.fail(
      new HostOperationError({
        operation: "test.runtime.stop",
        message: "runtime child is still running",
      }),
    ),
  );

const waitForRuntimeState = async (
  router: EffectNodeHostCommandRouter,
  kind: string,
  state: string,
): Promise<void> => {
  const runnerId = await embeddedRunnerId(router);
  const deadline = Date.now() + 1_000;
  while (Date.now() < deadline) {
    const snapshot = hostRuntimeSnapshotSchema.parse(
      await Effect.runPromise(invokeHostCommand(router, "runtime_status", { runnerId })),
    );
    if (snapshot.runtimes.some((runtime) => runtime.kind === kind && runtime.state === state)) {
      return;
    }
    await new Promise((resolve) => setTimeout(resolve, 5));
  }
  throw new Error(`Timed out waiting for the ${kind} runtime to become ${state}.`);
};

/** Creates a router whose saved settings enable OpenCode, then waits for the startup runtime. */
const startRouterWithRuntime = async (
  logger: HostLifecycleLogger,
  runtimeStarter: RuntimeStarterPort,
): Promise<EffectNodeHostCommandRouter> => {
  const router = await createRouter({ logger, runtimeStarter });
  await Effect.runPromise(router.initialize().pipe(Effect.ignore));
  await waitForRuntimeState(router, "opencode", "ready");
  return router;
};
