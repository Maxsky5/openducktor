import { sql } from "drizzle-orm";
import { check, index, integer, primaryKey, sqliteTable, text } from "drizzle-orm/sqlite-core";
import type { HostValidationError } from "../../../effect/host-errors";
import type { SqliteDrizzleSession } from "../../../infrastructure/sqlite/sqlite-drizzle-client";
import { runtimeProfiles } from "../sqlite-runtime-profiles-schema";
import { column } from "../sqlite-schema-sql";

export { runtimeProfiles, type RuntimeProfileRow } from "../sqlite-runtime-profiles-schema";

/**
 * The machine-local data of one runner, in `<config-root>/runner.sqlite`. The server never opens
 * this store. It reads and changes the data only through the runner protocol.
 */

/** The ID of the runner. It stays the same at every start. */
export const runnerIdentity = sqliteTable(
  "runner_identity",
  {
    singletonId: integer("singleton_id").primaryKey().notNull(),
    runnerId: text("runner_id").notNull(),
  },
  (table) => [check("chk_runner_identity_singleton", sql`${column(table.singletonId)} = 1`)],
);

/** The folder of a workspace on this runner, and the data of that folder. */
export const checkouts = sqliteTable(
  "checkouts",
  {
    workspaceId: text("workspace_id").primaryKey().notNull(),
    repoPath: text("repo_path").notNull(),
    /** The worktree folder override. NULL uses `<config-root>/worktrees/<workspaceId>`. */
    worktreeBasePath: text("worktree_base_path"),
    /** The checkout path that the user trusted for shared files. Trust ends when the path changes. */
    trustedRepoPath: text("trusted_repo_path"),
    /** The digest of the shared commands that the user trusted. See `SharedFilesTrustRecord`. */
    trustedCommandsDigest: text("trusted_commands_digest"),
    /** The worktree that a stopped workspace removal removes next. */
    pendingRemovalWorktreePath: text("pending_removal_worktree_path"),
  },
  (table) => [index("idx_checkouts_repo_path").on(table.repoPath)],
);

/**
 * A local branch that the setup of a task worktree created. The task owns it even when its name
 * no longer matches the branch prefix.
 */
export const taskBranchClaims = sqliteTable(
  "task_branch_claims",
  {
    workspaceId: text("workspace_id")
      .notNull()
      .references(() => checkouts.workspaceId, { onDelete: "cascade" }),
    taskId: text("task_id").notNull(),
    branchName: text("branch_name").notNull(),
  },
  (table) => [
    primaryKey({ columns: [table.workspaceId, table.taskId, table.branchName] }),
    index("idx_task_branch_claims_branch").on(table.workspaceId, table.branchName),
  ],
);

export const runnerStoreSchema = {
  runnerIdentity,
  checkouts,
  taskBranchClaims,
  runtimeProfiles,
};

export type RunnerStoreSession = SqliteDrizzleSession<
  typeof runnerStoreSchema,
  HostValidationError<object>
>;
