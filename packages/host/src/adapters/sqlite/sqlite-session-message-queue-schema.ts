import { sql } from "drizzle-orm";
import {
  check,
  foreignKey,
  index,
  integer,
  primaryKey,
  sqliteTable,
  text,
  uniqueIndex,
  type AnySQLiteColumn,
} from "drizzle-orm/sqlite-core";
import { runners, workspaces } from "./sqlite-host-settings-schema";
import { workspaceSessions } from "./sqlite-workspace-session-schema";
import { tasks } from "./sqlite-task-schema";
import { column } from "./sqlite-schema-sql";

const queueKeyColumns = () => ({
  runnerId: text("runner_id")
    .notNull()
    .references(() => runners.runnerId),
  workspaceId: text("workspace_id").notNull(),
  runtimeKind: text("runtime_kind").notNull(),
  workingDirectory: text("working_directory").notNull(),
  externalSessionId: text("external_session_id").notNull(),
});

const queueKey = (
  table: Record<
    "runnerId" | "workspaceId" | "runtimeKind" | "workingDirectory" | "externalSessionId",
    AnySQLiteColumn
  >,
): [AnySQLiteColumn, AnySQLiteColumn, AnySQLiteColumn, AnySQLiteColumn, AnySQLiteColumn] => [
  table.runnerId,
  table.workspaceId,
  table.runtimeKind,
  table.workingDirectory,
  table.externalSessionId,
];

export const sessionMessageQueues = sqliteTable(
  "session_message_queues",
  {
    ...queueKeyColumns(),
    ownerKind: text("owner_kind", { enum: ["workflow", "repository"] }).notNull(),
    taskId: text("task_id"),
    taskRole: text("task_role"),
    workspaceSessionId: text("workspace_session_id"),
    pauseCause: text("pause_cause", {
      enum: [
        "stopped",
        "turn_interrupted",
        "turn_failed",
        "left_runtime",
        "acceptance_unknown",
        "acceptance_confirmed",
        "acceptance_dismissed",
        "agent_error",
        "delivery_failed",
        "steer_failed",
        "accepted_then_failed",
        "usage_limit",
      ],
    }),
    pauseDetail: text("pause_detail"),
    pauseStopId: text("pause_usage_limit_stop_id"),
    pauseTurnEnded: integer("pause_usage_limit_turn_ended", { mode: "boolean" }),
    updatedAt: integer("updated_at_ms").notNull(),
  },
  (table) => [
    primaryKey({ columns: queueKey(table) }),
    foreignKey({ columns: [table.workspaceId], foreignColumns: [workspaces.workspaceId] }).onDelete(
      "cascade",
    ),
    foreignKey({
      columns: [table.workspaceId, table.taskId],
      foreignColumns: [tasks.workspaceId, tasks.id],
    }).onDelete("cascade"),
    foreignKey({
      columns: [table.workspaceId, table.workspaceSessionId],
      foreignColumns: [workspaceSessions.workspaceId, workspaceSessions.id],
    }).onDelete("cascade"),
    index("idx_session_message_queues_task").on(table.workspaceId, table.taskId),
    index("idx_session_message_queues_workspace_session").on(
      table.workspaceId,
      table.workspaceSessionId,
    ),
    check(
      "chk_queue_owner",
      sql`
    (${column(table.ownerKind)} = 'workflow' and ${column(table.taskId)} is not null
      and ${column(table.taskRole)} is not null and ${column(table.workspaceSessionId)} is null)
    or (${column(table.ownerKind)} = 'repository' and ${column(table.workspaceSessionId)} is not null
      and ${column(table.taskId)} is null and ${column(table.taskRole)} is null)`,
    ),
    check(
      "chk_queue_pause",
      sql`
    coalesce(${column(table.pauseCause)}, '') in ('', 'stopped', 'turn_interrupted', 'turn_failed',
      'left_runtime', 'acceptance_unknown', 'acceptance_confirmed', 'acceptance_dismissed',
      'agent_error', 'delivery_failed', 'steer_failed', 'accepted_then_failed', 'usage_limit')
    and (${column(table.pauseCause)} is null or ${column(table.pauseCause)} <> '')
    and (${column(table.pauseDetail)} is not null) =
      (coalesce(${column(table.pauseCause)}, '') in ('agent_error', 'delivery_failed', 'steer_failed', 'accepted_then_failed', 'usage_limit'))
    and case when ${column(table.pauseCause)} = 'usage_limit'
      then ${column(table.pauseTurnEnded)} is not null and ${column(table.pauseTurnEnded)} in (0, 1)
      else ${column(table.pauseTurnEnded)} is null and ${column(table.pauseStopId)} is null end`,
    ),
  ],
);

export const sessionMessageQueueEntries = sqliteTable(
  "session_message_queue_entries",
  {
    submissionId: text("submission_id").primaryKey().notNull(),
    ...queueKeyColumns(),
    position: integer("position").notNull(),
    queuedAt: text("queued_at").notNull(),
    state: text("state", {
      enum: ["queued", "sending", "steering", "acceptance_unknown"],
    }).notNull(),
    partsJson: text("parts_json").notNull(),
    error: text("error"),
    unknownMessageId: text("unknown_message_id"),
  },
  (table) => [
    uniqueIndex("idx_queue_entry_position").on(...queueKey(table), table.position),
    foreignKey({
      columns: queueKey(table),
      foreignColumns: queueKey(sessionMessageQueues),
    }).onDelete("cascade"),
    check(
      "chk_queue_entry_state",
      sql`${column(table.state)} in ('queued', 'sending', 'steering', 'acceptance_unknown')`,
    ),
  ],
);
