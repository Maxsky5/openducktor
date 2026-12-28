import { afterEach, expect, test } from "bun:test";
import { Database } from "bun:sqlite";
import { mkdir, mkdtemp, realpath, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { type GlobalConfig, repositoryWorkflowId } from "@openducktor/contracts";
import type { SessionFact } from "@openducktor/contracts/runner-link";
import { Effect } from "effect";
import type { McpHostBridgeServer } from "../../adapters/mcp/mcp-host-bridge-server";
import { createSourceRuntimeDistribution } from "../../adapters/runtimes/runtime-distribution";
import { createSqliteJournalStore } from "../../adapters/sqlite/runner-store/sqlite-journal-store";
import { createSqliteRunnerStoreManager } from "../../adapters/sqlite/runner-store/sqlite-runner-store-manager";
import { createSqliteSideChatStore } from "../../adapters/sqlite/sqlite-side-chat-store";
import { createSqliteHostDatabaseManager } from "../../adapters/sqlite/sqlite-task-repository-context";
import { openHostDatabaseTestConnection } from "../../adapters/sqlite/sqlite-task-store-test-support";
import { createSqliteWorkspaceSessionStore } from "../../adapters/sqlite/sqlite-workspace-session-store";
import { agentSessionMessageFingerprint } from "../../domain/agent-session-message-fingerprint";
import { builtinTaskWorkflows } from "../../test-support/task-workflows";
import { workspaceSessionOwnership } from "../../test-support/workspace-session-ownership";
import { createDefaultGlobalConfig } from "../../config/global-config";
import { createHostEventBus } from "../../events/host-event-bus";
import { createRunnerSessionJournal } from "../../infrastructure/runner-link/runner-session-journal";
import { resolveSqliteHostDatabasePath } from "../../infrastructure/sqlite/sqlite-host-database-path";
import { createBrowserEngineTestDouble } from "../../test-support/browser-engine-test-double";
import { initGitRepository } from "../../test-support/git-repository-fixture";
import { repoConfigFixture } from "../../test-support/repo-config-fixture";
import { writeRepositoryWorkflow } from "../../test-support/repository-workflow-file";
import { TEST_RUNNER_ID } from "../../test-support/runner-id";
import { createSharedSettingsFixture } from "../../test-support/shared-settings-fixture";
import { createNodeEffectHostCommandRouter } from "./create-node-effect-host-command-router";
import { openEmbeddedRunnerLink } from "./shared/embedded-runner-link";

const run = Effect.runPromise;
const directories: string[] = [];
afterEach(async () => {
  for (const directory of directories.splice(0))
    await rm(directory, { recursive: true, force: true });
});

const fact = (workingDirectory: string, atMs: number): SessionFact => ({
  kind: "session_activity",
  rootRef: {
    runnerId: TEST_RUNNER_ID,
    workspaceId: "repo",
    runtimeKind: "codex",
    workingDirectory,
    externalSessionId: "native",
  },
  atMs,
});

const unexpected = () => Effect.die("Not expected in this recovery test.");
const mcpHostBridge: McpHostBridgeServer = {
  ensureConnection: unexpected,
  ensureExternalDiscoveryReady: () =>
    Effect.succeed({
      workspaceId: "repo",
      hostUrl: "http://127.0.0.1:5000",
      hostToken: "test-token",
    }),
  status: () => ({
    state: "ready",
    hostUrl: "http://127.0.0.1:5000",
    failure: null,
    updatedAt: "2026-12-23T10:00:00.000Z",
    revision: 1,
  }),
  close: () => Effect.succeed({ baseUrl: null, closed: false }),
};

const start = async (
  configRoot: string,
  overrides: Partial<Parameters<typeof createNodeEffectHostCommandRouter>[0]> = {},
) => {
  const failures: string[] = [];
  const router = await run(
    createNodeEffectHostCommandRouter({
      configDirScope: "test",
      lifecycleLogger: { info: () => Effect.void, error: () => Effect.void },
      mcpBridgeDiscoveryMode: "production",
      mcpHostBridge,
      onBackgroundFailure: (failure) => Effect.sync(() => failures.push(failure.message)),
      processEnv: { ...process.env, OPENDUCKTOR_CONFIG_DIR: configRoot },
      taskEventPublicationReporter: { report: () => Effect.void },
      runtimeDistribution: createSourceRuntimeDistribution(
        path.resolve(import.meta.dir, "../../../../.."),
      ),
      terminalPty: { start: unexpected },
      processNativeDirectory: "/missing-process-native",
      browserEngine: () => Effect.succeed(createBrowserEngineTestDouble().engine),
      ...overrides,
    }),
  );
  return { router, failures };
};

/** Saves a workspace with a checkout on the embedded runner in a new config root. */
const saveWorkspace = async (configure: (config: GlobalConfig) => void = () => {}) => {
  const root = await realpath(await mkdtemp(path.join(tmpdir(), "odt-embedded-recovery-")));
  directories.push(root);
  const configRoot = path.join(root, "config");
  const repoPath = path.join(root, "repo");
  await mkdir(repoPath);
  const config = createDefaultGlobalConfig();
  configure(config);
  config.workspaces.repo = repoConfigFixture({
    workspaceId: "repo",
    checkouts: [{ runnerId: TEST_RUNNER_ID, checkout: { repoPath } }],
  });
  await (
    await createSharedSettingsFixture({ configPath: path.join(configRoot, "config.json"), config })
  ).cleanup();
  return { root, configRoot, repoPath };
};

const embedded = async (router: Awaited<ReturnType<typeof start>>["router"]) =>
  (await run(router.dispatch("runners_list"))).runners.find(({ kind }) => kind === "embedded");

test("a fact that cannot commit starts the host without runner work until a restart replays it", async () => {
  const { configRoot, repoPath } = await saveWorkspace();
  const store = createSqliteRunnerStoreManager({ configRoot });
  const journal = createSqliteJournalStore(store);
  for (const atMs of [1, 2]) await run(journal.append(fact(repoPath, atMs)));
  // An open connection would block the switch to WAL at host start.
  const inDatabase = <A>(use: (database: Database) => A) => {
    const database = new Database(resolveSqliteHostDatabasePath(configRoot));
    try {
      return use(database);
    } finally {
      database.close();
    }
  };
  const cursors = () =>
    inDatabase((db) => db.query("SELECT applied_cursor FROM runner_journal_cursors").values());
  inDatabase((db) =>
    db.run(`CREATE TRIGGER stop_cursor BEFORE INSERT ON runner_journal_cursors
    BEGIN SELECT RAISE(ABORT,'cursor write interrupted'); END;`),
  );
  try {
    // A second start meets the same fault. It must not block the host either.
    for (let attempt = 0; attempt < 2; attempt++) {
      const { router, failures } = await start(configRoot, {
        runtimeStarter: { startRuntime: unexpected },
      });
      try {
        await run(router.initialize());
        const runner = await embedded(router);
        expect(runner?.status).toBe("recovering");
        expect(runner?.reason).toContain("session fact 1");
        const refused = await run(
          Effect.flip(router.dispatch("system_get_platform", { runnerId: TEST_RUNNER_ID })),
        );
        expect(refused.message).toContain("session fact 1");
        expect(refused.message).toContain("restart OpenDucktor");
        // The server data stays readable.
        expect(await run(router.dispatch("workspace_list", {}))).toHaveLength(1);
        expect(failures.join(" ")).toContain("session fact 1");
        expect(cursors()).toEqual([]);
        expect((await run(journal.readAfter(0, 10))).rows).toHaveLength(2);
      } finally {
        await run(Effect.ignore(router.dispose()));
      }
    }

    inDatabase((db) => db.run("DROP TRIGGER stop_cursor"));
    const { router } = await start(configRoot, { runtimeStarter: { startRuntime: unexpected } });
    try {
      await run(router.initialize());
      expect(await embedded(router)).toMatchObject({ status: "online" });
      expect(cursors()).toEqual([[2]]);
      expect(process.platform).toBe(
        await run(router.dispatch("system_get_platform", { runnerId: TEST_RUNNER_ID })),
      );
    } finally {
      await run(router.dispose());
    }
  } finally {
    await run(store.dispose());
  }
});

test("a restart verifies the first side chat message in the native history before it goes online", async () => {
  const { root, configRoot, repoPath } = await saveWorkspace((config) => {
    config.agentRuntimes.claude = {
      ...config.agentRuntimes.claude,
      enabled: true,
      executablePath: process.execPath,
    };
  });
  const claudeConfig = path.join(root, "claude");
  const project = path.join(claudeConfig, "projects", "repo");
  initGitRepository(repoPath, "main");
  await mkdir(project, { recursive: true });
  const workspace = { workspaceId: "repo" };
  const childId = crypto.randomUUID();
  const messageId = crypto.randomUUID();
  const question = "Why does this test fail?";
  await writeFile(
    path.join(project, `${childId}.jsonl`),
    JSON.stringify({
      type: "user",
      uuid: messageId,
      parentUuid: null,
      sessionId: childId,
      cwd: repoPath,
      timestamp: "2026-12-23T10:00:00.000Z",
      message: { role: "user", content: question },
    }) + "\n",
  );
  const manager = createSqliteHostDatabaseManager({
    configDir: configRoot,
    taskWorkflows: builtinTaskWorkflows,
    openConnection: openHostDatabaseTestConnection,
  });
  const ownershipScope = workspaceSessionOwnership(workspace);
  const parent = { ...workspace, kind: "workspace_session", sessionId: "parent" } as const;
  const session = {
    id: "parent",
    runtimeKind: "claude",
    runnerId: TEST_RUNNER_ID,
    externalSessionId: crypto.randomUUID(),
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
  await run(
    createSqliteWorkspaceSessionStore({
      contextProvider: manager.withDatabase,
      workspacesProvider: manager.readWorkspaces,
    }).create({ ...workspace, ownershipScope, session }),
  );
  await run(
    createSqliteSideChatStore(manager.withDatabase).create({
      id: "child",
      parent,
      child: { ...parent, sessionId: "child" },
      ownershipScope,
      session: { ...session, id: "child", externalSessionId: childId, generatedTitle: null },
    }),
  );
  await run(manager.dispose());
  // The host stopped after the runner saved the acceptance and before the server committed it.
  const store = createSqliteRunnerStoreManager({ configRoot });
  const journal = createSqliteJournalStore(store);
  await run(
    journal.append({
      kind: "user_message_accepted",
      ref: {
        runnerId: TEST_RUNNER_ID,
        ...workspace,
        runtimeKind: "claude",
        workingDirectory: repoPath,
        externalSessionId: childId,
      },
      userMessageId: messageId,
      userMessageHash: agentSessionMessageFingerprint(question),
      startedAtMs: 1000,
      model: null,
      titleText: "",
      submissionId: "question",
    }),
  );
  const discovered = {
    displayLabel: "Claude",
    path: process.execPath,
    sourceCategory: "provided_path",
  } as const;
  const { router } = await start(configRoot, {
    eventBus: createHostEventBus({ report: () => {} }),
    runtimeExecutableProbes: {
      antigravity: { probeExecutable: unexpected },
      claude: { probeExecutable: () => Effect.void },
      codex: { probeExecutable: unexpected },
      opencode: { probeExecutable: unexpected },
    },
    toolDiscovery: {
      discoverTool: () => Effect.succeed(discovered),
      resolveTool: () => Effect.succeed(discovered),
      resolveToolPath: () => Effect.succeed("git"),
      validateToolPath: () => Effect.succeed(discovered),
    },
    processEnv: {
      ...process.env,
      OPENDUCKTOR_CONFIG_DIR: configRoot,
      CLAUDE_CONFIG_DIR: claudeConfig,
    },
  });
  try {
    await run(router.initialize());
    expect(await embedded(router)).toMatchObject({ status: "online" });
    expect(await run(router.dispatch("side_chats_list", workspace))).toMatchObject([
      { id: "child", used: true },
    ]);
    expect((await run(journal.readAfter(0, 10))).rows).toEqual([]);
  } finally {
    await run(router.dispose());
    await run(store.dispose());
  }
});

test("a missing journal row holds the cursor and keeps the embedded link open to stop the runner", async () => {
  const pruned: number[] = [];
  const faults: string[] = [];
  const responder = { invoke: async () => ({ result: null }), isCancellable: () => false };
  const link = await openEmbeddedRunnerLink({
    runnerId: TEST_RUNNER_ID,
    appVersion: "1.0.0",
    runnerSide: () => responder,
    serverSide: () => ({
      responder,
      onHostEvent: () => {},
      onHostEventBatch: () => {},
      applySessionFact: () => Effect.void,
    }),
    recovery: {
      admission: { runnerId: TEST_RUNNER_ID, serverId: crypto.randomUUID(), appliedCursor: 0 },
      durable: createRunnerSessionJournal({
        append: () => Effect.succeed(3),
        lastCursor: () => Effect.succeed(2),
        readAfter: () =>
          Effect.succeed({
            lastCursor: 2,
            rows: [{ cursor: 2, factJson: JSON.stringify(fact("/repo", 2)) }],
          }),
        prune: (cursor) => Effect.sync(() => void pruned.push(cursor)),
      }),
      readCommitted: () => Effect.succeed(0),
      onRecoveryFault: (cause) => faults.push(cause.message),
    },
    reportFailure: () => {},
  });
  try {
    await link.startJournal();
    const blocked = await run(Effect.flip(link.serverEnd.awaitJournalApplied(2)));
    expect(blocked.message).toContain("missing session fact 1");
    // A later fact stays durable on the runner and starts no second report.
    await run(link.runnerEnd.journal.append(fact("/repo", 3)));
    expect(faults).toEqual([expect.stringContaining("missing session fact 1")]);
    expect(pruned).toEqual([]);
    expect(
      await run(link.serverEnd.relayCommand("runtime_check", { runnerId: TEST_RUNNER_ID })),
    ).toBeNull();
  } finally {
    link.close();
  }
});

test("a start continues after another host committed and pruned a fact that this host waits for", async () => {
  const configRoot = await mkdtemp(path.join(tmpdir(), "odt-shared-journal-"));
  directories.push(configRoot);
  const openStore = () => {
    const manager = createSqliteRunnerStoreManager({ configRoot });
    return { manager, journal: createSqliteJournalStore(manager) };
  };
  const [other, own] = [openStore(), openStore()];
  const applied: number[] = [];
  const responder = { invoke: async () => ({ result: null }), isCancellable: () => false };
  let committed = 0;
  const link = await openEmbeddedRunnerLink({
    runnerId: TEST_RUNNER_ID,
    appVersion: "1.0.0",
    runnerSide: () => responder,
    serverSide: () => ({
      responder,
      onHostEvent: () => {},
      onHostEventBatch: () => {},
      applySessionFact: (_fact, cursor) => Effect.sync(() => void applied.push(cursor)),
    }),
    recovery: {
      // This host read the committed cursor before the other host saved its fact.
      admission: { runnerId: TEST_RUNNER_ID, serverId: crypto.randomUUID(), appliedCursor: 0 },
      durable: createRunnerSessionJournal(own.journal),
      readCommitted: () => Effect.sync(() => committed),
    },
    reportFailure: (cause) => {
      throw cause;
    },
  });
  try {
    await run(other.journal.append(fact("/repo", 1)));
    committed = 1;
    await run(other.journal.prune(1));

    await link.startJournal();
    await run(link.serverEnd.awaitJournalApplied(await run(link.runnerEnd.journal.lastCursor())));
    expect(applied).toEqual([]);

    // The next fact of this host follows the shared prefix.
    await run(link.runnerEnd.journal.append(fact("/repo", 2)));
    await run(link.serverEnd.awaitJournalApplied(2));
    expect(applied).toEqual([2]);
  } finally {
    link.close();
    await run(other.manager.dispose());
    await run(own.manager.dispose());
  }
});

test("the workspace board adds the trusted workflows of a checkout only while it is the only one", async () => {
  const { configRoot, repoPath } = await saveWorkspace();
  initGitRepository(repoPath, "main");
  await writeRepositoryWorkflow(repoPath);
  const { router } = await start(configRoot);
  const workspaceId = "repo";
  const offered = async (targetRunnerId?: string) => {
    const context = await run(
      router.dispatch("workspace_workflow_get", {
        workspaceId,
        ...(targetRunnerId && { targetRunnerId }),
      }),
    );
    return {
      ids: context.newTaskWorkflows.map(({ id }) => id),
      sources: context.repositorySources,
    };
  };
  try {
    await run(router.initialize());
    const workflowId = repositoryWorkflowId(workspaceId, "design-flow");
    expect((await offered()).ids).not.toContain(workflowId);

    const scope = { workspaceId, runnerId: TEST_RUNNER_ID };
    const review = await run(router.dispatch("workspace_get_shared_repo_settings", scope));
    await run(
      router.dispatch("workspace_set_shared_repo_settings_trust", {
        ...scope,
        expectedRepoPath: repoPath,
        decision: {
          kind: "trust",
          reviewRevision: review.reviewRevision,
          commandsDigest: review.commands.digest,
        },
      }),
    );
    const only = await offered();
    expect(only.ids).toContain(workflowId);
    expect(only.sources?.[workflowId]?.runnerId).toBe(TEST_RUNNER_ID);

    const database = new Database(resolveSqliteHostDatabasePath(configRoot));
    try {
      const other = crypto.randomUUID();
      database
        .query("INSERT INTO runners(runner_id, kind, display_name) VALUES (?, 'remote', 'Studio')")
        .run(other);
      database
        .query("INSERT INTO workspace_runners(workspace_id, runner_id) VALUES (?, ?)")
        .run(workspaceId, other);
      expect((await offered()).ids).not.toContain(workflowId);
      expect((await offered(TEST_RUNNER_ID)).ids).toContain(workflowId);
      // A revoked runner supplies nothing, so the other checkout is the only one again.
      database.query("UPDATE runners SET revoked_at_ms = 1 WHERE runner_id = ?").run(other);
      expect((await offered()).ids).toContain(workflowId);
    } finally {
      database.close();
    }
  } finally {
    await run(router.dispose());
  }
});
