import { sql } from "drizzle-orm";
import { check, index, integer, primaryKey, sqliteTable, text } from "drizzle-orm/sqlite-core";
import type { HostValidationError } from "../../../effect/host-errors";
import type { SqliteDrizzleSession } from "../../../infrastructure/sqlite/sqlite-drizzle-client";
import { runtimeProfiles } from "../sqlite-runtime-profiles-schema";
import { booleanCheck, column } from "../sqlite-schema-sql";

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
    /** The user declined or revoked trust. An open then does not ask again. */
    trustDeclined: integer("trust_declined", { mode: "boolean" }).notNull().default(false),
    /** The worktree that a stopped workspace removal removes next. */
    pendingRemovalWorktreePath: text("pending_removal_worktree_path"),
  },
  (table) => [
    index("idx_checkouts_repo_path").on(table.repoPath),
    check("chk_trust_declined", booleanCheck(table.trustDeclined)),
    check(
      "chk_decline_without_grant",
      sql`${column(table.trustDeclined)} = 0 or (${column(table.trustedRepoPath)} is null and ${column(table.trustedCommandsDigest)} is null)`,
    ),
  ],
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

export const runnerBinding = sqliteTable(
  "runner_binding",
  {
    singletonId: integer("singleton_id").primaryKey().notNull(),
    serverId: text("server_id").notNull(),
    serverUrl: text("server_url").notNull(),
    allowHttp: integer("allow_http", { mode: "boolean" }).notNull(),
  },
  (table) => [
    check("chk_runner_binding_singleton", sql`${column(table.singletonId)} = 1`),
    check("chk_runner_http", booleanCheck(table.allowHttp)),
  ],
);

export const runnerWorkspaceOverrides = sqliteTable("runner_workspace_overrides", {
  workspaceId: text("workspace_id")
    .primaryKey()
    .notNull()
    .references(() => checkouts.workspaceId, { onDelete: "cascade" }),
  actionsJson: text("actions_json"),
  beforeRemovalJson: text("before_removal_json"),
  copyPathsJson: text("copy_paths_json"),
  environmentJson: text("environment_json"),
  localActionsJson: text("local_actions_json"),
  localDefaultActionId: text("local_default_action_id"),
  localBeforeRemovalJson: text("local_before_removal_json"),
  localCopyPathsJson: text("local_copy_paths_json"),
});

export const runnerJournalState = sqliteTable(
  "runner_journal_state",
  {
    singletonId: integer("singleton_id").primaryKey().notNull(),
    lastCursor: integer("last_cursor").notNull().default(0),
  },
  (table) => [
    check("chk_runner_journal_singleton", sql`${column(table.singletonId)} = 1`),
    check("chk_last_cursor", sql`${column(table.lastCursor)} between 0 and 9007199254740991`),
  ],
);

export const runnerSessionFacts = sqliteTable(
  "runner_session_facts",
  {
    cursor: integer("cursor").primaryKey().notNull(),
    factJson: text("fact_json").notNull(),
  },
  (table) => [
    check("chk_fact_cursor", sql`${column(table.cursor)} between 1 and 9007199254740991`),
  ],
);

export const transferCleanupPlans = sqliteTable(
  "transfer_cleanup_plans",
  {
    moveId: text("move_id").primaryKey().notNull(),
    workspaceId: text("workspace_id").notNull(),
    ownerKind: text("owner_kind", { enum: ["task", "workspace_session"] }).notNull(),
    ownerId: text("owner_id").notNull(),
    side: text("side", { enum: ["source", "target"] }).notNull(),
    cleanupPlan: text("cleanup_plan", { mode: "json" }).notNull(),
  },
  (t) => [
    check("chk_transfer_owner", sql`${column(t.ownerKind)} in ('task','workspace_session')`),
    check("chk_transfer_side", sql`${column(t.side)} in ('source','target')`),
    check("chk_cleanup_plan", sql`json_valid(${column(t.cleanupPlan)})`),
  ],
);
export const runnerStoreSchema = {
  transferCleanupPlans,
  runnerBinding,
  runnerWorkspaceOverrides,
  runnerJournalState,
  runnerSessionFacts,
  runnerIdentity,
  checkouts,
  taskBranchClaims,
  runtimeProfiles,
};

export type RunnerStoreSession = SqliteDrizzleSession<
  typeof runnerStoreSchema,
  HostValidationError<object>
>;
