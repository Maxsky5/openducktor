import {
  RUNTIME_DESCRIPTORS_BY_KIND,
  runtimeKindSchema,
  runtimeProfileSettingsSchema,
  runtimeProfileVariableSchema,
  type RuntimeProfileId,
} from "@openducktor/contracts";
import { and, asc, eq, inArray, isNotNull, isNull } from "drizzle-orm";
import { Effect } from "effect";
import { z } from "zod";
import { HostValidationError } from "../../../effect/host-errors";
import type {
  RemovedRuntimeProfileSummary,
  RuntimeProfileDbWritePlan,
  RuntimeProfileStoreError,
  RuntimeProfileStorePort,
  StoredRuntimeProfile,
} from "../../../ports/runtime-profile-store-port";
import type { RunnerRuntimeValues } from "../../../ports/settings-config-port";
import { sqliteValues } from "../sqlite-parameters";
import type { SqliteRunnerStoreManager } from "./sqlite-runner-store-manager";
import {
  type RunnerStoreSession,
  type RuntimeProfileRow,
  runtimeProfiles,
} from "./sqlite-runner-store-schema";

const readOperation = "runtimeProfiles.read";
const writeOperation = "runtimeProfiles.write";

const storedArgumentsSchema = z.array(z.string());
const storedEnvironmentSchema = z.array(runtimeProfileVariableSchema);

const defaultProfileDisplayName = (runtimeKind: string): string => {
  const parsed = runtimeKindSchema.safeParse(runtimeKind);
  return parsed.success ? RUNTIME_DESCRIPTORS_BY_KIND[parsed.data].label : runtimeKind;
};

/**
 * The row of the default runtime profile of `runtimeKind`, whose ID is the runtime kind. A save
 * writes all values to a new row, and only `enabled` and `executablePath` to a row that exists.
 */
export const defaultRuntimeProfileRow = (
  runtimeKind: string,
  { enabled, executablePath }: RunnerRuntimeValues,
) =>
  ({
    id: runtimeKind,
    runtimeKind,
    name: defaultProfileDisplayName(runtimeKind),
    enabled,
    executablePath,
    loginFolder: null,
    argumentsJson: "[]",
    environmentJson: "[]",
    createdAt: 0,
    removedAt: null,
  }) satisfies typeof runtimeProfiles.$inferInsert;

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
        disabledModels: JSON.parse(row.disabledModelsJson),
      });
      if (!parsed.disabledModels?.length) delete parsed.disabledModels;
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
  session: RunnerStoreSession,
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
  session: RunnerStoreSession,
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
  session: RunnerStoreSession,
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
              disabledModelsJson: JSON.stringify(profile.disabledModels ?? []),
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
            disabledModelsJson: JSON.stringify(profile.disabledModels ?? []),
            createdAt: profile.createdAt,
            removedAt: null,
          }),
        writeOperation,
      );
    }
  });

/** The runtime profiles of the runner store. */
export const createSqliteRuntimeProfileStore = ({
  runnerStore,
}: {
  runnerStore: Pick<SqliteRunnerStoreManager, "withRunnerStore">;
}): RuntimeProfileStorePort => ({
  list: (options) =>
    runnerStore.withRunnerStore(readOperation, (session) =>
      readRuntimeProfilesFromSession(session, options),
    ),
  listRemovedSummaries: () =>
    runnerStore.withRunnerStore(readOperation, (session) =>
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
    ),
  getById: (id) =>
    runnerStore.withRunnerStore(readOperation, (session) =>
      readRuntimeProfileByIdFromSession(session, id),
    ),
});
