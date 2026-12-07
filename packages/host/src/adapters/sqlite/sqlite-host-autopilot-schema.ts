import { sql } from "drizzle-orm";
import {
  check,
  foreignKey,
  integer,
  primaryKey,
  sqliteTable,
  text,
  uniqueIndex,
} from "drizzle-orm/sqlite-core";
import { column } from "./sqlite-schema-sql";

export const customAgentRoles = sqliteTable(
  "custom_agent_roles",
  {
    roleId: text("role_id").primaryKey().notNull(),
    position: integer("position").notNull(),
    name: text("name").notNull(),
    nameKey: text("name_key").notNull(),
    systemPrompt: text("system_prompt").notNull(),
  },
  (table) => [
    uniqueIndex("idx_custom_agent_roles_position").on(table.position),
    uniqueIndex("idx_custom_agent_roles_name_key").on(table.nameKey),
    check("chk_custom_agent_roles_position_nonnegative", sql`${column(table.position)} >= 0`),
  ],
);

export const autopilotRules = sqliteTable(
  "autopilot_rules",
  { workflowId: text("workflow_id").notNull(), eventId: text("event_id").notNull() },
  (table) => [primaryKey({ columns: [table.workflowId, table.eventId] })],
);

export const autopilotRuleActions = sqliteTable(
  "autopilot_rule_actions",
  {
    workflowId: text("workflow_id").notNull(),
    eventId: text("event_id").notNull(),
    position: integer("position").notNull(),
    actionId: text("action_id").notNull(),
  },
  (table) => [
    primaryKey({ columns: [table.workflowId, table.eventId, table.position] }),
    uniqueIndex("idx_autopilot_rule_actions_identity").on(
      table.workflowId,
      table.eventId,
      table.actionId,
    ),
    check("chk_autopilot_rule_actions_position", sql`${column(table.position)} >= 0`),
    foreignKey({
      columns: [table.workflowId, table.eventId],
      foreignColumns: [autopilotRules.workflowId, autopilotRules.eventId],
    }).onDelete("cascade"),
  ],
);

export const hostAutopilotAndRolesSchema = {
  customAgentRoles,
  autopilotRules,
  autopilotRuleActions,
};
