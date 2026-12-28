import { readRunnerId, type RunnerIdSource } from "../../ports/runner-registry-port";
import type { RuntimeProfileId } from "@openducktor/contracts";
import { and, eq, inArray, isNotNull, sql } from "drizzle-orm";
import { Effect } from "effect";
import { HostValidationError, toHostOperationError } from "../../effect/host-errors";
import type {
  RuntimeProfileSessionsPort,
  RuntimeProfileStoreError,
} from "../../ports/runtime-profile-store-port";
import {
  runtimeHandoffs,
  taskSessions,
  workspaceSessions,
  type HostDatabaseSession,
} from "./sqlite-host-database-schema";
import { sqliteValues } from "./sqlite-parameters";
import type { SqliteHostDatabaseManager } from "./sqlite-task-repository-context";

const readOperation = "runtimeProfiles.read";

const storeError =
  (operation: string) =>
  (cause: unknown): RuntimeProfileStoreError =>
    cause instanceof HostValidationError ? cause : toHostOperationError(cause, operation);

const countSavedSessionsInSession = (
  session: HostDatabaseSession,
  runnerId: string,
  profileIds: readonly RuntimeProfileId[],
): Effect.Effect<Record<RuntimeProfileId, number>, RuntimeProfileStoreError> =>
  Effect.gen(function* () {
    const counts: Record<RuntimeProfileId, number> = Object.fromEntries(
      profileIds.map((id) => [id, 0]),
    );
    if (profileIds.length === 0) return counts;
    const ids = sqliteValues(profileIds);
    const rows = yield* session.execute(
      (db) =>
        db.values<[string, number]>(sql`
          select profile_id, count(*) from (
            select ${workspaceSessions.runtimeProfileId} as profile_id from ${workspaceSessions} where ${eq(workspaceSessions.runnerId, runnerId)} and ${inArray(workspaceSessions.runtimeProfileId, ids)}
            union all
            select ${taskSessions.runtimeProfileId} as profile_id from ${taskSessions} where ${eq(taskSessions.runnerId, runnerId)} and ${inArray(taskSessions.runtimeProfileId, ids)}
            union all
            select ${runtimeHandoffs.sourceRuntimeProfileId} as profile_id from ${runtimeHandoffs} where ${eq(runtimeHandoffs.runnerId, runnerId)} and ${and(isNotNull(runtimeHandoffs.workspaceSessionId), inArray(runtimeHandoffs.sourceRuntimeProfileId, ids))}
          ) group by profile_id
        `),
      readOperation,
    );
    for (const [profileId, count] of rows) {
      counts[profileId] = Number(count);
    }
    return counts;
  });

/** The counts and lookups of saved sessions by profile, in the session records of the server. */
export const createSqliteRuntimeProfileSessions = ({
  hostDatabase: manager,
  runnerId: owner,
}: {
  runnerId: RunnerIdSource;
  hostDatabase: Pick<SqliteHostDatabaseManager, "withHostDatabase">;
}): RuntimeProfileSessionsPort => ({
  countSavedSessions: (profileIds) =>
    Effect.flatMap(readRunnerId(owner), (runnerId) =>
      manager
        .withHostDatabase(readOperation, (session) =>
          session.readTransaction(readOperation, (tx) =>
            countSavedSessionsInSession(tx, runnerId, profileIds),
          ),
        )
        .pipe(Effect.mapError(storeError(readOperation))),
    ),
  findSessionProfileId: ({ runtimeKind, externalSessionId, workingDirectory }) =>
    Effect.flatMap(readRunnerId(owner), (runnerId) =>
      manager
        .withHostDatabase(readOperation, (session) =>
          session.execute((db) => {
            const wsDir = workingDirectory
              ? sql` and ${eq(workspaceSessions.workingDirectory, workingDirectory)}`
              : sql``;
            const taskDir = workingDirectory
              ? sql` and ${eq(taskSessions.workingDirectory, workingDirectory)}`
              : sql``;
            return db.values<[string]>(sql`
            select profile_id from (
              select 1 as ord, ${workspaceSessions.runtimeProfileId} as profile_id from ${workspaceSessions}
                where ${eq(workspaceSessions.runnerId, runnerId)} and ${eq(workspaceSessions.runtimeKind, runtimeKind)} and ${eq(workspaceSessions.externalSessionId, externalSessionId)}${wsDir}
              union all
              select 2 as ord, ${taskSessions.runtimeProfileId} as profile_id from ${taskSessions}
                where ${eq(taskSessions.runnerId, runnerId)} and ${eq(taskSessions.runtimeKind, runtimeKind)} and ${eq(taskSessions.externalSessionId, externalSessionId)}${taskDir}
              union all
              select 3 as ord, ${runtimeHandoffs.targetRuntimeProfileId} as profile_id from ${runtimeHandoffs}
                where ${eq(runtimeHandoffs.runnerId, runnerId)} and ${eq(runtimeHandoffs.targetRuntime, runtimeKind)} and ${eq(runtimeHandoffs.targetSessionId, externalSessionId)}
              union all
              select 4 as ord, ${runtimeHandoffs.sourceRuntimeProfileId} as profile_id from ${runtimeHandoffs}
                where ${eq(runtimeHandoffs.runnerId, runnerId)} and ${eq(runtimeHandoffs.sourceRuntime, runtimeKind)} and ${eq(runtimeHandoffs.sourceSessionId, externalSessionId)}
            ) order by ord limit 1
          `);
          }, readOperation),
        )
        .pipe(
          Effect.map((rows) => rows[0]?.[0] ?? null),
          Effect.mapError(storeError(readOperation)),
        ),
    ),
});
