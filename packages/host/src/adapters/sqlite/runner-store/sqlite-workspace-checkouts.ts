import { checkoutInventory } from "./sqlite-checkout-overrides";
import { eq } from "drizzle-orm";
import { Effect } from "effect";
import { changedTrustRecord } from "../../../application/workspaces/shared-files-trust";
import { HostValidationError } from "../../../effect/host-errors";
import type { SharedFilesTrustRecord } from "../../../ports/settings-config-port";
import type {
  WorkspaceCheckoutRecord,
  RunnerWorkspaceCheckoutsPort,
} from "../../../ports/workspace-checkouts-port";
import { checkouts, taskBranchClaims, type RunnerStoreSession } from "./sqlite-runner-store-schema";
import type { SqliteRunnerStoreManager } from "./sqlite-runner-store-manager";

const checkoutColumns = {
  workspaceId: checkouts.workspaceId,
  repoPath: checkouts.repoPath,
  worktreeBasePath: checkouts.worktreeBasePath,
};

/**
 * Creates or replaces the checkout of a workspace whose saved folder is `currentRepoPath`. A new
 * folder ends the trust of the shared files, because trust belongs to the folder that the user
 * reviewed.
 */
export const saveCheckoutInSession = (
  session: RunnerStoreSession,
  checkout: WorkspaceCheckoutRecord,
  currentRepoPath: string | undefined,
) => {
  if (currentRepoPath === undefined)
    return session.execute(
      (db) => db.insert(checkouts).values({ ...checkout }),
      "runnerStore.saveCheckout.insert",
    );
  const values: Partial<typeof checkouts.$inferInsert> = {
    repoPath: checkout.repoPath,
    worktreeBasePath: checkout.worktreeBasePath,
  };
  if (currentRepoPath !== checkout.repoPath) {
    values.trustedRepoPath = null;
    values.trustedCommandsDigest = null;
    values.trustDeclined = false;
  }
  return session.execute(
    (db) => db.update(checkouts).set(values).where(eq(checkouts.workspaceId, checkout.workspaceId)),
    "runnerStore.saveCheckout.update",
  );
};

/** The checkouts of the runner store, as `RunnerWorkspaceCheckoutsPort` describes. */
export const createSqliteWorkspaceCheckouts = (
  manager: SqliteRunnerStoreManager,
): RunnerWorkspaceCheckoutsPort => {
  return {
    runnerId: manager.runnerId,
    list: () =>
      manager.withRunnerStore("runnerStore.listCheckouts", (session) =>
        session.execute(
          (db) => db.select(checkoutColumns).from(checkouts).orderBy(checkouts.workspaceId),
          "runnerStore.listCheckouts",
        ),
      ),
    read: (workspaceId) =>
      manager.withRunnerStore("runnerStore.readCheckout", (session) =>
        checkoutInventory(session, workspaceId).pipe(Effect.map(([row]) => row ?? null)),
      ),
    findByRepoPath: (repoPath) =>
      manager.withRunnerStore("runnerStore.findCheckout", (session) =>
        session.execute(
          (db) =>
            db.select(checkoutColumns).from(checkouts).where(eq(checkouts.repoPath, repoPath)),
          "runnerStore.findCheckout",
        ),
      ),
    create: (checkout) =>
      manager.withRunnerStore("runnerStore.createCheckout", (session) =>
        session.transaction("runnerStore.createCheckout", (transaction) =>
          Effect.gen(function* () {
            const [current] = yield* transaction.execute(
              (db) =>
                db
                  .select({ repoPath: checkouts.repoPath })
                  .from(checkouts)
                  .where(eq(checkouts.workspaceId, checkout.workspaceId)),
              "runnerStore.createCheckout.read",
            );
            if (!current) {
              yield* transaction.execute(
                (db) => db.insert(checkouts).values({ ...checkout }),
                "runnerStore.createCheckout.insert",
              );
              return { inserted: true };
            }
            // Both folders are canonical, as the workspace registration keeps them.
            if (current.repoPath !== checkout.repoPath)
              return yield* new HostValidationError({
                field: "workspaceId",
                message: `Workspace ID ${checkout.workspaceId} already belongs to ${current.repoPath} on this runner, so ${checkout.repoPath} cannot use it. Choose another workspace ID.`,
              });
            return { inserted: false };
          }),
        ),
      ),
    forget: (workspaceId) =>
      manager.withRunnerStore("runnerStore.forgetCheckout", (session) =>
        session.transaction("runnerStore.forgetCheckout", (transaction) =>
          Effect.gen(function* () {
            yield* transaction.execute(
              (db) =>
                db.delete(taskBranchClaims).where(eq(taskBranchClaims.workspaceId, workspaceId)),
              "runnerStore.forgetCheckout.claims",
            );
            yield* transaction.execute(
              (db) => db.delete(checkouts).where(eq(checkouts.workspaceId, workspaceId)),
              "runnerStore.forgetCheckout",
            );
          }),
        ),
      ),
    readTrust: (workspaceId) =>
      manager.withRunnerStore("runnerStore.readTrust", (session) =>
        session
          .execute(
            (db) =>
              db
                .select({
                  repoPath: checkouts.trustedRepoPath,
                  commandsDigest: checkouts.trustedCommandsDigest,
                })
                .from(checkouts)
                .where(eq(checkouts.workspaceId, workspaceId)),
            "runnerStore.readTrust",
          )
          .pipe(
            Effect.map(([row]): SharedFilesTrustRecord | null =>
              row?.repoPath ? { repoPath: row.repoPath, commandsDigest: row.commandsDigest } : null,
            ),
          ),
      ),
    updateTrust: (workspaceId, change, expectedRepoPath) =>
      manager.withRunnerStore("runnerStore.updateTrust", (session) =>
        session.transaction("runnerStore.updateTrust", (transaction) =>
          Effect.gen(function* () {
            const [row] = yield* transaction.execute(
              (db) =>
                db
                  .select({
                    repoPath: checkouts.repoPath,
                    trustedRepoPath: checkouts.trustedRepoPath,
                    commandsDigest: checkouts.trustedCommandsDigest,
                  })
                  .from(checkouts)
                  .where(eq(checkouts.workspaceId, workspaceId)),
              "runnerStore.updateTrust.read",
            );
            if (!row)
              return yield* new HostValidationError({
                field: "workspaceId",
                message: `Workspace ${workspaceId} has no checkout on its runner.`,
              });
            if (expectedRepoPath !== undefined && expectedRepoPath !== row.repoPath)
              return yield* new HostValidationError({
                field: "expectedRepoPath",
                message:
                  "The repository folder changed. Review the current checkout and try again.",
              });
            const current: SharedFilesTrustRecord | null = row.trustedRepoPath
              ? { repoPath: row.trustedRepoPath, commandsDigest: row.commandsDigest }
              : null;
            const next = changedTrustRecord(current, row.repoPath, change);
            yield* transaction.execute(
              (db) =>
                db
                  .update(checkouts)
                  .set({
                    ...(change.kind !== "saved_commands" && {
                      trustDeclined: change.kind !== "trust",
                    }),
                    trustedRepoPath: next?.repoPath ?? null,
                    trustedCommandsDigest: next?.commandsDigest ?? null,
                  })
                  .where(eq(checkouts.workspaceId, workspaceId)),
              "runnerStore.updateTrust.write",
            );
          }),
        ),
      ),
    readPendingRemovalWorktree: (workspaceId) =>
      manager.withRunnerStore("runnerStore.readPendingRemoval", (session) =>
        session
          .execute(
            (db) =>
              db
                .select({ path: checkouts.pendingRemovalWorktreePath })
                .from(checkouts)
                .where(eq(checkouts.workspaceId, workspaceId)),
            "runnerStore.readPendingRemoval",
          )
          .pipe(Effect.map(([row]) => row?.path ?? null)),
      ),
    setPendingRemovalWorktree: (workspaceId, worktreePath) =>
      manager.withRunnerStore("runnerStore.setPendingRemoval", (session) =>
        session
          .execute(
            (db) =>
              db
                .update(checkouts)
                .set({ pendingRemovalWorktreePath: worktreePath })
                .where(eq(checkouts.workspaceId, workspaceId)),
            "runnerStore.setPendingRemoval",
          )
          .pipe(Effect.asVoid),
      ),
  };
};
