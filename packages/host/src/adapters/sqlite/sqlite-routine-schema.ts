import { sql } from "drizzle-orm";
import { check, index, integer, sqliteTable, text, uniqueIndex } from "drizzle-orm/sqlite-core";
import { runners, workspaces } from "./sqlite-host-settings-schema";
import { column, enumCheck } from "./sqlite-schema-sql";

const STATES = ["active", "paused", "completed"] as const;
const WORK_LOCATIONS = ["new_worktree", "current_checkout"] as const;
const TRIGGERS = ["schedule", "manual"] as const;
const RESULTS = ["starting", "started", "skipped", "missed", "failed"] as const;

export const routines = sqliteTable(
  "routines",
  {
    id: text("id").primaryKey().notNull(),
    workspaceId: text("workspace_id")
      .notNull()
      .references(() => workspaces.workspaceId, { onDelete: "cascade" }),
    name: text("name").notNull(),
    state: text("state", { enum: STATES }).notNull(),
    /** The JSON of a `RoutineSchedule`. */
    schedule: text("schedule", { mode: "json" }).notNull(),
    /** The earliest due time without a result. It can be in the past while a run waits. */
    nextRunAt: integer("next_run_at_ms"),
    /** Null: the user forgot the runner, and the Routine needs another one. */
    runnerId: text("runner_id").references(() => runners.runnerId),
    /** The JSON of an `AgentSessionModelSelection`. */
    model: text("model", { mode: "json" }).notNull(),
    workLocation: text("work_location", { enum: WORK_LOCATIONS }).notNull(),
    targetBranch: text("target_branch").notNull(),
    targetRemote: text("target_remote"),
    customAgentRoleId: text("custom_agent_role_id"),
    /** Null: all. */
    sessionsToKeep: integer("sessions_to_keep"),
    cleanupFailure: text("cleanup_failure"),
    createdAt: integer("created_at_ms").notNull(),
    updatedAt: integer("updated_at_ms").notNull(),
    prompt: text("prompt").notNull(),
  },
  (table) => [
    index("idx_routines_workspace").on(table.workspaceId),
    check("chk_routines_state", enumCheck(table.state, STATES)),
    check("chk_routines_work_location", enumCheck(table.workLocation, WORK_LOCATIONS)),
    check(
      "chk_routines_next_run",
      sql`${column(table.nextRunAt)} is null or ${column(table.state)} = 'active'`,
    ),
    check(
      "chk_routines_active_runner",
      sql`${column(table.runnerId)} is not null or ${column(table.state)} != 'active'`,
    ),
    check(
      "chk_routines_sessions_to_keep",
      sql`${column(table.sessionsToKeep)} is null or ${column(table.sessionsToKeep)} > 0`,
    ),
    check(
      "chk_routines_json",
      sql`json_valid(${column(table.schedule)}) and json_valid(${column(table.model)})`,
    ),
  ],
);

export const routineRuns = sqliteTable(
  "routine_runs",
  {
    id: text("id").primaryKey().notNull(),
    routineId: text("routine_id")
      .notNull()
      .references(() => routines.id, { onDelete: "cascade" }),
    trigger: text("trigger", { enum: TRIGGERS }).notNull(),
    /** Null only for a manual run. */
    dueAt: integer("due_at_ms"),
    result: text("result", { enum: RESULTS }).notNull(),
    /** The JSON of a `SavedRoutineRunReason`. */
    reason: text("reason", { mode: "json" }),
    /**
     * The claim of a run reserves this ID before the session exists, so no foreign key checks it.
     */
    sessionId: text("session_id"),
    startedAt: integer("started_at_ms"),
    /** The time when the cleanup archived the session. A restored session then stays. */
    cleanedUpAt: integer("cleaned_up_at_ms"),
    createdAt: integer("created_at_ms").notNull(),
  },
  (table) => [
    uniqueIndex("idx_routine_runs_due").on(table.routineId, table.dueAt),
    index("idx_routine_runs_created").on(table.routineId, table.createdAt),
    check("chk_routine_runs_trigger", enumCheck(table.trigger, TRIGGERS)),
    check("chk_routine_runs_result", enumCheck(table.result, RESULTS)),
    check(
      "chk_routine_runs_due",
      sql`(${column(table.trigger)} = 'manual') = (${column(table.dueAt)} is null)`,
    ),
    check(
      "chk_routine_runs_reason",
      sql`(${column(table.result)} in ('starting', 'started')) = (${column(table.reason)} is null) and (${column(table.reason)} is null or json_valid(${column(table.reason)}))`,
    ),
  ],
);
