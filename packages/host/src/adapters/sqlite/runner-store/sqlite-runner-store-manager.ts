import { Effect } from "effect";
import {
  HostOperationError,
  type HostOperationErrorAggregate,
  type HostValidationErrorAggregate,
} from "../../../effect/host-errors";
import { createSerialLane } from "../../../effect/serial-gate";
import type { SqliteDrizzleExecutor } from "../../../infrastructure/sqlite/sqlite-drizzle-client";
import {
  openRunnerStoreConnection,
  resolveRunnerStorePath,
  type ManagedRunnerStoreConnection,
} from "./sqlite-runner-store-connection";
import type { RunnerStoreSession, runnerStoreSchema } from "./sqlite-runner-store-schema";

/** The failures of the runner store: its open, migration, and statements. */
type RunnerStoreError = HostOperationErrorAggregate | HostValidationErrorAggregate;

type SqliteRunnerStoreProvider = <A, E>(
  operation: string,
  use: (session: RunnerStoreSession) => Effect.Effect<A, E>,
) => Effect.Effect<A, E | RunnerStoreError>;

/** The runner store of one runner: one connection that its operations share in order. */
export type SqliteRunnerStoreManager = {
  /** The ID of the runner. The first read opens the store. */
  readonly runnerId: () => Effect.Effect<string, RunnerStoreError>;
  readonly withRunnerStore: SqliteRunnerStoreProvider;
  /** Runs one statement of the runner store. */
  readonly query: <A>(
    operation: string,
    run: (db: SqliteDrizzleExecutor<typeof runnerStoreSchema>) => PromiseLike<A>,
  ) => Effect.Effect<A, RunnerStoreError>;
  readonly dispose: () => Effect.Effect<void, HostOperationErrorAggregate>;
};

export const createSqliteRunnerStoreManager = ({
  configRoot,
}: {
  configRoot: string;
}): SqliteRunnerStoreManager => {
  const storePath = resolveRunnerStorePath(configRoot);
  const operations = createSerialLane();
  let connection: ManagedRunnerStoreConnection | null = null;
  let stopped = false;
  const current = Effect.gen(function* () {
    if (stopped)
      return yield* new HostOperationError({
        operation: "runnerStore.acquireConnection",
        message: "The runner store is stopping and cannot accept a new operation.",
      });
    connection ??= yield* openRunnerStoreConnection(storePath);
    return connection;
  });
  const withRunnerStore: SqliteRunnerStoreProvider = (operation, use) =>
    operations
      .run(Effect.flatMap(current, (open) => use(open.session)))
      .pipe(Effect.withSpan(operation));
  return {
    runnerId: () => operations.run(Effect.map(current, (open) => open.runnerId)),
    withRunnerStore,
    query: (operation, run) =>
      withRunnerStore(operation, (session) => session.execute(run, operation)),
    dispose: () =>
      operations.run(
        Effect.gen(function* () {
          stopped = true;
          if (!connection) return;
          const open = connection;
          connection = null;
          yield* open.release;
        }),
      ),
  };
};
