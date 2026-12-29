import { eq } from "drizzle-orm";
import { Effect } from "effect";
import type { RunnerSettingsPort } from "../../../ports/runner-settings-port";
import type { RunnerRuntimeValues } from "../../../ports/settings-config-port";
import {
  applyRuntimeProfileWritePlanInSession,
  defaultRuntimeProfileRow,
} from "./sqlite-runtime-profiles-store";
import type { SqliteRunnerStoreManager } from "./sqlite-runner-store-manager";
import { HostValidationError } from "../../../effect/host-errors";
import { checkoutInventory, saveCheckoutOverrides } from "./sqlite-checkout-overrides";
import { runtimeProfiles, type RunnerStoreSession } from "./sqlite-runner-store-schema";
import { saveCheckoutInSession } from "./sqlite-workspace-checkouts";

const readOperation = "runnerSettings.read";
const writeOperation = "runnerSettings.commitSettings";

/** The checkout of each workspace and the machine settings of each runtime kind. */
const readValuesInSession = (session: RunnerStoreSession) =>
  Effect.gen(function* () {
    const checkoutRows = yield* checkoutInventory(session);
    const profileRows = yield* session.execute(
      (db) =>
        db
          .select({
            runtimeKind: runtimeProfiles.runtimeKind,
            enabled: runtimeProfiles.enabled,
            executablePath: runtimeProfiles.executablePath,
          })
          .from(runtimeProfiles)
          .where(eq(runtimeProfiles.id, runtimeProfiles.runtimeKind)),
      readOperation,
    );
    return {
      checkouts: new Map(
        checkoutRows.map(({ workspaceId, ...checkout }) => [workspaceId, checkout]),
      ),
      runtimes: new Map(
        profileRows.map(({ runtimeKind, enabled, executablePath }) => [
          runtimeKind,
          { enabled, executablePath },
        ]),
      ),
    };
  });

/** The settings values of the runner store, as `RunnerSettingsPort` describes. */
export const createSqliteRunnerSettings = (
  store: SqliteRunnerStoreManager,
): RunnerSettingsPort => ({
  readValues: () =>
    Effect.gen(function* () {
      const runnerId = yield* store.runnerId();
      const values = yield* store.withRunnerStore(readOperation, (session) =>
        session.readTransaction(readOperation, readValuesInSession),
      );
      return { runnerId, ...values };
    }),
  commitSettings: ({ plan, defaults, checkouts: saved }) =>
    store.withRunnerStore(writeOperation, (session) =>
      session.transaction(writeOperation, (transaction) =>
        Effect.gen(function* () {
          const current = yield* readValuesInSession(transaction);
          if (plan) yield* applyRuntimeProfileWritePlanInSession(transaction, plan);
          for (const [runtimeKind, values] of Object.entries(defaults))
            yield* saveDefaultProfile(transaction, runtimeKind, values);
          let moved = false;
          for (const checkout of saved) {
            const { workspaceId, expectedRepoPath, overrides, ...paths } = checkout;
            const existing = current.checkouts.get(workspaceId);
            const currentRepoPath = existing?.repoPath;
            if (
              (expectedRepoPath !== undefined && expectedRepoPath !== currentRepoPath) ||
              (overrides && !expectedRepoPath)
            )
              return yield* new HostValidationError({
                field: "expectedRepoPath",
                message:
                  "Review the current repository folder before saving the checkout settings.",
              });
            yield* saveCheckoutInSession(transaction, { workspaceId, ...paths }, currentRepoPath);
            if (overrides && existing)
              yield* saveCheckoutOverrides(transaction, { workspaceId, ...existing }, overrides);
            moved ||= currentRepoPath !== checkout.repoPath;
          }
          return { moved };
        }),
      ),
    ),
});

/** Creates or updates the default profile of a runtime kind, whose ID is the runtime kind. */
const saveDefaultProfile = (
  session: RunnerStoreSession,
  runtimeKind: string,
  values: RunnerRuntimeValues,
) => {
  const row = defaultRuntimeProfileRow(runtimeKind, values);
  return session.execute(
    (db) =>
      db
        .insert(runtimeProfiles)
        .values(row)
        .onConflictDoUpdate({
          target: runtimeProfiles.id,
          set: { enabled: row.enabled, executablePath: row.executablePath },
        }),
    writeOperation,
  );
};
