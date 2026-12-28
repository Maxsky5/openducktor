import { sql } from "drizzle-orm";
import { check, index, integer, primaryKey, sqliteTable, text } from "drizzle-orm/sqlite-core";
import { runners, workspaces } from "./sqlite-host-settings-schema";
import { column } from "./sqlite-schema-sql";

export const tasks = sqliteTable(
  "tasks",
  {
    workspaceId: text("workspace_id")
      .notNull()
      .references(() => workspaces.workspaceId, { onDelete: "cascade" }),
    id: text("id").notNull(),
    title: text("title").notNull(),
    description: text("description"),
    status: text("status").notNull(),
    issueType: text("issue_type").notNull(),
    priority: integer("priority").notNull(),
    targetBranch: text("target_branch"),
    targetRemote: text("target_remote"),
    removeWorktreeOnClose: integer("remove_worktree_on_close", { mode: "boolean" }),
    createdAt: integer("created_at_ms", { mode: "timestamp_ms" }).notNull(),
    updatedAt: integer("updated_at_ms", { mode: "timestamp_ms" }).notNull(),
    workflowId: text("workflow_id").notNull().default("openducktor-spec-plan-build"),
    /** Null: the task follows the built-in workflow version that ships with the app. */
    workflowVersion: integer("workflow_version"),
    /** The runner of the first session or worktree of the task. Null before either exists. */
    runnerId: text("runner_id").references(() => runners.runnerId),
    pendingRunnerId: text("pending_runner_id").references(() => runners.runnerId),
  },
  (table) => [
    primaryKey({ columns: [table.workspaceId, table.id] }),
    check(
      "chk_task_placement",
      sql`${column(table.pendingRunnerId)} is null or ${column(table.runnerId)} is null`,
    ),
    check("chk_tasks_status", sql`length(trim(${column(table.status)})) > 0`),
    check("chk_tasks_issue_type", sql`length(trim(${column(table.issueType)})) > 0`),
    check("chk_tasks_priority", sql`${column(table.priority)} between 0 and 4`),
    check(
      "chk_tasks_remove_worktree",
      sql`${column(table.removeWorktreeOnClose)} is null or ${column(table.removeWorktreeOnClose)} in (0, 1)`,
    ),
    index("idx_tasks_status_updated").on(table.workspaceId, table.status, table.updatedAt),
    // New task IDs are unique across workspaces. Imported duplicates stay, so this is no constraint.
    index("idx_tasks_id").on(table.id),
    index("idx_tasks_workflow").on(table.workflowId, table.workflowVersion),
  ],
);
