import { stat } from "node:fs/promises";
import path from "node:path";
import { prepareRemoteRunnerUpgrade, verifyLocalRunner } from "./sqlite-remote-runner-upgrade";
import { sql } from "drizzle-orm";
import { Effect } from "effect";
import { z } from "zod";
import { HostOperationError } from "../../effect/host-errors";
import type { TaskStoreError } from "../../ports/task-repository-ports";
import type { HostDatabaseSession } from "./sqlite-host-database-schema";
import { hostMigrationsFolder } from "./sqlite-migration-assets";
import { legacyWorktreeBasePath, readWorktreeBaseEntries } from "./task-worktree-folders";
import { applyMigrations } from "./sqlite-migrations";
import { prepareRunnerStore } from "./runner-store/sqlite-runner-store-connection";

const REMOTE_RUNNERS_MIGRATION_INDEX = 20;
/** `0023_model_settings` reads the model choices of the embedded runner from its store. */
const MODEL_SETTINGS_MIGRATION_INDEX = 23;
// This preview rebuilt agent_session_turns before main added delegation. Migration 0018 adds it in place.
const remoteRunnerPreview = {
  originalIndex: 17,
  originalDate: 1797195134587,
  currentIndex: REMOTE_RUNNERS_MIGRATION_INDEX,
  originalHash: "04f1b085b85a7cc7b39cd6aa0844c4def06b31f9f725c91b511ad7a20978beae",
};
const remoteRunnerPreviewAfterSubagents = {
  originalIndex: 19,
  originalDate: 1797782400000,
  currentIndex: REMOTE_RUNNERS_MIGRATION_INDEX,
  originalHash: "98b05a7ea6a8bea264085f444ed923c3b1586b87311f6aa9aced6ef629ff451a",
};
const reorderedMigrations = [
  { originalIndex: 5, originalDate: 1795306864035, currentIndex: 8 }, // runtime handoffs
  { originalIndex: 17, originalDate: 1797231124300, currentIndex: 18 }, // subagents
  remoteRunnerPreview,
  remoteRunnerPreviewAfterSubagents,
];

/** The position of `0015_runner_split`, which moves the machine-local data to the runner store. */
const RUNNER_SPLIT_MIGRATION_INDEX = 15;

/** The schema name of the runner store while it is attached to the host database. */
export const ATTACHED_RUNNER_STORE = "runner";

const workspaceFolderRowsSchema = z.array(
  z.tuple([z.string(), z.string().nullable()]).transform(([workspaceId, worktreeBasePath]) => ({
    workspaceId,
    worktreeBasePath,
  })),
);
const taskRowsSchema = z.array(
  z.tuple([z.string(), z.string()]).transform(([workspaceId, taskId]) => ({
    workspaceId,
    taskId,
  })),
);

/**
 * Finds the tasks that have a worktree folder, so `0015` gives them the embedded runner. A task
 * folder is `<effective worktree base>/<taskId>`. The step reads each base once, and a base that it
 * cannot read stops the migration. All hosts of the config root are stopped during an upgrade, so no
 * folder appears or goes during this read.
 */
const createRunnerSplitDataStep = (configRoot: string, fresh: () => boolean) => ({
  index: RUNNER_SPLIT_MIGRATION_INDEX,
  run: (transaction: HostDatabaseSession) =>
    Effect.gen(function* () {
      yield* verifyLocalRunner(transaction, fresh());
      const workspaceRows = yield* transaction.execute(
        (db) => db.values(sql`SELECT workspace_id, worktree_base_path FROM workspaces`),
        "sqliteHost.runnerSplit.readWorkspaces",
      );
      const taskRows = yield* transaction.execute(
        (db) => db.values(sql`SELECT workspace_id, id FROM tasks`),
        "sqliteHost.runnerSplit.readTasks",
      );
      const workspaces = workspaceFolderRowsSchema.parse(workspaceRows);
      const tasks = taskRowsSchema.parse(taskRows);
      const baseEntries = new Map<string, ReadonlySet<string>>();
      for (const { workspaceId, worktreeBasePath } of workspaces)
        baseEntries.set(
          workspaceId,
          yield* readWorktreeBaseEntries(
            legacyWorktreeBasePath(configRoot, workspaceId, worktreeBasePath),
          ),
        );
      const withFolders = tasks.filter(({ workspaceId, taskId }) =>
        baseEntries.get(workspaceId)?.has(taskId),
      );
      yield* transaction.execute(
        (db) =>
          db.run(
            sql`CREATE TEMP TABLE runner_split_task_worktrees (workspace_id TEXT NOT NULL, task_id TEXT NOT NULL)`,
          ),
        "sqliteHost.runnerSplit.createWorktreeTable",
      );
      for (const task of withFolders)
        yield* transaction.execute(
          (db) =>
            db.run(
              sql`INSERT INTO temp.runner_split_task_worktrees (workspace_id, task_id) VALUES (${task.workspaceId}, ${task.taskId})`,
            ),
          "sqliteHost.runnerSplit.recordWorktree",
        );
    }),
});

const runSql = (
  session: HostDatabaseSession,
  statement: ReturnType<typeof sql>,
  operation: string,
) => session.execute((db) => db.run(statement), operation);

/**
 * Prepares the runner store at `runnerStorePath` and attaches it to the host database as
 * `ATTACHED_RUNNER_STORE` while `use` runs with its runner ID. The store detaches after `use`,
 * also when it fails.
 */
export const withAttachedRunnerStore = <A, E>(
  session: HostDatabaseSession,
  runnerStorePath: string,
  use: (runnerId: string) => Effect.Effect<A, E>,
) =>
  Effect.acquireUseRelease(
    prepareRunnerStore(runnerStorePath).pipe(
      Effect.tap(() =>
        runSql(
          session,
          sql`ATTACH DATABASE ${runnerStorePath} AS ${sql.raw(ATTACHED_RUNNER_STORE)}`,
          "sqliteHost.attachRunnerStore",
        ),
      ),
    ),
    use,
    () =>
      runSql(
        session,
        sql`DETACH DATABASE ${sql.raw(ATTACHED_RUNNER_STORE)}`,
        "sqliteHost.detachRunnerStore",
      ),
  );

const runnerMigrationState = (session: HostDatabaseSession) =>
  Effect.gen(function* () {
    const historyTables = yield* session.execute(
      (db) =>
        db.values(
          sql`SELECT 1 FROM sqlite_schema WHERE type = 'table' AND name = '__drizzle_migrations'`,
        ),
      "sqliteHost.runnerSplit.readHistoryTable",
    );
    if (historyTables.length === 0) return { count: 0, preview: false };
    const [row] = yield* session.execute(
      (db) =>
        db.values<[number, number]>(
          sql`SELECT COUNT(*), COUNT(*) FILTER (WHERE
            (hash = ${remoteRunnerPreview.originalHash} AND created_at = ${remoteRunnerPreview.originalDate})
            OR (hash = ${remoteRunnerPreviewAfterSubagents.originalHash} AND created_at = ${remoteRunnerPreviewAfterSubagents.originalDate})
          ) FROM __drizzle_migrations`,
        ),
      "sqliteHost.runnerSplit.countHistory",
    );
    return { count: row?.[0] ?? 0, preview: row?.[1] === 1 };
  });

/**
 * Lists the models that the embedded runner turns off, for the shared list of `0023`. A model is off
 * only when each profile of its runtime turns it off.
 */
const readEmbeddedModelChoices = (transaction: HostDatabaseSession, attached: boolean) =>
  Effect.gen(function* () {
    yield* runSql(
      transaction,
      sql`CREATE TEMP TABLE embedded_disabled_models (runtime_kind TEXT NOT NULL, provider_id TEXT NOT NULL, model_id TEXT NOT NULL)`,
      "sqliteHost.modelSettings.createTable",
    );
    if (!attached) return;
    yield* runSql(
      transaction,
      sql`INSERT INTO temp.embedded_disabled_models (runtime_kind, provider_id, model_id)
        SELECT profile.runtime_kind, json_extract(provider.value, '$.providerId'), model.value
        FROM runner.runtime_profiles profile
        JOIN runners owner ON owner.kind = 'embedded'
          AND owner.runner_id = (SELECT runner_id FROM runner.runner_identity)
        JOIN json_each(profile.disabled_models_json) provider
        JOIN json_each(provider.value, '$.modelIds') model
        WHERE profile.removed_at_ms IS NULL
        GROUP BY 1, 2, 3
        HAVING count(DISTINCT profile.id) = (
          SELECT count(*) FROM runner.runtime_profiles other
          WHERE other.runtime_kind = profile.runtime_kind AND other.removed_at_ms IS NULL
        )`,
      "sqliteHost.modelSettings.readRunnerStore",
    );
  }).pipe(Effect.asVoid);

const dropMigrationTables = (session: HostDatabaseSession) =>
  Effect.forEach(
    ["runner_split_task_worktrees", "embedded_disabled_models"],
    (table) =>
      runSql(
        session,
        sql`DROP TABLE IF EXISTS temp.${sql.identifier(table)}`,
        "sqliteHost.dropMigrationTable",
      ),
    { discard: true },
  );

const hasEmbeddedRunner = (session: HostDatabaseSession) =>
  session
    .execute(
      (db) => db.values(sql`SELECT 1 FROM runners WHERE kind = 'embedded'`),
      "sqliteHost.readEmbeddedRunner",
    )
    .pipe(Effect.map((rows) => rows.length > 0));

/**
 * Migrations 0015 and 0020 update the two databases together in rollback journal mode. Migration
 * 0023 only reads the runner store.
 */
export const ensureSchema = (
  session: HostDatabaseSession,
  databasePath: string,
  runnerStorePath: string,
  initializeHeadless = false,
): Effect.Effect<void, TaskStoreError> =>
  Effect.gen(function* () {
    let fresh = false;
    let attached = false;
    const migrate = applyMigrations(
      session,
      hostMigrationsFolder,
      databasePath,
      "exact",
      reorderedMigrations,
      [
        {
          index: 0,
          run: () =>
            Effect.sync(() => {
              fresh = true;
            }),
        },
        createRunnerSplitDataStep(path.dirname(databasePath), () => fresh),
        {
          index: REMOTE_RUNNERS_MIGRATION_INDEX,
          run: (tx) => prepareRemoteRunnerUpgrade(tx, fresh && initializeHeadless),
        },
        {
          index: MODEL_SETTINGS_MIGRATION_INDEX,
          run: (tx) => readEmbeddedModelChoices(tx, attached),
        },
      ],
    );
    const { count, preview } = yield* runnerMigrationState(session);
    if (count > MODEL_SETTINGS_MIGRATION_INDEX) return yield* migrate;
    // A server without an embedded runner has no runner store, so it starts with no model choices.
    if ((preview || count > REMOTE_RUNNERS_MIGRATION_INDEX) && !(yield* hasEmbeddedRunner(session)))
      return yield* migrate.pipe(Effect.onExit(() => dropMigrationTables(session)));
    if (count > RUNNER_SPLIT_MIGRATION_INDEX)
      yield* Effect.tryPromise({
        try: () => stat(runnerStorePath),
        catch: (cause) =>
          new HostOperationError({
            operation: "sqliteHost.originalRunner",
            message: "Restore the runner.sqlite that belongs to this database before upgrading.",
            cause,
          }),
      });
    attached = true;
    yield* withAttachedRunnerStore(session, runnerStorePath, () =>
      migrate.pipe(Effect.onExit(() => dropMigrationTables(session))),
    );
  }).pipe(
    Effect.mapError(
      (cause) =>
        new HostOperationError({
          operation: "sqliteHost.migrate",
          message: `Host database migration failed. Resolve the database error before retrying: ${cause.message}`,
          cause,
          details: { databasePath, runnerStorePath },
        }),
    ),
  );
