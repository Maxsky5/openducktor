import path from "node:path";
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

// These previews applied the same SQL before main used their original migration numbers.
const reorderedMigrations = [
  { originalIndex: 5, originalDate: 1795306864035, currentIndex: 8 }, // runtime handoffs
  { originalIndex: 17, originalDate: 1797231124300, currentIndex: 18 }, // subagents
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
const createRunnerSplitDataStep = (configRoot: string) => ({
  index: RUNNER_SPLIT_MIGRATION_INDEX,
  run: (transaction: HostDatabaseSession) =>
    Effect.gen(function* () {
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

/**
 * Reports whether `0015` is not applied yet. Each applied migration has one history row, so `0015`
 * is pending while the history has at most `RUNNER_SPLIT_MIGRATION_INDEX` rows. The migration
 * transaction checks the full history again.
 */
const isRunnerSplitPending = (session: HostDatabaseSession) =>
  Effect.gen(function* () {
    const historyTables = yield* session.execute(
      (db) =>
        db.values(
          sql`SELECT 1 FROM sqlite_schema WHERE type = 'table' AND name = '__drizzle_migrations'`,
        ),
      "sqliteHost.runnerSplit.readHistoryTable",
    );
    if (historyTables.length === 0) return true;
    const [row] = yield* session.execute(
      (db) => db.values<[number]>(sql`SELECT COUNT(*) FROM __drizzle_migrations`),
      "sqliteHost.runnerSplit.countHistory",
    );
    return (row?.[0] ?? 0) <= RUNNER_SPLIT_MIGRATION_INDEX;
  });

/**
 * Applies the pending host migrations. Only `0015` uses the runner store at `runnerStorePath`. While
 * it is pending, the store is attached during the migration, so `0015` moves the machine-local data
 * in the same transaction: SQLite commits both files together in rollback journal mode, and a
 * failure rolls back both. After `0015`, only the legacy import of `importHostDatabase` attaches the
 * runner store, so that its checkouts commit in the import transaction.
 */
export const ensureSchema = (
  session: HostDatabaseSession,
  databasePath: string,
  runnerStorePath: string,
): Effect.Effect<void, TaskStoreError> =>
  Effect.gen(function* () {
    const migrate = applyMigrations(
      session,
      hostMigrationsFolder,
      databasePath,
      "exact",
      reorderedMigrations,
      [createRunnerSplitDataStep(path.dirname(databasePath))],
    );
    if (!(yield* isRunnerSplitPending(session))) return yield* migrate;
    yield* withAttachedRunnerStore(session, runnerStorePath, () =>
      migrate.pipe(
        Effect.onExit(() =>
          runSql(
            session,
            sql`DROP TABLE IF EXISTS temp.runner_split_task_worktrees`,
            "sqliteHost.runnerSplit.dropWorktreeTable",
          ),
        ),
      ),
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
