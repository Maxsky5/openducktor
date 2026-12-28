import { randomUUID } from "node:crypto";
import path from "node:path";
import { eq } from "drizzle-orm";
import { Effect } from "effect";
import { assertConfigRootAdmitted } from "../../../config/openducktor-config-dir";
import {
  HostOperationError,
  type HostOperationErrorAggregate,
  type HostValidationErrorAggregate,
} from "../../../effect/host-errors";
import { openManagedSqliteConnection } from "../../../infrastructure/sqlite/sqlite-drizzle-client";
import { runnerMigrationsFolder } from "../sqlite-migration-assets";
import { applyMigrations } from "../sqlite-migrations";
import {
  runnerIdentity,
  runnerStoreSchema,
  type RunnerStoreSession,
} from "./sqlite-runner-store-schema";

/**
 * The runner store of a config root. Migrations run on this file, so it refuses a production config
 * root that no entry point admitted.
 */
export const resolveRunnerStorePath = (configRoot: string): string => {
  assertConfigRootAdmitted(configRoot);
  return path.join(configRoot, "runner.sqlite");
};

export type ManagedRunnerStoreConnection = {
  release: Effect.Effect<void, HostOperationErrorAggregate>;
  session: RunnerStoreSession;
  runnerId: string;
};

/**
 * Returns the ID of the runner, and creates it at the first start. Instances that share one config
 * root use the same store, so the first insert wins and every instance reads that ID.
 */
const ensureRunnerIdentity = (session: RunnerStoreSession) =>
  session.transaction("runnerStore.ensureIdentity", (transaction) =>
    Effect.gen(function* () {
      yield* transaction.execute(
        (db) =>
          db
            .insert(runnerIdentity)
            .values({ singletonId: 1, runnerId: randomUUID() })
            .onConflictDoNothing(),
        "runnerStore.insertIdentity",
      );
      const rows = yield* transaction.execute(
        (db) =>
          db
            .select({ runnerId: runnerIdentity.runnerId })
            .from(runnerIdentity)
            .where(eq(runnerIdentity.singletonId, 1)),
        "runnerStore.readIdentity",
      );
      // The insert above leaves one row in the same transaction.
      return rows[0]!.runnerId;
    }),
  );

const migrationFailure = (storePath: string, cause: { message: string }) =>
  new HostOperationError({
    operation: "runnerStore.migrate",
    message: `Runner store migration failed. Resolve the database error before retrying: ${cause.message}`,
    cause,
    details: { storePath },
  });

/**
 * Opens the runner store with the connection rules of the host database, applies its migrations,
 * and reads the runner ID.
 */
export const openRunnerStoreConnection = (
  storePath: string,
): Effect.Effect<
  ManagedRunnerStoreConnection,
  HostOperationErrorAggregate | HostValidationErrorAggregate
> =>
  openManagedSqliteConnection(
    {
      databasePath: storePath,
      schema: runnerStoreSchema,
      directoryOperation: "runnerStore.createDirectory",
    },
    (session) =>
      applyMigrations(session, runnerMigrationsFolder, storePath, "exact", [
        { originalIndex: 1, originalDate: 1797195134816, currentIndex: 2 },
      ]).pipe(
        Effect.mapError((cause) => migrationFailure(storePath, cause)),
        Effect.andThen(ensureRunnerIdentity(session)),
      ),
  ).pipe(
    Effect.map(({ release, session, prepared }) => ({ release, session, runnerId: prepared })),
  );

/**
 * Prepares the runner store of a config root for the host database migration: its tables and its
 * runner ID exist after this step.
 */
export const prepareRunnerStore = (storePath: string) =>
  Effect.acquireUseRelease(
    openRunnerStoreConnection(storePath),
    (connection) => Effect.succeed(connection.runnerId),
    (connection) => connection.release.pipe(Effect.orDie),
  );
