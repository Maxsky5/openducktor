import path from "node:path";
import type { Effect } from "effect";
import type { HostOperationErrorAggregate } from "../../effect/host-errors";
import { openManagedSqliteConnection } from "../../infrastructure/sqlite/sqlite-drizzle-client";
import type { TaskStoreError } from "../../ports/task-repository-ports";
import { ensureSchema } from "./sqlite-host-database-migrations";
import { resolveRunnerStorePath } from "./runner-store/sqlite-runner-store-connection";
import { type HostDatabaseSession, hostDatabaseSchema } from "./sqlite-host-database-schema";

export type ManagedHostDatabaseConnection = {
  release: Effect.Effect<void, HostOperationErrorAggregate>;
  session: HostDatabaseSession;
};

export type OpenHostDatabaseConnection = (
  databasePath: string,
  initializeHeadless?: boolean,
) => Effect.Effect<ManagedHostDatabaseConnection, TaskStoreError>;

export const openHostDatabaseConnection: OpenHostDatabaseConnection = (
  databasePath,
  initializeHeadless,
) =>
  openManagedSqliteConnection(
    {
      databasePath,
      schema: hostDatabaseSchema,
      directoryOperation: "sqliteTaskRepository.createDatabaseDirectory",
    },
    // The runner store of the same config root takes the machine-local data of `0015`.
    (session) =>
      ensureSchema(
        session,
        databasePath,
        resolveRunnerStorePath(path.dirname(databasePath)),
        initializeHeadless,
      ),
  );
