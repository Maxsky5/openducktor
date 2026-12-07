import {
  RUNTIME_DESCRIPTORS_BY_KIND,
  runtimeKindSchema,
  runtimeProfileSettingsSchema,
  runtimeProfileVariableSchema,
  type RuntimeProfileId,
} from "@openducktor/contracts";
import { and, asc, eq, inArray, isNotNull, isNull, sql } from "drizzle-orm";
import { Effect } from "effect";
import { z } from "zod";
import { HostValidationError, toHostOperationError } from "../../effect/host-errors";
import type {
  RemovedRuntimeProfileSummary,
  RuntimeProfileDbWritePlan,
  RuntimeProfileStoreError,
  RuntimeProfileStorePort,
  StoredRuntimeProfile,
} from "../../ports/runtime-profile-store-port";
import {
  runtimeHandoffs,
  taskSessions,
  workspaceSessions,
  type HostDatabaseSession,
} from "./sqlite-host-database-schema";
import { sqliteValues } from "./sqlite-parameters";
import { type RuntimeProfileRow, runtimeProfiles } from "./sqlite-runtime-settings-schema";
import type { SqliteHostDatabaseManager } from "./sqlite-task-repository-context";

const readOperation = "runtimeProfiles.read";
const writeOperation = "runtimeProfiles.write";

const storedArgumentsSchema = z.array(z.string());
const storedEnvironmentSchema = z.array(runtimeProfileVariableSchema);

const storeError =
  (operation: string) =>
  (cause: unknown): RuntimeProfileStoreError =>
    cause instanceof HostValidationError ? cause : toHostOperationError(cause, operation);

export const defaultProfileDisplayName = (runtimeKind: string): string => {
  const parsed = runtimeKindSchema.safeParse(runtimeKind);
  return parsed.success ? RUNTIME_DESCRIPTORS_BY_KIND[parsed.data].label : runtimeKind;
};

const decodeRuntimeProfileRow = (
  row: RuntimeProfileRow,
): Effect.Effect<StoredRuntimeProfile, HostValidationError> =>
  Effect.try({
    try: () => {
      const parsed = runtimeProfileSettingsSchema.parse({
        id: row.id,
        runtimeKind: row.runtimeKind,
        name: row.name,
        enabled: row.enabled,
        executablePath: row.executablePath,
        loginFolder: row.loginFolder,
        arguments: storedArgumentsSchema.parse(JSON.parse(row.argumentsJson)),
        environment: storedEnvironmentSchema.parse(JSON.parse(row.environmentJson)),
      });
      return {
        ...parsed,
        createdAt: row.createdAt,
        removedAt: row.removedAt,
        removed: row.removedAt !== null,
      };
    },
    catch: (cause) =>
      new HostValidationError({
        message: `Stored runtime profile "${row.id}" is invalid.`,
        cause,
      }),
  });

const readRuntimeProfilesFromSession = (
  session: HostDatabaseSession,
  options?: { includeRemoved?: boolean },
): Effect.Effect<StoredRuntimeProfile[], RuntimeProfileStoreError> =>
  Effect.gen(function* () {
    const includeRemoved = options?.includeRemoved ?? false;
    const rows = yield* session.execute(
      (db) =>
        db
          .select()
          .from(runtimeProfiles)
          .where(includeRemoved ? undefined : isNull(runtimeProfiles.removedAt))
          .orderBy(
            asc(runtimeProfiles.runtimeKind),
            asc(runtimeProfiles.createdAt),
            asc(runtimeProfiles.id),
          ),
      readOperation,
    );
    const profiles: StoredRuntimeProfile[] = [];
    for (const row of rows) {
      // Skip non-known legacy custom runtime kinds from profile lists unless valid RuntimeKind
      if (!runtimeKindSchema.safeParse(row.runtimeKind).success) continue;
      profiles.push(yield* decodeRuntimeProfileRow(row));
    }
    return profiles;
  });

const readRuntimeProfileByIdFromSession = (
  session: HostDatabaseSession,
  id: RuntimeProfileId,
): Effect.Effect<StoredRuntimeProfile | null, RuntimeProfileStoreError> =>
  Effect.gen(function* () {
    const [row] = yield* session.execute(
      (db) => db.select().from(runtimeProfiles).where(eq(runtimeProfiles.id, id)).limit(1),
      readOperation,
    );
    if (!row || !runtimeKindSchema.safeParse(row.runtimeKind).success) return null;
    return yield* decodeRuntimeProfileRow(row);
  });

export const applyRuntimeProfileWritePlanInSession = (
  session: HostDatabaseSession,
  plan: RuntimeProfileDbWritePlan,
): Effect.Effect<void, RuntimeProfileStoreError> =>
  Effect.gen(function* () {
    for (const removal of plan.remove) {
      yield* session.execute(
        (db) =>
          db
            .update(runtimeProfiles)
            .set({
              enabled: false,
              removedAt: removal.removedAt,
            })
            .where(and(eq(runtimeProfiles.id, removal.id), isNull(runtimeProfiles.removedAt))),
        writeOperation,
      );
    }

    if (plan.update.length > 1) {
      const updatedById = new Map(plan.update.map((profile) => [profile.id, profile]));
      const currentRows = yield* session.execute(
        (db) =>
          db
            .select({
              id: runtimeProfiles.id,
              runtimeKind: runtimeProfiles.runtimeKind,
              name: runtimeProfiles.name,
            })
            .from(runtimeProfiles)
            .where(
              and(
                inArray(runtimeProfiles.id, sqliteValues([...updatedById.keys()])),
                isNull(runtimeProfiles.removedAt),
              ),
            ),
        writeOperation,
      );
      const targetNamesByKind = new Map<string, Set<string>>();
      for (const profile of plan.update) {
        let names = targetNamesByKind.get(profile.runtimeKind);
        if (!names) {
          names = new Set<string>();
          targetNamesByKind.set(profile.runtimeKind, names);
        }
        names.add(profile.name.toLowerCase());
      }
      for (const row of currentRows) {
        const updated = updatedById.get(row.id);
        if (!updated) continue;
        const currentLower = row.name.toLowerCase();
        if (
          updated.name.toLowerCase() !== currentLower &&
          targetNamesByKind.get(row.runtimeKind)?.has(currentLower)
        ) {
          yield* session.execute(
            (db) =>
              db
                .update(runtimeProfiles)
                .set({ name: `__odt_rename_${row.id}_${crypto.randomUUID()}` })
                .where(and(eq(runtimeProfiles.id, row.id), isNull(runtimeProfiles.removedAt))),
            writeOperation,
          );
        }
      }
    }

    for (const profile of plan.update) {
      yield* session.execute(
        (db) =>
          db
            .update(runtimeProfiles)
            .set({
              name: profile.name,
              enabled: profile.enabled,
              executablePath: profile.executablePath,
              loginFolder: profile.loginFolder,
              argumentsJson: JSON.stringify(profile.arguments),
              environmentJson: JSON.stringify(profile.environment),
            })
            .where(and(eq(runtimeProfiles.id, profile.id), isNull(runtimeProfiles.removedAt))),
        writeOperation,
      );
    }

    for (const profile of plan.create) {
      yield* session.execute(
        (db) =>
          db.insert(runtimeProfiles).values({
            id: profile.id,
            runtimeKind: profile.runtimeKind,
            name: profile.name,
            enabled: profile.enabled,
            executablePath: profile.executablePath,
            loginFolder: profile.loginFolder,
            argumentsJson: JSON.stringify(profile.arguments),
            environmentJson: JSON.stringify(profile.environment),
            createdAt: profile.createdAt,
            removedAt: null,
          }),
        writeOperation,
      );
    }
  });

const countSavedSessionsInSession = (
  session: HostDatabaseSession,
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
            select ${workspaceSessions.runtimeProfileId} as profile_id from ${workspaceSessions} where ${inArray(workspaceSessions.runtimeProfileId, ids)}
            union all
            select ${taskSessions.runtimeProfileId} as profile_id from ${taskSessions} where ${inArray(taskSessions.runtimeProfileId, ids)}
            union all
            select ${runtimeHandoffs.sourceRuntimeProfileId} as profile_id from ${runtimeHandoffs} where ${and(isNotNull(runtimeHandoffs.workspaceSessionId), inArray(runtimeHandoffs.sourceRuntimeProfileId, ids))}
          ) group by profile_id
        `),
      readOperation,
    );
    for (const [profileId, count] of rows) {
      counts[profileId] = Number(count);
    }
    return counts;
  });

export const createSqliteRuntimeProfileStore = (
  manager: Pick<SqliteHostDatabaseManager, "withHostDatabase">,
): RuntimeProfileStorePort => ({
  list: (options) =>
    manager
      .withHostDatabase(readOperation, (session) =>
        readRuntimeProfilesFromSession(session, options),
      )
      .pipe(Effect.mapError(storeError(readOperation))),
  listRemovedSummaries: () =>
    manager
      .withHostDatabase(readOperation, (session) =>
        Effect.gen(function* () {
          const rows = yield* session.execute(
            (db) =>
              db
                .select({
                  id: runtimeProfiles.id,
                  runtimeKind: runtimeProfiles.runtimeKind,
                  name: runtimeProfiles.name,
                })
                .from(runtimeProfiles)
                .where(isNotNull(runtimeProfiles.removedAt))
                .orderBy(asc(runtimeProfiles.createdAt), asc(runtimeProfiles.id)),
            readOperation,
          );
          const result: RemovedRuntimeProfileSummary[] = [];
          for (const row of rows) {
            const parsedKind = runtimeKindSchema.safeParse(row.runtimeKind);
            if (!parsedKind.success) continue;
            result.push({ id: row.id, runtimeKind: parsedKind.data, name: row.name });
          }
          return result;
        }),
      )
      .pipe(Effect.mapError(storeError(readOperation))),
  getById: (id) =>
    manager
      .withHostDatabase(readOperation, (session) => readRuntimeProfileByIdFromSession(session, id))
      .pipe(Effect.mapError(storeError(readOperation))),
  countSavedSessions: (profileIds) =>
    manager
      .withHostDatabase(readOperation, (session) =>
        session.readTransaction(readOperation, (tx) => countSavedSessionsInSession(tx, profileIds)),
      )
      .pipe(Effect.mapError(storeError(readOperation))),
  findSessionProfileId: ({ runtimeKind, externalSessionId, workingDirectory }) =>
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
                where ${eq(workspaceSessions.runtimeKind, runtimeKind)} and ${eq(workspaceSessions.externalSessionId, externalSessionId)}${wsDir}
              union all
              select 2 as ord, ${taskSessions.runtimeProfileId} as profile_id from ${taskSessions}
                where ${eq(taskSessions.runtimeKind, runtimeKind)} and ${eq(taskSessions.externalSessionId, externalSessionId)}${taskDir}
              union all
              select 3 as ord, ${runtimeHandoffs.targetRuntimeProfileId} as profile_id from ${runtimeHandoffs}
                where ${eq(runtimeHandoffs.targetRuntime, runtimeKind)} and ${eq(runtimeHandoffs.targetSessionId, externalSessionId)}
              union all
              select 4 as ord, ${runtimeHandoffs.sourceRuntimeProfileId} as profile_id from ${runtimeHandoffs}
                where ${eq(runtimeHandoffs.sourceRuntime, runtimeKind)} and ${eq(runtimeHandoffs.sourceSessionId, externalSessionId)}
            ) order by ord limit 1
          `);
        }, readOperation),
      )
      .pipe(
        Effect.map((rows) => rows[0]?.[0] ?? null),
        Effect.mapError(storeError(readOperation)),
      ),
});
