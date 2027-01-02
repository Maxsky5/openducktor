import { sql } from "drizzle-orm";
import { column } from "./sqlite-schema-sql";
import {
  check,
  index,
  integer,
  primaryKey,
  sqliteTable,
  text,
  uniqueIndex,
} from "drizzle-orm/sqlite-core";
import { runners, workspaces } from "./sqlite-host-settings-schema";

export const workspaceSessions = sqliteTable(
  "workspace_sessions",
  {
    workspaceId: text("workspace_id")
      .notNull()
      .references(() => workspaces.workspaceId, { onDelete: "cascade" }),
    id: text("id").notNull(),
    runtimeKind: text("runtime_kind").notNull(),
    runtimeProfileId: text("runtime_profile_id").notNull(),
    runnerId: text("runner_id")
      .notNull()
      .references(() => runners.runnerId),
    externalSessionId: text("external_session_id"),
    executionKind: text("execution_kind", {
      enum: ["local_repo_root", "local_worktree", "session_folder"],
    }).notNull(),
    workingDirectory: text("working_directory").notNull(),
    branchName: text("branch_name"),
    worktreeOrigin: text("worktree_origin", { enum: ["created_for_session", "reused"] }),
    /** The state of the worktree, or of the folder of a No project session. */
    worktreeState: text("worktree_state", { enum: ["present", "removed"] }),
    roleSnapshotId: text("role_snapshot_id"),
    roleSnapshotName: text("role_snapshot_name"),
    roleSnapshotSystemPrompt: text("role_snapshot_system_prompt"),
    modelRuntimeKind: text("model_runtime_kind"),
    modelProviderId: text("model_provider_id"),
    modelId: text("model_id"),
    modelVariant: text("model_variant"),
    modelProfileId: text("model_profile_id"),
    modelSpeed: text("model_speed"),
    generatedTitle: text("generated_title"),
    manualTitle: text("manual_title"),
    targetBranch: text("target_branch"),
    targetRemote: text("target_remote"),
    createdAt: integer("created_at_ms").notNull(),
    lastActivityAt: integer("last_activity_at_ms"),
    updatedAt: integer("updated_at_ms").notNull(),
    archivedAt: integer("archived_at_ms"),
    mcpServerOverrides: text("mcp_server_overrides"),
    /** The JSON of the linked pull request. */
    pullRequest: text("pull_request"),
    /** Null: the global setting. */
    pullRequestMergeAction: text("pull_request_merge_action", {
      enum: ["keep", "archive", "archive_and_remove_worktree"],
    }),
  },
  (table) => [
    check(
      "chk_worktree_origin",
      sql`${column(table.worktreeOrigin)} is null or (${column(table.executionKind)} = 'local_worktree' and ${column(table.worktreeState)} is 'present' and ${column(table.worktreeOrigin)} in ('created_for_session','reused'))`,
    ),
    primaryKey({ columns: [table.workspaceId, table.id] }),
    uniqueIndex("idx_workspace_sessions_runtime_identity").on(
      table.runnerId,
      table.workspaceId,
      table.runtimeKind,
      table.externalSessionId,
    ),
    index("idx_workspace_sessions_active_updated").on(
      table.workspaceId,
      table.archivedAt,
      table.updatedAt,
    ),
    check(
      "chk_workspace_sessions_execution",
      sql`(${column(table.executionKind)} = 'local_repo_root' and ${column(table.branchName)} is null and ${column(table.worktreeState)} is null) or (${column(table.executionKind)} = 'local_worktree' and ${column(table.worktreeState)} in ('present', 'removed')) or (${column(table.executionKind)} = 'session_folder' and ${column(table.branchName)} is null and ${column(table.worktreeState)} in ('present', 'removed'))`,
    ),
    check(
      "chk_workspace_sessions_role",
      sql`(${column(table.roleSnapshotId)} is null and ${column(table.roleSnapshotName)} is null and ${column(table.roleSnapshotSystemPrompt)} is null) or (${column(table.roleSnapshotId)} is not null and ${column(table.roleSnapshotName)} is not null and ${column(table.roleSnapshotSystemPrompt)} is not null)`,
    ),
    check(
      "chk_workspace_sessions_pull_request",
      sql`${column(table.pullRequest)} is null or json_valid(${column(table.pullRequest)})`,
    ),
    check(
      "chk_workspace_sessions_pull_request_merge_action",
      sql`${column(table.pullRequestMergeAction)} is null or ${column(table.pullRequestMergeAction)} in ('keep', 'archive', 'archive_and_remove_worktree')`,
    ),
    check(
      "chk_workspace_sessions_model",
      sql`(${column(table.modelRuntimeKind)} is null and ${column(table.modelProviderId)} is null and ${column(table.modelId)} is null and ${column(table.modelVariant)} is null and ${column(table.modelProfileId)} is null and ${column(table.modelSpeed)} is null) or (${column(table.modelRuntimeKind)} = ${column(table.runtimeKind)} and ${column(table.modelProviderId)} is not null and ${column(table.modelId)} is not null)`,
    ),
  ],
);

export type WorkspaceSessionRow = typeof workspaceSessions.$inferSelect;
