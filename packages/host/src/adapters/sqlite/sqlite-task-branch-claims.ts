import { and, eq, inArray, ne, sql } from "drizzle-orm";
import { Effect } from "effect";
import type { HostOperationErrorAggregate } from "../../effect/host-errors";
import { type HostDatabaseSession, taskBranchClaims, tasks } from "./sqlite-host-database-schema";
import { sqliteValues } from "./sqlite-parameters";

const CLAIM_BATCH = 100;

/** Records the branches that tasks own, as `TaskStorePort.claimTaskBranches` describes. */
export const writeTaskBranchClaims = (
  session: HostDatabaseSession,
  workspaceId: string,
  claims: readonly { readonly taskId: string; readonly branchName: string }[],
) =>
  Effect.gen(function* () {
    for (const { taskId, branchName } of claims)
      yield* session.execute(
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
        "sqliteTaskRepository.claimTaskBranches.release",
      );
    for (let start = 0; start < claims.length; start += CLAIM_BATCH) {
      const rows = claims
        .slice(start, start + CLAIM_BATCH)
        .map(({ taskId, branchName }) => ({ workspaceId, taskId, branchName }));
      yield* session.execute(
        (db) => db.insert(taskBranchClaims).values(rows).onConflictDoNothing(),
        "sqliteTaskRepository.claimTaskBranches.insert",
      );
    }
  });

/** Removes the claims of the named branches in the workspace. */
export const deleteTaskBranchClaims = (
  session: HostDatabaseSession,
  workspaceId: string,
  branchNames: readonly string[],
) =>
  branchNames.length === 0
    ? Effect.void
    : session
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
          "sqliteTaskRepository.releaseTaskBranchClaims",
        )
        .pipe(Effect.asVoid);

/** The claimed branches of the task of a `tasks` row, as a column of a task read. */
export const taskBranchClaimsColumn = () =>
  sql<string>`(select json_group_array("claim"."branch_name") from "task_branch_claims" as "claim" where "claim"."workspace_id" = ${tasks.workspaceId} and "claim"."task_id" = ${tasks.id})`.mapWith(
    (value: string): string[] => JSON.parse(value),
  );

/** The claimed branches of one task. */
export const readTaskBranchClaims = (
  session: HostDatabaseSession,
  workspaceId: string,
  taskId: string,
): Effect.Effect<readonly string[], HostOperationErrorAggregate> =>
  session
    .execute(
      (db) =>
        db
          .select({ branchName: taskBranchClaims.branchName })
          .from(taskBranchClaims)
          .where(
            and(eq(taskBranchClaims.workspaceId, workspaceId), eq(taskBranchClaims.taskId, taskId)),
          ),
      "sqliteTaskRepository.readTaskBranchClaims",
    )
    .pipe(Effect.map((rows) => rows.map(({ branchName }) => branchName)));
