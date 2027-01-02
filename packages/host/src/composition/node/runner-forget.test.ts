import { Database } from "bun:sqlite";
import { expect, onTestFinished, test } from "bun:test";
import { createHash } from "node:crypto";
import { mkdir, mkdtemp, realpath, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import type { RunnersListResult } from "@openducktor/contracts";
import { Effect } from "effect";
import { createSqliteJournalStore } from "../../adapters/sqlite/runner-store/sqlite-journal-store";
import { createSqliteRunnerStoreManager } from "../../adapters/sqlite/runner-store/sqlite-runner-store-manager";
import { insertRawTask } from "../../adapters/sqlite/sqlite-task-store-test-support";
import { createDefaultGlobalConfig } from "../../config/global-config";
import { createHostEventBus } from "../../events/host-event-bus";
import { createInMemoryLinkTransport } from "../../infrastructure/runner-link/in-memory-link-transport";
import { resolveSqliteHostDatabasePath } from "../../infrastructure/sqlite/sqlite-host-database-path";
import { RunnerConnectionError, type RunnerConnectorPort } from "../../ports/runner-connector-port";
import { createAgentSessionRecord } from "../../ports/task-store-port-contract-fixtures";
import { createBrowserEngineTestDouble } from "../../test-support/browser-engine-test-double";
import { initGitRepository } from "../../test-support/git-repository-fixture";
import { repoConfigFixture } from "../../test-support/repo-config-fixture";
import { TEST_RUNNER_ID } from "../../test-support/runner-id";
import { createSharedSettingsFixture } from "../../test-support/shared-settings-fixture";
import { createNodeEffectHostCommandRouter } from "./create-node-effect-host-command-router";
import { createNodeStandaloneRunner } from "./create-node-standalone-runner";

const run = Effect.runPromise;
const serverUrl = "https://server.example";
const unexpected = () => Effect.die("Not expected in this test.");

const machineInput = (configRoot: string, failures: string[], logged: string[] = []) => ({
  configDirScope: "test" as const,
  lifecycleLogger: {
    info: () => Effect.void,
    error: (message: string) => Effect.sync(() => void logged.push(message)),
  },
  mcpBridgeDiscoveryMode: "production" as const,
  onBackgroundFailure: (failure: Error) => Effect.sync(() => void failures.push(failure.message)),
  processEnv: { ...process.env, OPENDUCKTOR_CONFIG_DIR: configRoot },
  runtimeStarter: { startRuntime: unexpected },
  terminalPty: { start: unexpected },
  processNativeDirectory: "/missing-process-native",
  browserEngine: () => Effect.succeed(createBrowserEngineTestDouble().engine),
});

/** Two real hosts share one root. The first one listens for a real standalone runner. */
const setup = async () => {
  const root = await realpath(await mkdtemp(path.join(tmpdir(), "odt-forget-")));
  const cleanups: (() => void | Promise<void>)[] = [
    () => rm(root, { recursive: true, force: true }),
  ];
  onTestFinished(async () => {
    for (const cleanup of cleanups.reverse()) await cleanup();
  });
  const configRoot = path.join(root, "server");
  const laptopRoot = path.join(root, "laptop");
  const folders = {
    desktop: path.join(root, "desktop-repo"),
    laptop: path.join(root, "laptop-repo"),
    moved: path.join(root, "moved-repo"),
  };
  for (const folder of Object.values(folders)) {
    await mkdir(folder);
    initGitRepository(folder, "main");
  }
  const config = createDefaultGlobalConfig();
  config.workspaces.repo = repoConfigFixture({
    workspaceId: "repo",
    checkouts: [{ runnerId: TEST_RUNNER_ID, checkout: { repoPath: folders.desktop } }],
  });
  const configPath = path.join(configRoot, "config.json");
  await (await createSharedSettingsFixture({ configPath, config })).cleanup();

  const failures: string[] = [];
  const logged: string[] = [];
  const openHost = async () => {
    const eventBus = createHostEventBus({ report: () => {} });
    const lists: (RunnersListResult & { bindingsChanged?: boolean | undefined })[] = [];
    const waiting = new Set<() => void>();
    eventBus.subscribe("openducktor://runners-changed", (event) => {
      if (event.channel !== "openducktor://runners-changed") return;
      lists.push(event.payload);
      for (const check of waiting) check();
    });
    const router = await run(
      createNodeEffectHostCommandRouter({
        ...machineInput(configRoot, failures, logged),
        eventBus,
        taskEventPublicationReporter: { report: () => Effect.void },
      }),
    );
    cleanups.push(() => run(router.dispose()));
    await run(router.initialize());
    const frames: string[] = [];
    router.taskEventStream.subscribe({ cursor: null }, (frame) => {
      frames.push(frame.type);
    });
    const until = (ready: (list: (typeof lists)[number]) => boolean) =>
      new Promise<void>((resolve) => {
        const check = () => {
          const last = lists.at(-1);
          if (!last || !ready(last)) return;
          waiting.delete(check);
          resolve();
        };
        waiting.add(check);
        check();
      });
    return { router, lists, frames, until, eventBus };
  };
  const host = await openHost();
  const sibling = await openHost();
  const listener = host.router.runnerNetwork.listen(serverUrl, (cause) =>
    failures.push(String(cause)),
  );
  cleanups.push(() => listener.close());
  const { serverId } = host.router.runnerNetwork;

  const refused = (cause: Error) =>
    new RunnerConnectionError({ message: cause.message, retryable: false });
  const connector: RunnerConnectorPort = {
    endpoint: (url) => Effect.succeed({ serverUrl: url, allowHttp: false }),
    discover: () => Effect.succeed(serverId),
    redeem: (_endpoint, token, registration) =>
      listener.redeem(token, registration).pipe(Effect.mapError(refused)),
    connect: (_binding, credential) =>
      listener.admit(credential).pipe(
        Effect.map((admission) => {
          const [serverEnd, runnerEnd] = createInMemoryLinkTransport();
          admission.open(serverEnd);
          return runnerEnd;
        }),
        Effect.mapError(refused),
      ),
  };
  let secret: string | null = null;
  const startLaptop = async (token?: string) => {
    const runner = await run(
      createNodeStandaloneRunner({
        ...machineInput(laptopRoot, failures),
        connector,
        status: () => {},
        ...(token && { server: serverUrl, token }),
        openPersistence: async () => ({
          load: async () => secret,
          save: async (value: string) => {
            secret = value;
          },
          delete: async () => {
            secret = null;
            return true;
          },
        }),
      }),
    );
    cleanups.push(() => run(Effect.ignore(runner.dispose())));
    // The fiber of the link stops with the runner.
    run(runner.stopped).catch(() => {});
    await host.until(({ runners }) =>
      runners.some((row) => row.runnerId === runner.runnerId && row.status === "online"),
    );
    return runner;
  };
  const inDatabase = <A>(use: (database: Database) => A) => {
    const database = new Database(resolveSqliteHostDatabasePath(configRoot));
    try {
      database.run("PRAGMA foreign_keys = ON");
      return use(database);
    } finally {
      database.close();
    }
  };
  return {
    host,
    sibling,
    failures,
    logged,
    folders,
    laptopRoot,
    configPath,
    startLaptop,
    inDatabase,
    databasePath: resolveSqliteHostDatabasePath(configRoot),
  };
};

test("a forgotten machine frees its tasks and workspaces, and can come back as a new runner", async () => {
  const { host, sibling, folders, startLaptop, inDatabase, ...paths } = await setup();
  const { databasePath, laptopRoot, configPath, failures, logged } = paths;
  const { dispatch } = host.router;
  const issueToken = () => run(dispatch("runner_token_create", {}));
  const laptop = await startLaptop((await issueToken()).token);
  const { runnerId } = laptop;
  const scope = { workspaceId: "repo" };
  const attach = (repoPath: string) =>
    run(
      dispatch("workspace_checkout_attach", {
        runnerId,
        ...scope,
        source: { kind: "folder", repoPath },
      }),
    );
  await attach(folders.laptop);
  const model = { runtimeKind: "codex", providerId: "openai", modelId: "gpt-5" } as const;
  const exceptions = [
    { type: "choices", runnerId, models: [model], enabled: false },
    { type: "default", runnerId, slot: { kind: "default" }, model },
  ] as const;
  for (const edit of exceptions) await run(host.router.dispatch("model_settings_update", { edit }));
  const shared = await run(
    host.router.dispatch("model_settings_update", {
      edit: { type: "choices", runnerId: null, models: [model], favorite: true },
    }),
  );
  if (shared.status !== "saved") throw new Error("The host did not save the favorite.");
  expect(shared.settings.levels.map((level) => level.runnerId).sort()).toEqual(
    [null, runnerId].sort(),
  );

  const session = {
    ...createAgentSessionRecord({ externalSessionId: "lost-native", role: "build" }),
    runnerId,
    workingDirectory: folders.laptop,
  };
  for (const id of ["close", "reset", "delete", "start"]) {
    insertRawTask({
      databasePath,
      workspaceId: "repo",
      taskId: id,
      status: "in_progress",
      agentSessionsJson: JSON.stringify([{ ...session, externalSessionId: `${id}-native` }]),
    });
  }
  inDatabase((database) => database.query("update tasks set runner_id = ?").run(runnerId));

  // The machine disappears, and the owner revokes its access.
  await run(laptop.dispose());
  await run(dispatch("runner_revoke", { targetRunnerId: runnerId }));
  const close = (taskId: string) =>
    run(dispatch("task_close", { ...scope, taskId, removeWorktree: true }));
  const bothWays = /Reconnect the same runner.*or forget it/;
  await expect(close("close")).rejects.toThrow(bothWays);
  await expect(run(dispatch("workspace_close", scope))).rejects.toThrow(bothWays);

  expect(await run(dispatch("runner_forget_preview", { targetRunnerId: runnerId }))).toEqual({
    workspaces: 1,
    tasks: 4,
    sessions: 4,
  });
  const frames = [host.frames.length, sibling.frames.length];
  // The forget removes unused Azure DevOps connections. It succeeds when it cannot read them.
  const index = path.join(
    path.dirname(configPath),
    "credentials/azure-devops/workspace-scopes",
    createHash("sha256").update("repo").digest("hex"),
  );
  await mkdir(index, { recursive: true });
  await writeFile(path.join(index, "damaged.json"), "{");
  await run(dispatch("runner_forget", { targetRunnerId: runnerId }));
  await rm(index, { recursive: true });
  expect(logged.splice(0)).toEqual([
    expect.stringContaining(
      "Could not remove the unused Azure DevOps connections of workspace repo:",
    ),
  ]);
  expect((await run(host.router.dispatch("model_settings_read"))).levels).toEqual([
    { runnerId: null, choices: [{ ...model, favorite: true }], agentDefaults: {} },
  ]);

  for (const [index, instance] of [host, sibling].entries()) {
    await instance.until(({ runners }) => !runners.some((row) => row.runnerId === runnerId));
    expect(instance.lists.at(-1)?.bindingsChanged).toBe(true);
    expect(instance.frames.slice(frames[index])).toEqual(["snapshot_required"]);
    const tasks = await run(instance.router.dispatch("tasks_list", scope));
    expect(tasks.map((task) => [task.runnerId, task.pendingRunnerId])).toEqual(
      Array(4).fill([null, null]),
    );
    const [workspace] = await run(instance.router.dispatch("workspace_list", {}));
    expect(workspace?.checkouts.map((row) => row.runnerId)).toEqual([TEST_RUNNER_ID]);
  }

  expect(await close("close")).toMatchObject({ status: "closed" });
  expect(await run(dispatch("task_reset", { ...scope, taskId: "reset" }))).toMatchObject({
    status: "open",
    runnerId: null,
  });
  await run(dispatch("task_delete", { ...scope, taskId: "delete", deleteSubtasks: false }));
  expect(await run(dispatch("task_ids_list", scope))).not.toContain("delete");

  // The machine returns with the facts of a removed session that no server read.
  const store = createSqliteRunnerStoreManager({ configRoot: laptopRoot });
  const journal = createSqliteJournalStore(store);
  for (const atMs of [1, 2])
    await run(
      journal.append({
        kind: "session_activity",
        rootRef: {
          runnerId,
          ...scope,
          runtimeKind: "codex",
          workingDirectory: folders.laptop,
          externalSessionId: "close-native",
        },
        atMs,
      }),
    );
  await run(store.dispose());
  const returned = await startLaptop((await issueToken()).token);
  expect(returned.runnerId).toBe(runnerId);
  // Its old checkout has no binding, so it cannot hold the workspace to the old folder.
  expect((await attach(folders.moved)).checkouts).toContainEqual({
    runnerId,
    checkout: expect.objectContaining({ repoPath: folders.moved }),
  });
  expect(
    await run(dispatch("git_get_current_branch", { runnerId, ...scope, workingDir: null })),
  ).toMatchObject({ name: "main" });
  await run(returned.dispose());
  await run(dispatch("runner_revoke", { targetRunnerId: runnerId }));
  await run(dispatch("runner_forget", { targetRunnerId: runnerId }));

  expect((await run(dispatch("workspace_close", scope))).closedWorkspaces).toHaveLength(1);
  await run(dispatch("workspace_remove", { ...scope, removeTaskWorktrees: false }));
  expect(inDatabase((database) => database.query("PRAGMA foreign_key_check").all())).toEqual([]);
  expect([...failures, ...logged]).toEqual([]);
});
