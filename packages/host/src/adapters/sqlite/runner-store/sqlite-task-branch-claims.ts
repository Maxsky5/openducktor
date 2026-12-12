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
      : store.withRunnerStore("runnerStore.releaseTaskBranchClaims", (session) =>
          session
            .execute(
              (db) =>
                db
                  .delete(taskBranchClaims)
                  .where(
                    and(
                      eq(taskBranchClaims.workspaceId, workspaceId),
                      inArray(taskBranchClaims.branchName, sqliteValues(branchNames)),
                    ),
                  ),
              "runnerStore.releaseTaskBranchClaims",
            )
            .pipe(Effect.asVoid),
        ),
  forgetTasks: ({ workspaceId, taskIds }) =>
    taskIds.length === 0
      ? Effect.void
      : store.withRunnerStore("runnerStore.forgetTaskBranchClaims", (session) =>
          session
            .execute(
              (db) =>
                db
                  .delete(taskBranchClaims)
                  .where(
                    and(
                      eq(taskBranchClaims.workspaceId, workspaceId),
                      inArray(taskBranchClaims.taskId, sqliteValues(taskIds)),
                    ),
                  ),
              "runnerStore.forgetTaskBranchClaims",
            )
            .pipe(Effect.asVoid),
        ),
  readTask: ({ workspaceId, taskId }) =>
    store.withRunnerStore("runnerStore.readTaskBranchClaims", (session) =>
      session
        .execute(
          (db) =>
            db
              .select({ branchName: taskBranchClaims.branchName })
              .from(taskBranchClaims)
              .where(
                and(
                  eq(taskBranchClaims.workspaceId, workspaceId),
                  eq(taskBranchClaims.taskId, taskId),
                ),
              )
              .orderBy(taskBranchClaims.branchName),
          "runnerStore.readTaskBranchClaims",
        )
        .pipe(Effect.map((rows) => rows.map(({ branchName }) => branchName))),
    ),
  list: ({ workspaceId }) =>
    store.withRunnerStore("runnerStore.listTaskBranchClaims", (session) =>
      session
        .execute(
          (db) =>
            db
              .select({ taskId: taskBranchClaims.taskId, branchName: taskBranchClaims.branchName })
              .from(taskBranchClaims)
              .where(eq(taskBranchClaims.workspaceId, workspaceId))
              .orderBy(taskBranchClaims.taskId, taskBranchClaims.branchName),
          "runnerStore.listTaskBranchClaims",
        )
        .pipe(
          Effect.map((rows) => {
            const byTask = new Map<string, string[]>();
            for (const { taskId, branchName } of rows) {
              const claims = byTask.get(taskId);
              if (claims) claims.push(branchName);
              else byTask.set(taskId, [branchName]);
            }
            return [...byTask].map(([taskId, branchClaims]): TaskBranchClaims => ({
              taskId,
              branchClaims,
            }));
          }),
        ),
    ),
});
