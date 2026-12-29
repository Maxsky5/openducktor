import { eq, sql } from "drizzle-orm";
import { Effect } from "effect";
import { serverRepoConfigSchema } from "../../config/server-settings";
import {
  HostInvariantError,
  HostValidationError,
  toHostOperationError,
} from "../../effect/host-errors";
import type { SharedSettingsDatabase } from "../../ports/settings-config-port";
import { applyHostSharedConfigEdits, readHostSharedConfig } from "./sqlite-host-settings-store";
import {
  workspaces,
  workspaceRemovals,
  workspaceRunners,
  runners,
} from "./sqlite-host-settings-schema";
import {
  missingHostSettings,
  readHostAutopilotSettings,
  readHostGlobalConfig,
  readHostRepoConfig,
} from "./sqlite-host-settings-store-reads";
import { validateHostSettings } from "./sqlite-host-settings-store-validation";
import type { SqliteHostDatabaseManager } from "./sqlite-task-repository-context";
import { hostMetadata, type HostDatabaseSession } from "./sqlite-host-database-schema";

const operation = "hostSettings.update";
const readOperation = "hostSettings.read";
const settingsError = (cause: unknown) =>
  cause instanceof HostValidationError || cause instanceof HostInvariantError
    ? cause
    : toHostOperationError(cause, operation);

/** Tells the readers of the catalog that a workspace or one of its bindings changed. */
export const bumpCatalogRevision = (session: HostDatabaseSession) =>
  session.execute(
    (db) =>
      db
        .update(hostMetadata)
        .set({ catalogRevision: sql`${hostMetadata.catalogRevision} + 1` })
        .where(eq(hostMetadata.singletonId, 1)),
    operation,
  );

/**
 * The shared settings of the server database. They hold only server values, so no read or write
 * calls the runner.
 */
export const createSqliteSharedSettingsDatabase = (
  manager: Pick<SqliteHostDatabaseManager, "withHostDatabase">,
): SharedSettingsDatabase => {
  const withDatabase = <A, E>(
    use: (session: HostDatabaseSession) => Effect.Effect<A, E>,
    label = readOperation,
  ) => manager.withHostDatabase(label, use).pipe(Effect.mapError(settingsError));
  const catalogSchema = serverRepoConfigSchema.pick({
    workspaceId: true,
    workspaceName: true,
    abbreviation: true,
    tileColor: true,
    closed: true,
    removal: true,
  });

  const readCatalog = (session: HostDatabaseSession) =>
    Effect.gen(function* () {
      const rows = yield* session.execute(
        (db) =>
          db
            .select({
              catalogRevision: hostMetadata.catalogRevision,
              workspace: {
                workspaceId: workspaces.workspaceId,
                workspaceName: workspaces.workspaceName,
                abbreviation: workspaces.abbreviation,
                tileColor: workspaces.tileColor,
                closed: workspaces.closed,
              },
              removal: {
                removeTaskWorktrees: workspaceRemovals.removeTaskWorktrees,
                phase: workspaceRemovals.phase,
              },
            })
            .from(hostMetadata)
            .leftJoin(workspaces, sql`true`)
            .leftJoin(workspaceRemovals, eq(workspaceRemovals.workspaceId, workspaces.workspaceId))
            .where(eq(hostMetadata.singletonId, 1)),
        "hostSettings.readCatalog",
      );
      const [first] = rows;
      if (!first) return yield* missingHostSettings();
      const workspacesInCatalog = yield* validateHostSettings(
        () =>
          rows.flatMap((row) =>
            row.workspace
              ? [catalogSchema.parse({ ...row.workspace, removal: row.removal ?? undefined })]
              : [],
          ),
        "workspace catalog",
      );
      return { catalogRevision: first.catalogRevision, workspaces: workspacesInCatalog };
    });

  return {
    withPreferenceWrite: (change) =>
      withDatabase(
        (session) => session.transaction("hostSettings.preferences", () => change),
        operation,
      ),
    readGlobalConfig: () =>
      withDatabase((session) => session.readTransaction(readOperation, readHostGlobalConfig)),
    readAutopilotSettings: () => withDatabase(readHostAutopilotSettings),
    readRepoConfig: (workspaceId) =>
      withDatabase((session) => readHostRepoConfig(session, workspaceId)),
    bumpCatalogRevision: () =>
      withDatabase((session) => bumpCatalogRevision(session), operation).pipe(Effect.asVoid),
    readWorkspaceCatalogSnapshot: () => withDatabase(readCatalog, "hostSettings.readCatalog"),
    readConfig: (workspaceIds) =>
      withDatabase((session) =>
        session.readTransaction(readOperation, (transaction) =>
          readHostSharedConfig(transaction, workspaceIds),
        ),
      ),
    updateConfig: (change, workspaceIds, bind) =>
      withDatabase(
        (session) =>
          session.transaction(operation, (transaction) =>
            Effect.gen(function* () {
              const current = yield* readHostSharedConfig(transaction, workspaceIds);
              const catalog =
                workspaceIds === undefined
                  ? Object.values(current.workspaces)
                  : workspaceIds.length === 0
                    ? []
                    : (yield* readCatalog(transaction)).workspaces;
              const next = yield* Effect.try({
                try: () => change(structuredClone(current), catalog),
                catch: settingsError,
              });
              const edits = yield* applyHostSharedConfigEdits(transaction, current, next);
              if (bind) {
                const [owner] = yield* transaction.execute(
                  (db) => db.select().from(runners).where(eq(runners.runnerId, bind.runnerId)),
                  operation,
                );
                if (
                  !owner ||
                  owner.revokedAtMs !== null ||
                  !next.workspaces[bind.workspaceId] ||
                  next.workspaces[bind.workspaceId]?.removal
                )
                  return yield* new HostValidationError({
                    field: "runnerId",
                    message:
                      "Cannot attach this checkout. Check the workspace and runner registration.",
                  });
                yield* transaction.execute(
                  (db) => db.insert(workspaceRunners).values(bind).onConflictDoNothing(),
                  operation,
                );
              }
              if (edits.membershipChanged || bind) yield* bumpCatalogRevision(transaction);
              return { current, next, changed: edits.changed || !!bind };
            }),
          ),
        operation,
      ),
  };
};
