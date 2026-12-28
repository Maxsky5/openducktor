/// <reference types="bun-types" />

import { Clock, Effect } from "effect";
import { z } from "zod";
import {
  HostOperationError,
  type HostOperationErrorAggregate,
  toHostOperationError,
} from "../../effect/host-errors";
import {
  sqliteRunResultSchema,
  sqliteValueRowSchema,
  type SqliteRunResult,
  type SqliteValue,
  type SqliteValueRow,
} from "./sqlite-driver-values";

export type { SqliteValue, SqliteValueRow } from "./sqlite-driver-values";

type SqliteDriverRuntime = "bun" | "node";

export type SqliteStatement = {
  close(): Effect.Effect<void, HostOperationErrorAggregate>;
  run(...params: SqliteValue[]): Effect.Effect<SqliteRunResult, HostOperationErrorAggregate>;
  values(...params: SqliteValue[]): Effect.Effect<SqliteValueRow[], HostOperationErrorAggregate>;
};

export type SqliteDatabase = {
  close(): Effect.Effect<void, HostOperationErrorAggregate>;
  exec(sql: string): Effect.Effect<void, HostOperationErrorAggregate>;
  inTransaction(): Effect.Effect<boolean, HostOperationErrorAggregate>;
  prepare(sql: string): Effect.Effect<SqliteStatement, HostOperationErrorAggregate>;
};

type BunSqliteDatabase = import("bun:sqlite").Database;
type BunSqliteStatement = ReturnType<BunSqliteDatabase["prepare"]>;

type BunSqliteModule = typeof import("bun:sqlite");

type NodeSqliteDatabase = import("node:sqlite").DatabaseSync;
type NodeSqliteStatement = ReturnType<NodeSqliteDatabase["prepare"]>;

type NodeSqliteModule = typeof import("node:sqlite");

const sqliteValueRowsSchema = z.compile(z.array(sqliteValueRowSchema));

const currentSqliteDriverRuntime = (): SqliteDriverRuntime =>
  "Bun" in globalThis ? "bun" : "node";

export const openSqliteDatabase = (
  databasePath: string,
  runtime: SqliteDriverRuntime = currentSqliteDriverRuntime(),
  options: { readonly?: boolean } = {},
): Effect.Effect<SqliteDatabase, HostOperationErrorAggregate> =>
  runtime === "bun"
    ? openBunSqliteDatabase(databasePath, options.readonly ?? false)
    : openNodeSqliteDatabase(databasePath, options.readonly ?? false);

const parseSqliteResult = <Result>(
  operation: string,
  result: z.ZodSafeParseResult<Result>,
): Effect.Effect<Result, HostOperationError> =>
  result.success
    ? Effect.succeed(result.data)
    : Effect.fail(
        new HostOperationError({
          operation,
          message: "SQLite returned an unsupported result.",
          cause: result.error,
        }),
      );

const loadBunSqliteModule = (): Effect.Effect<BunSqliteModule, HostOperationErrorAggregate> =>
  Effect.tryPromise({
    try: () => import("bun:sqlite"),
    catch: (cause) =>
      toHostOperationError(cause, "sqlite.importRuntimeModule", {
        specifier: "bun:sqlite",
      }),
  });

const loadNodeSqliteModule = (): Effect.Effect<NodeSqliteModule, HostOperationErrorAggregate> =>
  Effect.tryPromise({
    try: () => import("node:sqlite"),
    catch: (cause) =>
      toHostOperationError(cause, "sqlite.importRuntimeModule", {
        specifier: "node:sqlite",
      }),
  });

const busyErrorSchema = z.compile(
  z.union([z.object({ code: z.literal("SQLITE_BUSY") }), z.object({ errcode: z.number().int() })]),
);

const isBusy = (cause: unknown): boolean => {
  const parsed = busyErrorSchema.safeParse(cause);
  return parsed.success && ("code" in parsed.data || (parsed.data.errcode & 0xff) === 5);
};

const retryBusySqliteOperation = <A>(
  operation: string,
  run: () => A,
  cause: unknown,
): Effect.Effect<A, HostOperationErrorAggregate> =>
  Effect.gen(function* () {
    const startedAt = yield* Clock.currentTimeMillis;
    let delay = 5;
    let lastCause = cause;
    while (true) {
      if ((yield* Clock.currentTimeMillis) - startedAt >= 30_000) {
        return yield* new HostOperationError({
          operation,
          message:
            "The host database stayed locked for 30 seconds. Finish the other database operation, then retry.",
          cause: lastCause,
        });
      }
      yield* Effect.sleep(delay);
      delay = Math.min(delay * 2, 100);
      const result = yield* Effect.result(Effect.try({ try: run, catch: (cause) => cause }));
      if (result._tag === "Success") return result.success;
      if (!isBusy(result.failure)) {
        return yield* toHostOperationError(result.failure, operation);
      }
      lastCause = result.failure;
    }
  });

const runSqliteOperation = <A>(
  operation: string,
  run: () => A,
): Effect.Effect<A, HostOperationErrorAggregate> =>
  Effect.suspend(() => {
    try {
      return Effect.succeed(run());
    } catch (cause) {
      if (!isBusy(cause)) {
        return Effect.fail(toHostOperationError(cause, operation));
      }
      return retryBusySqliteOperation(operation, run, cause);
    }
  });

const adaptBunStatement = (statement: BunSqliteStatement): SqliteStatement => ({
  close: () => runSqliteOperation("sqlite.bunStatement.finalize", () => statement.finalize()),
  run: (...params) =>
    runSqliteOperation("sqlite.bunStatement.run", () => statement.run(...params)).pipe(
      Effect.flatMap((value) =>
        parseSqliteResult("sqlite.bunStatement.run", sqliteRunResultSchema.safeParse(value)),
      ),
    ),
  values: (...params) =>
    runSqliteOperation("sqlite.bunStatement.values", () => statement.values(...params)).pipe(
      Effect.flatMap((value) =>
        parseSqliteResult("sqlite.bunStatement.values", sqliteValueRowsSchema.safeParse(value)),
      ),
    ),
});

const adaptNodeStatement = (statement: NodeSqliteStatement): SqliteStatement => ({
  close: () => Effect.void,
  run: (...params) =>
    runSqliteOperation("sqlite.nodeStatement.run", () => statement.run(...params)).pipe(
      Effect.flatMap((value) =>
        parseSqliteResult("sqlite.nodeStatement.run", sqliteRunResultSchema.safeParse(value)),
      ),
    ),
  values: (...params) =>
    runSqliteOperation("sqlite.nodeStatement.values", () => {
      statement.setReturnArrays(true);
      try {
        return statement.all(...params);
      } finally {
        statement.setReturnArrays(false);
      }
    }).pipe(
      Effect.flatMap((value) =>
        parseSqliteResult("sqlite.nodeStatement.values", sqliteValueRowsSchema.safeParse(value)),
      ),
    ),
});

const adaptBunDatabase = (database: BunSqliteDatabase): SqliteDatabase => ({
  // `true` finalizes open statements and releases the file now. Without it, the file stays open
  // until the statements are garbage collected, and Windows cannot remove it.
  close: () => runSqliteOperation("sqlite.bunDatabase.close", () => database.close(true)),
  exec: (sql) => runSqliteOperation("sqlite.bunDatabase.exec", () => database.exec(sql)),
  inTransaction: () =>
    runSqliteOperation("sqlite.bunDatabase.inTransaction", () => database.inTransaction),
  prepare: (sql) =>
    runSqliteOperation("sqlite.bunDatabase.prepare", () =>
      adaptBunStatement(database.prepare(sql)),
    ),
});

const adaptNodeDatabase = (database: NodeSqliteDatabase): SqliteDatabase => ({
  close: () => runSqliteOperation("sqlite.nodeDatabase.close", () => database.close()),
  exec: (sql) => runSqliteOperation("sqlite.nodeDatabase.exec", () => database.exec(sql)),
  inTransaction: () =>
    runSqliteOperation("sqlite.nodeDatabase.inTransaction", () => database.isTransaction),
  prepare: (sql) =>
    runSqliteOperation("sqlite.nodeDatabase.prepare", () =>
      adaptNodeStatement(database.prepare(sql)),
    ),
});

const openBunSqliteDatabase = (
  databasePath: string,
  readonly: boolean,
): Effect.Effect<SqliteDatabase, HostOperationErrorAggregate> =>
  Effect.gen(function* () {
    const { Database } = yield* loadBunSqliteModule();
    const database = yield* runSqliteOperation(
      "sqlite.openBunDatabase",
      () => new Database(databasePath, { create: !readonly, readonly }),
    );
    return adaptBunDatabase(database);
  });

const openNodeSqliteDatabase = (
  databasePath: string,
  readonly: boolean,
): Effect.Effect<SqliteDatabase, HostOperationErrorAggregate> =>
  Effect.gen(function* () {
    const { DatabaseSync } = yield* loadNodeSqliteModule();
    const database = yield* runSqliteOperation(
      "sqlite.openNodeDatabase",
      () => new DatabaseSync(databasePath, { readOnly: readonly }),
    );
    return adaptNodeDatabase(database);
  });
