import { mkdir } from "node:fs/promises";
import path from "node:path";
import type { AnySQLiteTable } from "drizzle-orm/sqlite-core";
import {
  type AsyncRemoteCallback,
  drizzle,
  type SqliteRemoteDatabase,
} from "drizzle-orm/sqlite-proxy";
import type { DrizzleConfig } from "drizzle-orm/utils";
import { Context, Deferred, Effect, Exit, Scope } from "effect";
import { z, type ZodError } from "zod";
import {
  errorMessage,
  HostOperationError,
  type HostOperationErrorAggregate,
  toHostOperationError,
} from "../../effect/host-errors";
import {
  currentSqliteDriverRuntime,
  openSqliteDatabase,
  type SqliteDatabase,
  type SqliteDriverRuntime,
  type SqliteStatement,
  type SqliteValue,
  type SqliteValueRow,
} from "./sqlite-driver";
import { sqliteValueSchema } from "./sqlite-driver-values";

type SqliteRemoteMethod = Parameters<AsyncRemoteCallback>[2];
type SqliteRemoteRows = { rows: SqliteValueRow | SqliteValueRow[] };
export type SqliteDrizzleExecutor<TSchema extends Record<string, AnySQLiteTable>> =
  SqliteRemoteDatabase<TSchema>;

/** `TransactionError` is an extra failure that a wrapped session can add when a transaction starts. */
export type SqliteDrizzleSession<
  TSchema extends Record<string, AnySQLiteTable>,
  TransactionError = never,
> = {
  readonly database: SqliteDrizzleExecutor<TSchema>;
  readonly transactionKind: "read" | "write" | null;
  readonly afterCommit: (
    effect: Effect.Effect<void>,
  ) => Effect.Effect<void, HostOperationErrorAggregate>;
  readonly readTransaction: <A, E>(
    operation: string,
    use: (session: SqliteDrizzleSession<TSchema, TransactionError>) => Effect.Effect<A, E>,
  ) => Effect.Effect<A, E | HostOperationErrorAggregate | TransactionError>;
  readonly execute: <A, Details extends object>(
    run: (database: SqliteDrizzleExecutor<TSchema>) => PromiseLike<A>,
    operation: string,
    details?: Readonly<Details>,
  ) => Effect.Effect<A, HostOperationErrorAggregate>;
  readonly transaction: <A, E>(
    operation: string,
    use: (session: SqliteDrizzleSession<TSchema, TransactionError>) => Effect.Effect<A, E>,
  ) => Effect.Effect<A, E | HostOperationErrorAggregate | TransactionError>;
};

export type SqliteDrizzleConnection<TSchema extends Record<string, AnySQLiteTable>> = {
  readonly close: Effect.Effect<void, HostOperationErrorAggregate>;
  readonly database: SqliteRemoteDatabase<TSchema>;
  readonly session: SqliteDrizzleSession<TSchema>;
};

export type OpenSqliteDrizzleConnectionInput<TSchema extends Record<string, AnySQLiteTable>> = {
  readonly config: DrizzleConfig<TSchema>;
  readonly configureWal: boolean;
  readonly configureHostDatabase?: boolean;
  readonly databasePath: string;
  readonly runtime?: SqliteDriverRuntime;
};

export const openSqliteDrizzleConnection = <TSchema extends Record<string, AnySQLiteTable>>({
  config,
  configureWal,
  configureHostDatabase = false,
  databasePath,
  runtime = currentSqliteDriverRuntime(),
}: OpenSqliteDrizzleConnectionInput<TSchema>): Effect.Effect<
  SqliteDrizzleConnection<TSchema>,
  HostOperationErrorAggregate,
  Scope.Scope
> =>
  Effect.gen(function* () {
    const sqlite = yield* openSqliteDatabase(databasePath, runtime);
    const statementCache = createSqliteStatementCache(sqlite);
    const closeCompletion = yield* Deferred.make<void, HostOperationErrorAggregate>();
    let closeStarted = false;
    const close = Effect.uninterruptible(
      Effect.gen(function* () {
        const ownsClose = yield* Effect.sync(() => {
          if (closeStarted) return false;
          closeStarted = true;
          return true;
        });
        if (!ownsClose) {
          return yield* Deferred.await(closeCompletion);
        }
        yield* statementCache.clear;
        const closeExit = yield* Effect.exit(sqlite.close());
        yield* Deferred.done(closeCompletion, closeExit);
        if (Exit.isFailure(closeExit)) {
          return yield* Effect.failCause(closeExit.cause);
        }
      }),
    );
    const scope = yield* Effect.scope;
    yield* Scope.addFinalizer(
      scope,
      close.pipe(
        Effect.catch((cause) =>
          Effect.logWarning(`Failed to close the SQLite database: ${cause.message}`),
        ),
      ),
    );
    yield* configureDatabase(sqlite, configureWal, configureHostDatabase);

    let activeSignal: AbortSignal | undefined;
    const database = drizzle(
      makeRemoteCallback(sqlite, statementCache, () => activeSignal),
      config,
    );
    const execute: SqliteDrizzleSession<TSchema>["execute"] = (run, operation, details) =>
      Effect.tryPromise({
        try: (signal) => {
          const previous = activeSignal;
          activeSignal = signal;
          return Promise.resolve(run(database)).finally(() => {
            activeSignal = previous;
          });
        },
        catch: (cause) =>
          details === undefined
            ? toHostOperationError(cause, operation)
            : toHostOperationError(cause, operation, details),
      });
    return {
      close,
      database,
      session: makeSession(database, execute, sqlite),
    };
  });

/**
 * Opens a SQLite file with the connection rules of the host database, and runs `prepare` on it,
 * such as its migrations. A failed open or `prepare` closes the file. `release` closes it.
 */
export const openManagedSqliteConnection = <TSchema extends Record<string, AnySQLiteTable>, A, E>(
  {
    databasePath,
    schema,
    directoryOperation,
  }: { databasePath: string; schema: TSchema; directoryOperation: string },
  prepare: (session: SqliteDrizzleSession<TSchema>) => Effect.Effect<A, E>,
) =>
  Effect.gen(function* () {
    yield* Effect.tryPromise({
      try: () => mkdir(path.dirname(databasePath), { recursive: true }),
      catch: (cause) =>
        new HostOperationError({
          operation: directoryOperation,
          message: errorMessage(cause),
          cause,
          details: { databasePath },
        }),
    });
    const scope = yield* Scope.make();
    const openExit = yield* Effect.exit(
      Effect.gen(function* () {
        const connection = yield* openSqliteDrizzleConnection<TSchema>({
          databasePath,
          configureWal: false,
          configureHostDatabase: true,
          config: { schema },
        }).pipe(Scope.provide(scope));
        const prepared = yield* prepare(connection.session);
        return {
          release: connection.close.pipe(Effect.ensuring(Scope.close(scope, Exit.void))),
          session: connection.session,
          prepared,
        };
      }),
    );
    if (Exit.isFailure(openExit)) {
      yield* Scope.close(scope, openExit);
      return yield* Effect.failCause(openExit.cause);
    }
    return openExit.value;
  });

const unsupportedParameterValue = (cause: ZodError): HostOperationError =>
  new HostOperationError({
    operation: "sqlite.drizzleParameter",
    message: "Unsupported SQLite parameter value.",
    cause,
  });

const STATEMENT_CACHE_MAX_ENTRIES = 128;
const CACHEABLE_SQL_PATTERN = /^\s*(?:select|insert|update|delete|with)\b/i;

type SqliteStatementCache = {
  readonly getOrPrepare: (
    query: string,
  ) => Effect.Effect<SqliteStatement, HostOperationErrorAggregate>;
  readonly evict: (query: string) => Effect.Effect<void>;
  readonly clear: Effect.Effect<void>;
};

const createSqliteStatementCache = (database: SqliteDatabase): SqliteStatementCache => {
  const entries = new Map<string, SqliteStatement>();
  const finalizeIgnored = (statement: SqliteStatement) => statement.close().pipe(Effect.ignore);
  return {
    getOrPrepare: (query) =>
      Effect.suspend(() => {
        const existing = entries.get(query);
        if (existing) {
          entries.delete(query);
          entries.set(query, existing);
          return Effect.succeed(existing);
        }
        return database.prepare(query).pipe(
          Effect.tap((statement) =>
            Effect.suspend(() => {
              const evicted: SqliteStatement[] = [];
              entries.set(query, statement);
              while (entries.size > STATEMENT_CACHE_MAX_ENTRIES) {
                const oldestKey = entries.keys().next().value;
                if (oldestKey === undefined) break;
                const oldestStatement = entries.get(oldestKey);
                entries.delete(oldestKey);
                if (oldestStatement) evicted.push(oldestStatement);
              }
              return evicted.length === 0
                ? Effect.void
                : Effect.forEach(evicted, finalizeIgnored, { discard: true });
            }),
          ),
        );
      }),
    evict: (query) =>
      Effect.suspend(() => {
        const statement = entries.get(query);
        if (!statement) return Effect.void;
        entries.delete(query);
        return finalizeIgnored(statement);
      }),
    clear: Effect.suspend(() => {
      if (entries.size === 0) return Effect.void;
      const statements = [...entries.values()];
      entries.clear();
      return Effect.forEach(statements, finalizeIgnored, { discard: true });
    }),
  };
};

const EMPTY_SQLITE_VALUE_ROWS: SqliteValueRow[] = [];

const runStatement = (
  statement: SqliteStatement,
  params: readonly SqliteValue[],
  method: SqliteRemoteMethod,
): Effect.Effect<SqliteRemoteRows, HostOperationErrorAggregate> => {
  if (method === "run") {
    return statement.run(...params).pipe(Effect.as({ rows: EMPTY_SQLITE_VALUE_ROWS }));
  }
  if (method === "get") {
    return statement.values(...params).pipe(Effect.map((rows) => ({ rows: rows[0] ?? [] })));
  }
  return statement.values(...params).pipe(Effect.map((rows) => ({ rows })));
};

const executeRemoteQuery = (
  database: SqliteDatabase,
  statementCache: SqliteStatementCache,
  query: string,
  params: readonly SqliteValue[],
  method: SqliteRemoteMethod,
): Effect.Effect<SqliteRemoteRows, HostOperationErrorAggregate> => {
  if (CACHEABLE_SQL_PATTERN.test(query)) {
    return statementCache
      .getOrPrepare(query)
      .pipe(
        Effect.flatMap((statement) =>
          runStatement(statement, params, method).pipe(
            Effect.tapError(() => statementCache.evict(query)),
          ),
        ),
      );
  }
  return Effect.gen(function* () {
    yield* statementCache.clear;
    const statement = yield* database.prepare(query);
    return yield* runStatement(statement, params, method).pipe(
      Effect.ensuring(statement.close().pipe(Effect.ignore)),
    );
  });
};

const sqliteParamsSchema = z.compile(z.array(sqliteValueSchema));

const validateSqliteParams = (
  params: unknown[],
): { ok: true; values: SqliteValue[] } | { ok: false; error: HostOperationError } => {
  if (params.length === 0) {
    return { ok: true, values: [] };
  }
  const parsed = sqliteParamsSchema.safeParse(params);
  if (!parsed.success) {
    return { ok: false, error: unsupportedParameterValue(parsed.error) };
  }
  return { ok: true, values: parsed.data };
};

const makeRemoteCallback =
  (
    database: SqliteDatabase,
    statementCache: SqliteStatementCache,
    currentSignal: () => AbortSignal | undefined,
  ): AsyncRemoteCallback =>
  (query, params, method) => {
    const validated = validateSqliteParams(params);
    if (!validated.ok) {
      return Promise.reject(validated.error);
    }
    return Effect.runPromise(
      executeRemoteQuery(database, statementCache, query, validated.values, method),
      { signal: currentSignal() },
    );
  };

const configureDatabase = (
  database: SqliteDatabase,
  configureWal: boolean,
  configureHostDatabase: boolean,
): Effect.Effect<void, HostOperationErrorAggregate> =>
  database.exec("PRAGMA busy_timeout = 0; PRAGMA foreign_keys = ON;").pipe(
    Effect.andThen(
      configureHostDatabase
        ? configureHostJournal(database)
        : configureWal
          ? database.exec("PRAGMA journal_mode = WAL;")
          : Effect.void,
    ),
    Effect.mapError((cause) => toHostOperationError(cause, "sqlite.configureDatabase")),
  );

/** SQLite reports a refused journal change only through the returned mode. */
const configureHostJournal = (
  database: SqliteDatabase,
): Effect.Effect<void, HostOperationErrorAggregate> =>
  Effect.gen(function* () {
    const statement = yield* database.prepare("PRAGMA journal_mode = DELETE");
    const rows = yield* statement
      .values()
      .pipe(Effect.ensuring(statement.close().pipe(Effect.ignore)));
    const mode = rows[0]?.[0];
    if (mode !== "delete")
      return yield* new HostOperationError({
        operation: "sqlite.configureDatabase",
        message: `The host database stayed in journal mode ${String(mode)}. Stop every OpenDucktor host that uses this config root, then start one host again.`,
      });
    yield* database.exec("PRAGMA synchronous = EXTRA;");
  });

const makeSession = <TSchema extends Record<string, AnySQLiteTable>>(
  database: SqliteDrizzleExecutor<TSchema>,
  execute: SqliteDrizzleSession<TSchema>["execute"],
  native: SqliteDatabase,
  transactionKind: "read" | "write" | null = null,
  currentTransaction = Context.Reference<SqliteDrizzleSession<TSchema> | null>(
    `sqlite-transaction:${crypto.randomUUID()}`,
    { defaultValue: () => null },
  ),
  committedEffects: Effect.Effect<void>[] = [],
): SqliteDrizzleSession<TSchema> => {
  const runTransaction = <A, E>(
    operation: string,
    kind: "read" | "write",
    use: (session: SqliteDrizzleSession<TSchema>) => Effect.Effect<A, E>,
  ): Effect.Effect<A, E | HostOperationErrorAggregate> => {
    const run = (): Effect.Effect<A, E | HostOperationErrorAggregate> => {
      if (transactionKind !== null) {
        if (transactionKind === "read" && kind === "write") {
          return Effect.fail(
            new HostOperationError({
              operation,
              message:
                "A database write cannot run inside a read snapshot. Start a separate write transaction.",
            }),
          );
        }
        return use(session);
      }
      // Native Effects keep lock waits cancelable and run rollback in this resource scope.
      return Effect.suspend(() => {
        let committed = false;
        const afterCommit: Effect.Effect<void>[] = [];
        const transaction = makeSession(
          database,
          execute,
          native,
          kind,
          currentTransaction,
          afterCommit,
        );
        return Effect.uninterruptibleMask((restore) =>
          restore(native.exec(kind === "write" ? "BEGIN IMMEDIATE" : "BEGIN")).pipe(
            Effect.andThen(
              restore(
                use(transaction).pipe(Effect.provideService(currentTransaction, transaction)),
              ),
            ),
            Effect.flatMap((value) =>
              native.exec("COMMIT").pipe(
                Effect.tap(() =>
                  Effect.sync(() => {
                    committed = true;
                  }),
                ),
                Effect.andThen(Effect.forEach(afterCommit, (effect) => effect, { discard: true })),
                Effect.as(value),
              ),
            ),
            Effect.onExit(() =>
              committed
                ? Effect.void
                : native
                    .inTransaction()
                    .pipe(
                      Effect.flatMap((active) => (active ? native.exec("ROLLBACK") : Effect.void)),
                    ),
            ),
          ),
        );
      });
    };
    return Effect.flatMap(currentTransaction, (current) => {
      if (current === null || current === session) return run();
      return kind === "write"
        ? current.transaction(operation, use)
        : current.readTransaction(operation, use);
    });
  };
  const session: SqliteDrizzleSession<TSchema> = {
    database,
    execute,
    transactionKind,
    afterCommit: (effect) =>
      Effect.flatMap(currentTransaction, (current) => {
        if (current !== null && current !== session) return current.afterCommit(effect);
        return transactionKind === "write"
          ? Effect.gen(function* () {
              const context = yield* Effect.context<never>();
              committedEffects.push(effect.pipe(Effect.provideContext(context)));
            })
          : Effect.fail(
              new HostOperationError({
                operation: "sqlite.afterCommit",
                message: "An after-commit action requires an active write transaction.",
              }),
            );
      }),
    transaction: (operation, use) => runTransaction(operation, "write", use),
    readTransaction: (operation, use) => runTransaction(operation, "read", use),
  };
  return session;
};
