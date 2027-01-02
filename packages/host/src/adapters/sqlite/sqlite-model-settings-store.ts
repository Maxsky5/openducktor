import {
  type AgentModelDefault,
  isDefaultRuntimeProfileId,
  type ModelRef,
  type ModelSettings,
  modelSettingsSchema,
  type ModelSettingsLevel,
  type RunnerId,
} from "@openducktor/contracts";
import { applyModelSettingsEdit, modelSettingsLevel } from "@openducktor/core";
import { eq, isNull } from "drizzle-orm";
import { Effect, Result } from "effect";
import { HostValidationError } from "../../effect/host-errors";
import type { ModelSettingsStorePort } from "../../ports/model-settings-store-port";
import type { HostDatabaseSession } from "./sqlite-host-database-schema";
import { runners } from "./sqlite-host-settings-schema";
import {
  hostSettingsError,
  modelDefaultColumns,
  settingsRowBatches,
} from "./sqlite-host-settings-store-validation";
import { globalModelDefaults, modelChoices } from "./sqlite-model-settings-schema";
import type { SqliteHostDatabaseManager } from "./sqlite-task-repository-context";

const readOperation = "modelSettings.read";
const writeOperation = "modelSettings.update";

type DefaultRow = typeof globalModelDefaults.$inferSelect;

const modelOfRow = ({ runnerId: _runner, slot: _slot, roleId: _role, ...model }: DefaultRow) => ({
  ...model,
  runtimeProfileId: isDefaultRuntimeProfileId(model.runtimeKind, model.runtimeProfileId)
    ? null
    : model.runtimeProfileId,
});

type ChoiceRow = typeof modelChoices.$inferSelect;

/** Without the choices, the levels hold only their default models. */
const readSettings = (session: HostDatabaseSession, { withChoices = true } = {}) =>
  Effect.gen(function* () {
    const choices: ChoiceRow[] = withChoices
      ? yield* session.execute((db) => db.select().from(modelChoices), readOperation)
      : [];
    const defaults = yield* session.execute(
      (db) => db.select().from(globalModelDefaults),
      readOperation,
    );
    const runnerIds = new Set([...choices, ...defaults].map(({ runnerId }) => runnerId));
    return yield* Effect.try({
      try: (): ModelSettings =>
        modelSettingsSchema.parse({
          levels: [...runnerIds].map((runnerId) => {
            const slots = defaults.filter((row) => row.runnerId === runnerId);
            const slot = (name: DefaultRow["slot"]) => {
              const row = slots.find((entry) => entry.slot === name);
              return row && modelOfRow(row);
            };
            return {
              runnerId,
              choices: choices
                .filter((row) => row.runnerId === runnerId)
                .map(({ runnerId: _runner, enabled, favorite, ...model }) => ({
                  ...model,
                  ...(enabled !== null && { enabled }),
                  ...(favorite !== null && { favorite }),
                })),
              defaultModel: slot("default"),
              namingModel: slot("naming"),
              agentDefaults: Object.fromEntries(
                slots
                  .filter((row) => row.slot === "role")
                  .map((row) => [row.roleId, modelOfRow(row)]),
              ),
            };
          }),
        }),
      catch: (cause) =>
        new HostValidationError({
          message: "The saved model settings are invalid. Check the host database.",
          cause,
        }),
    });
  });

const defaultRowsOf = ({
  runnerId,
  defaultModel,
  namingModel,
  agentDefaults,
}: ModelSettingsLevel): DefaultRow[] => {
  const row = (
    slot: DefaultRow["slot"],
    roleId: string,
    model: AgentModelDefault | undefined,
  ): DefaultRow[] =>
    model
      ? [
          {
            runnerId,
            slot,
            roleId,
            ...modelDefaultColumns(model),
          },
        ]
      : [];
  return [
    ...row("default", "", defaultModel),
    ...row("naming", "", namingModel),
    ...Object.entries(agentDefaults).flatMap(([roleId, model]) => row("role", roleId, model)),
  ];
};

/** Replaces every row of one level. */
const writeLevel = (session: HostDatabaseSession, level: ModelSettingsLevel) =>
  Effect.gen(function* () {
    const { runnerId } = level;
    for (const table of [modelChoices, globalModelDefaults])
      yield* session.execute(
        (db) =>
          db
            .delete(table)
            .where(runnerId === null ? isNull(table.runnerId) : eq(table.runnerId, runnerId)),
        writeOperation,
      );
    for (const rows of settingsRowBatches(level.choices.map((choice) => ({ runnerId, ...choice }))))
      yield* session.execute((db) => db.insert(modelChoices).values(rows), writeOperation);
    for (const rows of settingsRowBatches(defaultRowsOf(level)))
      yield* session.execute((db) => db.insert(globalModelDefaults).values(rows), writeOperation);
  });

const requireRunner = (session: HostDatabaseSession, runnerId: RunnerId) =>
  Effect.gen(function* () {
    const [runner] = yield* session.execute(
      (db) => db.select().from(runners).where(eq(runners.runnerId, runnerId)),
      writeOperation,
    );
    if (!runner)
      return yield* new HostValidationError({
        field: "runnerId",
        message: "This runner is no longer registered. Reload the runner list.",
      });
  });

/** Merges the favorites of an older settings file into the shared list. */
export const importSharedFavorites = (session: HostDatabaseSession, models: readonly ModelRef[]) =>
  Effect.gen(function* () {
    if (models.length === 0) return;
    const next = applyModelSettingsEdit(yield* readSettings(session), {
      type: "choices",
      runnerId: null,
      models: [...models],
      favorite: true,
    });
    yield* writeLevel(session, modelSettingsLevel(next, null));
  });

/** Deletes every exception of a runner. */
export const deleteRunnerModelSettings = (session: HostDatabaseSession, runnerId: RunnerId) =>
  writeLevel(session, { runnerId, choices: [], agentDefaults: {} });

export const createSqliteModelSettingsStore = (
  withHostDatabase: SqliteHostDatabaseManager["withHostDatabase"],
): ModelSettingsStorePort => {
  const read = (options?: { withChoices: boolean }) =>
    withHostDatabase(readOperation, (session) =>
      session.readTransaction(readOperation, (transaction) => readSettings(transaction, options)),
    ).pipe(Effect.mapError(hostSettingsError(readOperation)));
  return {
    read: () => read(),
    readDefaults: () => read({ withChoices: false }),
    update: (decide) =>
      withHostDatabase(writeOperation, (session) =>
        session.transaction(writeOperation, (transaction) =>
          Effect.gen(function* () {
            const current = yield* readSettings(transaction);
            const decision = decide(current);
            if (Result.isFailure(decision)) return Result.fail(decision.failure);
            const edit = decision.success;
            if (edit.runnerId !== null) yield* requireRunner(transaction, edit.runnerId);
            const next = applyModelSettingsEdit(current, edit);
            yield* writeLevel(transaction, modelSettingsLevel(next, edit.runnerId));
            return Result.succeed(next);
          }),
        ),
      ).pipe(Effect.mapError(hostSettingsError(writeOperation))),
    listRunnerIds: () =>
      withHostDatabase(readOperation, (session) =>
        session.execute(
          (db) => db.select({ runnerId: runners.runnerId }).from(runners),
          readOperation,
        ),
      ).pipe(
        Effect.map((rows) => rows.map(({ runnerId }) => runnerId)),
        Effect.mapError(hostSettingsError(readOperation)),
      ),
  };
};
