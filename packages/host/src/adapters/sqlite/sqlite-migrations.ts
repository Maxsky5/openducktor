import { sql } from "drizzle-orm";
import { type MigrationMeta, readMigrationFiles } from "drizzle-orm/migrator";
import type { AnySQLiteTable } from "drizzle-orm/sqlite-core";
import { Effect, Exit } from "effect";
import { z } from "zod";
import { HostOperationError, type HostOperationErrorAggregate } from "../../effect/host-errors";
import type { SqliteDrizzleSession } from "../../infrastructure/sqlite/sqlite-drizzle-client";

const historySchema = z.array(z.tuple([z.string(), z.number()]));

const setForeignKeys = <TSchema extends Record<string, AnySQLiteTable>, TransactionError>(
  session: SqliteDrizzleSession<TSchema, TransactionError>,
  enabled: boolean,
) =>
  session.execute(
    (database) => database.run(sql.raw(`PRAGMA foreign_keys = ${enabled ? "ON" : "OFF"}`)),
    "sqliteMigrations.setForeignKeys",
  );

/**
 * A migration that rebuilds a parent table drops it, and SQLite cascades that drop to child rows
 * while foreign keys are on. The pragma has no effect inside a transaction, so it changes around
 * the migration transaction, as the SQLite schema change procedure requires.
 */
const migrateWithoutForeignKeys = <
  TSchema extends Record<string, AnySQLiteTable>,
  TransactionError,
  E,
>(
  session: SqliteDrizzleSession<TSchema, TransactionError>,
  migrate: Effect.Effect<void, E>,
): Effect.Effect<void, E | HostOperationErrorAggregate> =>
  Effect.gen(function* () {
    yield* setForeignKeys(session, false);
    const migrated = yield* Effect.exit(migrate);
    yield* setForeignKeys(session, true);
    if (Exit.isFailure(migrated)) return yield* Effect.failCause(migrated.cause);
  });

const migrationFailure = (databasePath: string, message: string, cause?: unknown) =>
  new HostOperationError({
    operation: "sqliteMigrations.apply",
    message,
    cause,
    details: { databasePath },
  });

/**
 * How a database history selects the pending migrations.
 *
 * - `exact`: every applied row matches the file at its position. The host database uses it.
 * - `lastApplied`: the drizzle migrator rule that `main` used for workspace task stores. Files
 *   newer than the last applied date run. `main` deleted released migrations, so a legacy store
 *   can hold rows that have no file. A history newer than every file comes from a newer version.
 */
export type MigrationHistoryRule = "exact" | "lastApplied";

type ReorderedMigration = {
  originalIndex: number;
  originalHash?: string;
  originalDate: number;
  currentIndex: number;
};

const unsupportedHistory = (databasePath: string, cause?: unknown) =>
  migrationFailure(
    databasePath,
    "The database schema does not match this OpenDucktor version. Use a compatible version or restore a compatible backup with all hosts stopped.",
    cause,
  );

/** Rejects a history that this version does not know, then returns the migrations to apply. */
const readPendingMigrations = <TSchema extends Record<string, AnySQLiteTable>, TransactionError>(
  transaction: SqliteDrizzleSession<TSchema, TransactionError>,
  migrations: readonly MigrationMeta[],
  databasePath: string,
  rule: MigrationHistoryRule,
  reorderedMigrations: readonly ReorderedMigration[],
) =>
  Effect.gen(function* () {
    const tables = yield* transaction.execute(
      (db) =>
        db.values<[string]>(
          sql`SELECT name FROM sqlite_schema WHERE type = 'table' AND name NOT LIKE 'sqlite_%'`,
        ),
      "sqliteMigrations.readTables",
    );
    if (!tables.some(([name]) => name === "__drizzle_migrations")) {
      if (tables.length > 0)
        return yield* migrationFailure(
          databasePath,
          "The database has tables but no supported migration history.",
        );
      yield* transaction.execute(
        (db) =>
          db.run(
            sql`CREATE TABLE __drizzle_migrations (id INTEGER PRIMARY KEY, hash TEXT NOT NULL, created_at NUMERIC NOT NULL)`,
          ),
        "sqliteMigrations.createHistory",
      );
      return { pending: migrations };
    }
    const rows = yield* transaction.execute(
      (db) =>
        db.values(sql`SELECT hash, created_at FROM __drizzle_migrations ORDER BY created_at, id`),
      "sqliteMigrations.readHistory",
    );
    const history = historySchema.safeParse(rows);
    if (!history.success) return yield* unsupportedHistory(databasePath, history.error);
    if (rule === "lastApplied") {
      const lastApplied = history.data.at(-1)?.[1];
      if (lastApplied === undefined) return { pending: migrations };
      if (lastApplied > (migrations.at(-1)?.folderMillis ?? 0))
        return yield* unsupportedHistory(databasePath);
      return { pending: migrations.filter((migration) => migration.folderMillis > lastApplied) };
    }
    let move: { migration: MigrationMeta; originalDate: number; originalHash: string } | undefined;
    const applied = history.data;
    const reordered = reorderedMigrations.find(
      ({ originalIndex, originalDate }) =>
        originalIndex === applied.length - 1 && applied[originalIndex]?.[1] === originalDate,
    );
    if (reordered) {
      const candidate = migrations[reordered.currentIndex];
      const old = applied[reordered.originalIndex];
      if (candidate && old && old[0] === (reordered.originalHash ?? candidate.hash)) {
        move = { migration: candidate, originalDate: old[1], originalHash: old[0] };
      }
    }
    const prefix = move ? applied.slice(0, -1) : applied;
    if (
      prefix.length > migrations.length ||
      prefix.some(
        ([hash, createdAt], index) =>
          migrations[index]?.hash !== hash || migrations[index]?.folderMillis !== createdAt,
      )
    )
      return yield* unsupportedHistory(databasePath);
    return { pending: migrations.slice(prefix.length), move };
  });

/** A data step that runs in the migration transaction before the SQL of one migration. */
export type MigrationDataStep<TSchema extends Record<string, AnySQLiteTable>, TransactionError> = {
  /** The position of the migration in the migrations folder. */
  index: number;
  run(
    transaction: SqliteDrizzleSession<TSchema, TransactionError>,
  ): Effect.Effect<void, HostOperationErrorAggregate | TransactionError>;
};

/**
 * Applies the pending files of `migrationsFolder` in one transaction and records each one as the
 * drizzle migrator does. A broken reference fails the transaction before commit.
 */
export const applyMigrations = <TSchema extends Record<string, AnySQLiteTable>, TransactionError>(
  session: SqliteDrizzleSession<TSchema, TransactionError>,
  migrationsFolder: string,
  databasePath: string,
  rule: MigrationHistoryRule,
  reorderedMigrations: readonly ReorderedMigration[] = [],
  dataSteps: readonly MigrationDataStep<TSchema, TransactionError>[] = [],
): Effect.Effect<void, HostOperationErrorAggregate | TransactionError> =>
  Effect.gen(function* () {
    const migrations = yield* Effect.try({
      try: () => readMigrationFiles({ migrationsFolder }),
      catch: (cause) =>
        new HostOperationError({
          operation: "sqliteMigrations.read",
          message:
            "The database migrations are unavailable. Reinstall OpenDucktor before retrying.",
          cause,
          details: { databasePath, migrationsFolder },
        }),
    });
    yield* migrateWithoutForeignKeys(
      session,
      session.transaction("sqliteMigrations.apply", (transaction) =>
        Effect.gen(function* () {
          const { pending, move } = yield* readPendingMigrations(
            transaction,
            migrations,
            databasePath,
            rule,
            reorderedMigrations,
          );
          if (pending.length === 0) return;
          for (const migration of pending) {
            if (migration === move?.migration) {
              yield* transaction.execute(
                (db) =>
                  db.run(
                    sql`UPDATE __drizzle_migrations SET created_at = ${migration.folderMillis}, hash = ${migration.hash} WHERE hash = ${move.originalHash} AND created_at = ${move.originalDate}`,
                  ),
                "sqliteMigrations.moveRecordedMigration",
              );
              continue;
            }
            const dataStep = dataSteps.find((step) => migrations[step.index] === migration);
            if (dataStep) yield* dataStep.run(transaction);
            for (const query of migration.sql)
              yield* transaction.execute(
                (db) => db.run(sql.raw(query)),
                "sqliteMigrations.applyMigration",
              );
            yield* transaction.execute(
              (db) =>
                db.run(
                  sql`INSERT INTO __drizzle_migrations (hash, created_at) VALUES (${migration.hash}, ${migration.folderMillis})`,
                ),
              "sqliteMigrations.recordMigration",
            );
          }
          const violations = yield* transaction.execute(
            (db) => db.all(sql`PRAGMA foreign_key_check`),
            "sqliteMigrations.checkForeignKeys",
          );
          if (violations.length > 0)
            return yield* migrationFailure(
              databasePath,
              `The database migration would leave ${violations.length} rows with a broken reference. Keep the original data and report this migration failure.`,
            );
        }),
      ),
    );
  });
