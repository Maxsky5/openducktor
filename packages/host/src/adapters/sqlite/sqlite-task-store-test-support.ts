import { agentSessionRecordSchema, type GlobalConfig } from "@openducktor/contracts";
import { builtinTaskWorkflows } from "../../test-support/task-workflows";
import type { TaskWorkflowVersionCache } from "../../ports/task-workflow-port";
import { Database } from "bun:sqlite";
import { mkdir, mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { sql } from "drizzle-orm";
import { readMigrationFiles } from "drizzle-orm/migrator";
import { Effect, Exit, Result, Scope } from "effect";
import { z } from "zod";
import { toHostOperationError } from "../../effect/host-errors";
import { openSqliteDrizzleConnection } from "../../infrastructure/sqlite/sqlite-drizzle-client";
import type {
  TaskOwnershipReader,
  TaskStorePort,
  WorkflowArtifactWrite,
} from "../../ports/task-repository-ports";
import { createSqliteTaskRepository } from "./sqlite-task-repository";
import {
  createSqliteHostDatabaseManager,
  type SqliteHostDatabaseProvider,
  type SqliteWorkspacesReadProvider,
  type SqliteTaskRepositoryContextProvider,
} from "./sqlite-task-repository-context";
import type { OpenHostDatabaseConnection } from "./sqlite-host-database-connection";
import { ensureSchema } from "./sqlite-host-database-migrations";
import {
  openRunnerStoreConnection,
  resolveRunnerStorePath,
} from "./runner-store/sqlite-runner-store-connection";
import { runnerIdentity } from "./runner-store/sqlite-runner-store-schema";
import { legacyMigrationsFolder } from "./sqlite-migration-assets";
import { createSqliteTaskOwnershipReader } from "./sqlite-workspace-ownership-reads";
import { createDefaultGlobalConfig, type LegacyGlobalConfig } from "../../config/global-config";
import { importHostSharedConfig } from "./sqlite-host-settings-store";
import { hostSettings } from "./sqlite-host-settings-schema";
import { hostMetadata } from "./sqlite-host-database-schema";
import { hostDatabaseSchema } from "./sqlite-host-database-schema";
import { repoConfigFixture } from "../../test-support/repo-config-fixture";
import { TEST_RUNNER_ID } from "../../test-support/runner-id";

type BunSqliteStatement = ReturnType<Database["prepare"]>;
const artifactCountRowSchema = z.object({ count: z.number() });
const tableNameRowSchema = z.object({ name: z.string() });
const migrationRowSchema = z.object({ hash: z.string() });
const taskColumnRowSchema = z.object({ name: z.string(), notnull: z.number() });

const makeTempDirectory = async (): Promise<string> => {
  return mkdtemp(path.join(tmpdir(), "odt-sqlite-task-store-"));
};

const useStatement = <A>(
  database: Database,
  sql: string,
  use: (statement: BunSqliteStatement) => A,
): A => {
  const statement = database.prepare(sql);
  try {
    return use(statement);
  } finally {
    statement.finalize();
  }
};

const createClock = (): (() => Date) => {
  let next = Date.parse("2026-06-10T10:00:00.000Z");
  return () => {
    const date = new Date(next);
    next += 1000;
    return date;
  };
};

/** The legacy shape of `config` that the host database import reads: each workspace has its folder. */
export const toLegacyGlobalConfig = ({
  workspaces,
  ...config
}: GlobalConfig): LegacyGlobalConfig => ({
  ...config,
  agentModelFavorites: [],
  workspaces: Object.fromEntries(
    Object.entries(workspaces).map(
      ([
        workspaceId,
        {
          checkouts,
          environment: _environment,
          branchAutoUpdate: _branchAutoUpdate,
          removal,
          ...workspace
        },
      ]) => {
        const checkout = checkouts[0]?.checkout;
        if (!checkout) throw new Error(`Test workspace ${workspaceId} needs a checkout.`);
        const legacy: LegacyGlobalConfig["workspaces"][string] = {
          ...workspace,
          repoPath: checkout.repoPath,
        };
        if (checkout.worktreeBasePath !== undefined)
          legacy.worktreeBasePath = checkout.worktreeBasePath;
        if (removal) legacy.removal = { ...removal, pendingWorktreePath: null };
        return [workspaceId, legacy];
      },
    ),
  ),
});

const initializeRunnerStoreWithTestId = (storePath: string) =>
  Effect.acquireUseRelease(
    openRunnerStoreConnection(storePath),
    ({ session, runnerId }) =>
      runnerId === TEST_RUNNER_ID
        ? Effect.void
        : session.execute(
            (db) => db.update(runnerIdentity).set({ runnerId: TEST_RUNNER_ID }),
            "test.setRunnerId",
          ),
    (connection) => connection.release.pipe(Effect.orDie),
  );

const createCachedSqliteFixture = (
  fileName: string,
  initialize: (filePath: string) => Promise<void>,
) => {
  let cached: Promise<ArrayBuffer> | undefined;
  return async (targetPath: string): Promise<boolean> => {
    const file = Bun.file(targetPath);
    if (await file.exists()) return true;
    await mkdir(path.dirname(targetPath), { recursive: true });
    const bytes = await (cached ??= (async () => {
      const directory = await makeTempDirectory();
      const fixturePath = path.join(directory, fileName);
      try {
        await initialize(fixturePath);
        return await Bun.file(fixturePath).arrayBuffer();
      } finally {
        await rm(directory, { recursive: true, force: true });
      }
    })());
    await Bun.write(file, bytes);
    return false;
  };
};

const copyEmptyTestRunnerStore = createCachedSqliteFixture("runner.sqlite", (storePath) =>
  Effect.runPromise(initializeRunnerStoreWithTestId(storePath)),
);

/** Prepares the runner store of a test config root with the fixed test runner ID. */
export const prepareTestRunnerStore = (storePath: string) =>
  Effect.tryPromise({
    try: () => copyEmptyTestRunnerStore(storePath),
    catch: (cause) => toHostOperationError(cause, "test.copyRunnerStoreFixture", { storePath }),
  }).pipe(
    Effect.andThen((existed) =>
      existed ? initializeRunnerStoreWithTestId(storePath) : Effect.void,
    ),
  );

export const openHostDatabaseTestConnection: OpenHostDatabaseConnection = (databasePath) =>
  Effect.gen(function* () {
    yield* Effect.tryPromise({
      try: () => mkdir(path.dirname(databasePath), { recursive: true }),
      catch: (cause) =>
        toHostOperationError(cause, "test.createSqliteDatabaseDirectory", { databasePath }),
    });
    const scope = yield* Scope.make();
    return yield* Effect.gen(function* () {
      const connection = yield* openSqliteDrizzleConnection({
        databasePath,
        config: { schema: hostDatabaseSchema },
      });
      // Disposable fixtures need real SQLite transactions, but no power-loss durability.
      yield* connection.session.execute(
        (database) => database.run(sql`PRAGMA synchronous = OFF`),
        "test.disableSqliteDiskSync",
      );
      yield* connection.session.execute(
        (database) => database.run(sql`PRAGMA journal_mode = WAL`),
        "test.configureSqliteWal",
      );
      const runnerStorePath = resolveRunnerStorePath(path.dirname(databasePath));
      yield* prepareTestRunnerStore(runnerStorePath);
      yield* ensureSchema(connection.session, databasePath, runnerStorePath);
      return {
        release: connection.close.pipe(Effect.ensuring(Scope.close(scope, Exit.void))),
        session: connection.session,
      };
    }).pipe(
      Scope.provide(scope),
      Effect.onError((cause) => Scope.close(scope, Exit.failCause(cause))),
    );
  });

/** A second host on the config folder of a test. */
export const createTestHostDatabaseManager = (configDir: string) =>
  createSqliteHostDatabaseManager({
    configDir,
    taskWorkflows: builtinTaskWorkflows,
    openConnection: openHostDatabaseTestConnection,
  });

/** Runs one file of the legacy migrations. */
export const execLegacyMigration = async (database: Database, name: string) =>
  database.exec(await Bun.file(path.join(legacyMigrationsFolder, name)).text());

/** Saves a workflow artifact as the user. The task keeps its status. */
export const saveArtifact = (
  store: TaskStorePort,
  input: Omit<WorkflowArtifactWrite, "sourceTool" | "updatedBy">,
) =>
  store.saveWorkflowArtifact({
    ...input,
    decide: ({ status }) => Result.succeed({ status, workflowId: "openducktor-spec-plan-build" }),
    sourceTool: "workflow_artifact_save",
    updatedBy: "user",
  });

const copyEmptyTestDatabase = createCachedSqliteFixture("database.sqlite", async (databasePath) => {
  const connection = await Effect.runPromise(openHostDatabaseTestConnection(databasePath));
  await Effect.runPromise(connection.release);
});

const openSqliteTaskStoreFixture: OpenHostDatabaseConnection = (databasePath) =>
  Effect.tryPromise({
    try: async () => {
      await copyEmptyTestDatabase(databasePath);
    },
    catch: (cause) => toHostOperationError(cause, "test.copySqliteFixture", { databasePath }),
  }).pipe(Effect.andThen(openHostDatabaseTestConnection(databasePath)));

export type SqliteTaskStoreTestHarness = {
  readonly cleanup: () => Promise<void>;
  readonly configDir: string;
  readonly workspaceId: string;
  readonly scope: { workspaceId: string };
  readonly contextProvider: SqliteTaskRepositoryContextProvider;
  readonly withHostDatabase: SqliteHostDatabaseProvider;
  readonly workspacesProvider: SqliteWorkspacesReadProvider;
  readonly taskOwnership: TaskOwnershipReader;
  readonly databasePath: string;
  readonly repoPath: string;
  readonly store: TaskStorePort;
};

export const createSqliteTaskStoreHarness = async ({
  now = createClock(),
  openConnection = openSqliteTaskStoreFixture,
  repoPath = "/repos/Fair Nest",
  taskWorkflows = builtinTaskWorkflows,
  workspaceId = "fairnest",
}: {
  readonly now?: () => Date;
  readonly openConnection?: OpenHostDatabaseConnection;
  readonly repoPath?: string;
  readonly taskWorkflows?: TaskWorkflowVersionCache;
  readonly workspaceId?: string;
} = {}): Promise<SqliteTaskStoreTestHarness> => {
  const configDir = await makeTempDirectory();
  const databasePath = path.join(configDir, "database.sqlite");
  const contextManager = createSqliteHostDatabaseManager({
    taskWorkflows,
    configDir,
    openConnection: (databasePath) =>
      openConnection(databasePath).pipe(
        Effect.tap(({ session }) =>
          Effect.gen(function* () {
            const [host] = yield* session.execute(
              (db) => db.select({ id: hostSettings.singletonId }).from(hostSettings),
              "test.readHostSettings",
            );
            if (!host) {
              const config = createDefaultGlobalConfig();
              config.hostId = "8d2dd770-fb8c-4da7-a4d9-23df3169982f";
              config.workspaces[workspaceId] = repoConfigFixture({
                workspaceId,
                checkouts: [{ runnerId: TEST_RUNNER_ID, checkout: { repoPath } }],
                workspaceName: workspaceId,
              });
              yield* session.transaction("test.seedHostConfig", (transaction) =>
                importHostSharedConfig(transaction, config),
              );
            }
            yield* session.execute(
              (db) =>
                db
                  .insert(hostMetadata)
                  .values({ singletonId: 1, importComplete: true, catalogRevision: 0 })
                  .onConflictDoNothing(),
              "test.seedMetadata",
            );
          }),
        ),
      ),
  });
  const contextProvider = contextManager.withDatabase;
  const store = createSqliteTaskRepository({
    contextProvider,
    now,
  });
  return {
    cleanup: async () => {
      try {
        await Effect.runPromise(contextManager.dispose());
      } finally {
        await rm(configDir, { force: true, recursive: true });
      }
    },
    configDir,
    workspaceId,
    scope: { workspaceId },
    contextProvider,
    withHostDatabase: contextManager.withHostDatabase,
    databasePath,
    workspacesProvider: contextManager.readWorkspaces,
    taskOwnership: createSqliteTaskOwnershipReader(contextManager.readWorkspaces),
    repoPath,
    store,
  };
};

export const readWorkflowArtifactCount = (
  databasePath: string,
  taskId: string,
  code: string,
): number => {
  using database = new Database(databasePath, { readonly: true });
  const row = useStatement(
    database,
    "select count(*) as count from task_artifacts where task_id = ? and classification = 'workflow' and code = ?",
    (statement) => statement.get(taskId, code),
  );
  return artifactCountRowSchema.parse(row).count;
};

export const readTableNames = (databasePath: string): string[] => {
  using database = new Database(databasePath, { readonly: true });
  const rows = useStatement(
    database,
    "select name from sqlite_master where type = 'table'",
    (statement) => statement.all(),
  );
  return rows.map((row) => tableNameRowSchema.parse(row).name);
};

export const readDrizzleMigrationRows = (databasePath: string): Array<{ hash: string }> => {
  using database = new Database(databasePath, { readonly: true });
  const rows = useStatement(
    database,
    "select hash from __drizzle_migrations order by id",
    (statement) => statement.all(),
  );
  return rows.map((row) => migrationRowSchema.parse(row));
};

export const readTaskColumnNullability = (
  databasePath: string,
  columnName: string,
): boolean | undefined => {
  using database = new Database(databasePath, { readonly: true });
  const rows = useStatement(database, "PRAGMA table_info(tasks)", (statement) => statement.all());
  const column = rows
    .map((row) => taskColumnRowSchema.parse(row))
    .find(({ name }) => name === columnName);
  return column && column.notnull === 0;
};

export const insertRawTask = ({
  databasePath,
  agentSessionsJson = "[]",
  issueType = "task",
  status = "open",
  taskId,
  workspaceId = "fairnest",
}: {
  readonly databasePath: string;
  readonly agentSessionsJson?: string;
  readonly issueType?: string;
  readonly status?: string;
  readonly taskId: string;
  readonly workspaceId?: string;
}): void => {
  using database = new Database(databasePath);
  const timestampMs = Date.parse("2026-06-10T10:00:00.000Z");
  database.run(
    "insert into tasks (workspace_id,id,title,description,status,issue_type,priority,created_at_ms,updated_at_ms) values (?,?,'Task','',?,?,2,?,?)",
    [workspaceId, taskId, status, issueType, timestampMs, timestampMs],
  );
  const sessions = agentSessionRecordSchema.array().parse(JSON.parse(agentSessionsJson));
  for (const [position, session] of sessions.entries()) {
    const model = session.selectedModel;
    database.run(
      "insert into task_sessions (workspace_id,task_id,position,external_session_id,role,started_at_ms,last_activity_at_ms,runtime_kind,runtime_profile_id,runner_id,working_directory,model_runtime_kind,model_provider_id,model_id,model_variant,model_profile_id,model_speed) values (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)",
      [
        workspaceId,
        taskId,
        position,
        session.externalSessionId,
        session.role,
        Date.parse(session.startedAt),
        session.lastActivityAt ?? null,
        session.runtimeKind,
        session.runtimeProfileId ?? session.runtimeKind,
        session.runnerId,
        session.workingDirectory,
        model?.runtimeKind ?? null,
        model?.providerId ?? null,
        model?.modelId ?? null,
        model?.variant ?? null,
        model?.profileId ?? null,
        model?.speed ?? null,
      ],
    );
  }
};

/** Creates a database that has only the first migrations, as an older release left it. */
export const createLegacyTaskStore = async (
  databasePath: string,
  migrationCount: number,
): Promise<void> => {
  await mkdir(path.dirname(databasePath), { recursive: true });
  using database = new Database(databasePath);
  database.exec("PRAGMA synchronous = OFF");
  database.exec(
    "PRAGMA foreign_keys = ON; CREATE TABLE __drizzle_migrations (id INTEGER PRIMARY KEY, hash TEXT NOT NULL, created_at NUMERIC)",
  );
  const migrations = readMigrationFiles({
    migrationsFolder: legacyMigrationsFolder,
  });
  for (const migration of migrations.slice(0, migrationCount)) {
    for (const statement of migration.sql) database.exec(statement);
    database.run("INSERT INTO __drizzle_migrations (hash, created_at) VALUES (?, ?)", [
      migration.hash,
      migration.folderMillis,
    ]);
  }
};

/** Inserts a task row into a store that still has the columns of migrations 0000 to 0008. */
export const insertLegacyTask = ({
  databasePath,
  issueType = "task",
  parentId = null,
  qaRequired = 1,
  status = "open",
  taskId,
}: {
  readonly databasePath: string;
  readonly issueType?: string;
  readonly parentId?: string | null;
  readonly qaRequired?: number;
  readonly status?: string;
  readonly taskId: string;
}): void => {
  using database = new Database(databasePath);
  const timestampMs = Date.parse("2026-06-10T10:00:00.000Z");
  database.run(
    `insert into tasks (
          id, title, description, status, issue_type, priority, parent_id, qa_required,
          labels_json, agent_sessions_json, created_at_ms, updated_at_ms
        ) values (?, 'Task', '', ?, ?, 2, ?, ?, '[]', '[]', ?, ?)`,
    [taskId, status, issueType, parentId, qaRequired, timestampMs, timestampMs],
  );
};
