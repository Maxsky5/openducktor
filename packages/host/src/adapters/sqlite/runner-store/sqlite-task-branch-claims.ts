import { and, eq, inArray, ne } from "drizzle-orm";
import { Effect } from "effect";
import type {
  TaskBranchClaims,
  RunnerTaskBranchClaimsPort,
} from "../../../ports/task-branch-claims-port";
import { sqliteValues } from "../sqlite-parameters";
import type { SqliteRunnerStoreManager } from "./sqlite-runner-store-manager";
import { taskBranchClaims } from "./sqlite-runner-store-schema";

const CLAIM_BATCH = 100;

/** The branch claims of the runner store, as `RunnerTaskBranchClaimsPort` describes. */
export const createSqliteTaskBranchClaims = (
  store: SqliteRunnerStoreManager,
): RunnerTaskBranchClaimsPort => ({
  claim: ({ workspaceId, claims }) =>
    store.withRunnerStore("runnerStore.claimTaskBranches", (session) =>
      session.transaction("runnerStore.claimTaskBranches", (transaction) =>
        Effect.gen(function* () {
          for (const { taskId, branchName } of claims)
            yield* transaction.execute(
              (db) =>
                db
                  .delete(taskBranchClaims)
                  .where(
                    and(
                      eq(taskBranchClaims.workspaceId, workspaceId),
                      eq(taskBranchClaims.branchName, branchName),
                      ne(taskBranchClaims.taskId, taskId),
                    ),
                  ),
              "runnerStore.claimTaskBranches.release",
            );
          for (let start = 0; start < claims.length; start += CLAIM_BATCH) {
            const rows = claims
              .slice(start, start + CLAIM_BATCH)
              .map(({ taskId, branchName }) => ({ workspaceId, taskId, branchName }));
            yield* transaction.execute(
              (db) => db.insert(taskBranchClaims).values(rows).onConflictDoNothing(),
              "runnerStore.claimTaskBranches.insert",
            );
          }
        }),
      ),
    ),
  release: ({ workspaceId, branchNames }) =>
    branchNames.length === 0
      ? Effect.void
      : store
          .query("runnerStore.releaseTaskBranchClaims", (db) =>
            db
              .delete(taskBranchClaims)
              .where(
                and(
                  eq(taskBranchClaims.workspaceId, workspaceId),
                  inArray(taskBranchClaims.branchName, sqliteValues(branchNames)),
                ),
              ),
          )
          .pipe(Effect.asVoid),
  forgetTasks: ({ workspaceId, taskIds }) =>
    taskIds.length === 0
      ? Effect.void
      : store
          .query("runnerStore.forgetTaskBranchClaims", (db) =>
            db
              .delete(taskBranchClaims)
              .where(
                and(
                  eq(taskBranchClaims.workspaceId, workspaceId),
                  inArray(taskBranchClaims.taskId, sqliteValues(taskIds)),
                ),
              ),
          )
          .pipe(Effect.asVoid),
  readTask: ({ workspaceId, taskId }) =>
    store
      .query("runnerStore.readTaskBranchClaims", (db) =>
        db
          .select({ branchName: taskBranchClaims.branchName })
          .from(taskBranchClaims)
          .where(
            and(eq(taskBranchClaims.workspaceId, workspaceId), eq(taskBranchClaims.taskId, taskId)),
          )
          .orderBy(taskBranchClaims.branchName),
      )
      .pipe(Effect.map((rows) => rows.map(({ branchName }) => branchName))),
  list: ({ workspaceId }) =>
    store
      .query("runnerStore.listTaskBranchClaims", (db) =>
        db
          .select({ taskId: taskBranchClaims.taskId, branchName: taskBranchClaims.branchName })
          .from(taskBranchClaims)
          .where(eq(taskBranchClaims.workspaceId, workspaceId))
          .orderBy(taskBranchClaims.taskId, taskBranchClaims.branchName),
      )
      .pipe(
        Effect.map((rows) =>
          [...Map.groupBy(rows, ({ taskId }) => taskId)].map(
            ([taskId, claims]): TaskBranchClaims => ({
              taskId,
              branchClaims: claims.map(({ branchName }) => branchName),
            }),
          ),
        ),
      ),
});
