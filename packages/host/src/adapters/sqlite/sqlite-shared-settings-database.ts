import { jsonValuesEqual, repoConfigSchema } from "@openducktor/contracts";
import { eq, sql } from "drizzle-orm";
import { Effect } from "effect";
import { HostValidationError, toHostOperationError } from "../../effect/host-errors";
import type {
  SharedFilesTrustRecord,
  SharedSettingsDatabase,
} from "../../ports/settings-config-port";
import { applyHostSharedConfigEdits, readHostSharedConfig } from "./sqlite-host-settings-store";
import { applyRuntimeProfileWritePlanInSession } from "./sqlite-runtime-profiles-store";
import { workspaces, workspaceRemovals } from "./sqlite-host-settings-schema";
import {
  missingHostSettings,
  readHostAutopilotSettings,
  readHostGlobalConfig,
  readHostRepoConfig,
  readHostRepoConfigByRepoPath,
} from "./sqlite-host-settings-store-reads";
import { validateHostSettings } from "./sqlite-host-settings-store-validation";
import type { SqliteHostDatabaseManager } from "./sqlite-task-repository-context";
import { hostMetadata, type HostDatabaseSession } from "./sqlite-host-database-schema";

const operation = "hostSettings.update";
const readOperation = "hostSettings.read";
const trustOperation = "hostSettings.sharedFilesTrust";
const settingsError = (cause: unknown) =>
  cause instanceof HostValidationError ? cause : toHostOperationError(cause, operation);

/** The trust columns of a workspace row. */
const trustColumns = {
  repoPath: workspaces.repoPath,
  trustedRepoPath: workspaces.sharedFilesTrustedRepoPath,
  commandsDigest: workspaces.sharedFilesTrustedCommandsDigest,
};

const readTrustRow = (session: HostDatabaseSession, workspaceId: string, label: string) =>
  session
    .execute(
      (db) =>
        db.select(trustColumns).from(workspaces).where(eq(workspaces.workspaceId, workspaceId)),
      label,
    )
    .pipe(Effect.map(([row]) => row));

const trustRecordOf = (row: {
  readonly trustedRepoPath: string | null;
  readonly commandsDigest: string | null;
}): SharedFilesTrustRecord | null =>
  row.trustedRepoPath === null
    ? null
    : { repoPath: row.trustedRepoPath, commandsDigest: row.commandsDigest };

export const createSqliteSharedSettingsDatabase = (
  manager: Pick<SqliteHostDatabaseManager, "withHostDatabase">,
): SharedSettingsDatabase => {
  const read = <A, E>(use: (session: HostDatabaseSession) => Effect.Effect<A, E>) =>
    manager.withHostDatabase(readOperation, use).pipe(Effect.mapError(settingsError));
  // A read of more than one statement reads one snapshot.
  const readSnapshot = <A, E>(use: (session: HostDatabaseSession) => Effect.Effect<A, E>) =>
    read((session) => session.readTransaction(readOperation, use));
  const catalogSchema = repoConfigSchema.pick({
    workspaceId: true,
    workspaceName: true,
    abbreviation: true,
    tileColor: true,
    repoPath: true,
    worktreeBasePath: true,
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
                repoPath: workspaces.repoPath,
                worktreeBasePath: workspaces.worktreeBasePath,
                closed: workspaces.closed,
              },
              removal: {
                removeTaskWorktrees: workspaceRemovals.removeTaskWorktrees,
                phase: workspaceRemovals.phase,
                pendingWorktreePath: workspaceRemovals.pendingWorktreePath,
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
              ? [
                  catalogSchema.parse({
                    ...row.workspace,
                    removal: row.removal ?? undefined,
                  }),
                ]
              : [],
          ),
        "workspace catalog",
      );
      return { catalogRevision: first.catalogRevision, workspaces: workspacesInCatalog };
    });

  return {
    readGlobalConfig: () => readSnapshot(readHostGlobalConfig),
    readAutopilotSettings: () => read(readHostAutopilotSettings),
    readRepoConfig: (workspaceId) => read((session) => readHostRepoConfig(session, workspaceId)),
    readRepoConfigByRepoPath: (repoPath) =>
      read((session) => readHostRepoConfigByRepoPath(session, repoPath)),
    readWorkspaceCatalogSnapshot: () =>
      manager
        .withHostDatabase("hostSettings.readCatalog", readCatalog)
        .pipe(Effect.mapError(settingsError)),
    readConfig: (workspaceIds) =>
      readSnapshot((session) => readHostSharedConfig(session, workspaceIds)),
    readSharedFilesTrust: (workspaceId) =>
      read((session) =>
        readTrustRow(session, workspaceId, readOperation).pipe(
          Effect.map((row) => (row ? trustRecordOf(row) : null)),
        ),
      ),
    updateSharedFilesTrust: (scope, change) =>
      manager
        .withHostDatabase(trustOperation, (session) =>
          session.transaction(trustOperation, (transaction) =>
            Effect.gen(function* () {
              const row = yield* readTrustRow(transaction, scope.workspaceId, trustOperation);
              if (!row || row.repoPath !== scope.repoPath)
                return yield* new HostValidationError({
                  field: "repoPath",
                  message:
                    "The repository path changed. Reload Repository Settings, then try again.",
                });
              const current = trustRecordOf(row);
              const next = change(current);
              if (jsonValuesEqual(current, next)) return;
              yield* transaction.execute(
                (db) =>
                  db
                    .update(workspaces)
                    .set({
                      sharedFilesTrustedRepoPath: next?.repoPath ?? null,
                      sharedFilesTrustedCommandsDigest: next?.commandsDigest ?? null,
                    })
                    .where(eq(workspaces.workspaceId, scope.workspaceId)),
                trustOperation,
              );
            }),
          ),
        )
        .pipe(Effect.mapError(settingsError)),
    updateConfig: (change, workspaceIds, options) =>
      manager
        .withHostDatabase(operation, (session) =>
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
              let profilesChanged = false;
              if (options?.runtimeProfilePlan) {
                yield* applyRuntimeProfileWritePlanInSession(
                  transaction,
                  options.runtimeProfilePlan,
                );
                profilesChanged =
                  options.runtimeProfilePlan.create.length > 0 ||
                  options.runtimeProfilePlan.update.length > 0 ||
                  options.runtimeProfilePlan.remove.length > 0;
              }
              const edits = yield* applyHostSharedConfigEdits(
                transaction,
                current,
                next,
                options?.runtimeProfilePlan ? { skipDefaultProfileMirror: true } : undefined,
              );
              if (edits.membershipChanged)
                yield* transaction.execute(
                  (db) =>
                    db
                      .update(hostMetadata)
                      .set({ catalogRevision: sql`${hostMetadata.catalogRevision} + 1` })
                      .where(eq(hostMetadata.singletonId, 1)),
                  operation,
                );
              return { current, next, changed: profilesChanged || edits.changed };
            }),
          ),
        )
        .pipe(Effect.mapError(settingsError)),
  };
};
